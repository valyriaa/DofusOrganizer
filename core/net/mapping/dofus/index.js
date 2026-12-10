#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { mapRealm, toJsonResult, reportJson, loadManualMappings } = require('./lib/mapper');
const { decodeDump, writeJson, mapsToObjects } = require('./lib/output');
const { LlmClient } = require('./lib/llm');

const ROOT = __dirname;

function parseArgs(argv) {
    const opts = {
        realm: 'all',
        scope: 'dump',
        dump: path.join(ROOT, 'dump.json'),
        out: path.join(ROOT, 'out'),
        manual: path.join(ROOT, 'manualMappings.json'),
        wrappers: path.join(ROOT, 'obfsucated', 'wrappers.json'),
        hints: path.join(ROOT, 'hints.json'),
        useLlm: true,
        llmFields: false,
        strict: false,
        decode: false,
        rewrite: false,
        maxLlm: 200,
        maxFieldLlm: 50,
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--realm') opts.realm = argv[++i];
        else if (arg === '--scope') opts.scope = argv[++i];
        else if (arg === '--dump') opts.dump = path.resolve(argv[++i]);
        else if (arg === '--out') opts.out = path.resolve(argv[++i]);
        else if (arg === '--manual') opts.manual = path.resolve(argv[++i]);
        else if (arg === '--wrappers') opts.wrappers = path.resolve(argv[++i]);
        else if (arg === '--hints') opts.hints = path.resolve(argv[++i]);
        else if (arg === '--model') opts.model = argv[++i];
        else if (arg === '--base-url') opts.baseUrl = argv[++i];
        else if (arg === '--max-llm') opts.maxLlm = Number(argv[++i]);
        else if (arg === '--max-field-llm') opts.maxFieldLlm = Number(argv[++i]);
        else if (arg === '--no-llm') opts.useLlm = false;
        else if (arg === '--llm-fields') opts.llmFields = true;
        else if (arg === '--strict') opts.strict = true;
        else if (arg === '--decode') opts.decode = true;
        else if (arg === '--rewrite') opts.rewrite = true;
        else if (arg === '--all') opts.scope = 'all';
        else if (arg === '--help' || arg === '-h') opts.help = true;
        else if (!arg.startsWith('-') && ['auth', 'world', 'all'].includes(arg)) opts.realm = arg;
        else throw new Error(`Unknown argument: ${arg}`);
    }
    return opts;
}

function loadJson(file, fallback) {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function realmHints(allHints, realm) {
    if (!allHints) return [];
    if (Array.isArray(allHints)) return allHints;
    const common = Array.isArray(allHints.common) ? allHints.common : [];
    const specific = Array.isArray(allHints[realm]) ? allHints[realm] : [];
    return [...common, ...specific];
}

function realmManual(allManual, realm) {
    if (!allManual) return {};
    if (allManual[realm] && typeof allManual[realm] === 'object') return allManual[realm];
    return allManual;
}

function printHelp() {
    console.log(`Usage: node protoMapper.js [auth|world|all] [options]

Options:
  --realm auth|world|all     Realm(s) to map (default: all)
  --scope dump|all           Map dump-reachable types or every type (default: dump)
  --all                      Shorthand for --scope all
  --dump FILE                Packet dump (default: dump.json)
  --out DIR                  Output directory (default: out)
  --manual FILE              Manual mapping overrides
  --wrappers FILE            Wrapper json (default: obfsucated/wrappers.json)
  --hints FILE               Extra LLM hints (default: hints.json)
  --no-llm                   Disable OpenAI ambiguity resolution
  --llm-fields               Ask the LLM to fill missing field mappings
  --max-llm N                Maximum type-selection LLM calls per realm
  --max-field-llm N          Maximum field-mapping LLM calls per realm
  --strict                   Do not commit weak fuzzy matches
  --decode                   Write decoded dump
  --rewrite                  Write renamed wrapper proto
  --model NAME               OpenAI model (default: OPENAI_MODEL or gpt-4o-mini)
  --base-url URL             OpenAI base URL
`);
}

async function runMapping(opts, cli = false) {
    if (!['auth', 'world', 'all'].includes(opts.realm)) throw new Error(`Invalid realm: ${opts.realm}`);
    if (!['dump', 'all'].includes(opts.scope)) throw new Error(`Invalid scope: ${opts.scope}`);
    if (typeof opts.dump === 'string' && !fs.existsSync(opts.dump)) throw new Error(`Dump not found: ${opts.dump}`);
    if (typeof opts.wrappers === 'string' && !fs.existsSync(opts.wrappers)) throw new Error(`Wrappers not found: ${opts.wrappers}`);

    const dump = Array.isArray(opts.dump) ? opts.dump : opts.dump ? loadJson(opts.dump, []) : [];
    const wrappers = typeof opts.wrappers === 'string' ? loadJson(opts.wrappers, {}) : opts.wrappers || {};
    const allManual = typeof opts.manual === 'string' ? loadManualMappings(opts.manual) : opts.manual || {};
    const allHints = typeof opts.hints === 'string' ? loadJson(opts.hints, {}) : opts.hints || {};
    const logger = opts.logger || console;

    fs.mkdirSync(opts.out, { recursive: true });

    const llm = new LlmClient({
        model: opts.model,
        baseUrl: opts.baseUrl,
        apiKey: opts.apiKey,
        cachePath: path.join(opts.out, '.llm-cache.json'),
        logger,
    });
    if (!opts.useLlm) {
        llm.apiKey = null;
        llm.disabledByUser = true;
    }
    if (opts.useLlm && !llm.enabled) {
        logger.warn('OPENAI_API_KEY is not set; continuing without LLM ambiguity resolution.');
    }

    const realms = opts.realm === 'all' ? ['auth', 'world'] : [opts.realm];
    const summary = {};
    const mappings = {};

    for (const realm of realms) {
        const originalDir = opts.originalDir
            ? (opts.realm === 'all' ? path.join(opts.originalDir, realm) : opts.originalDir)
            : path.join(ROOT, 'original', realm);
        const obfuscatedDir = opts.obfuscatedDir
            ? (opts.realm === 'all' ? path.join(opts.obfuscatedDir, realm) : opts.obfuscatedDir)
            : path.join(ROOT, 'obfsucated', realm);

        if (!fs.existsSync(originalDir) || !fs.existsSync(obfuscatedDir)) {
            if (!cli) throw new Error(`Missing ${realm} schema: ${originalDir} or ${obfuscatedDir}`);
            logger.warn(`Skipping ${realm}: missing ${originalDir} or ${obfuscatedDir}`);
            continue;
        }
        const wrapperName = wrappers[realm] || '';
        const wrapperLeaf = wrapperName.split('.').pop();
        const wrapperFile = wrapperLeaf ? path.join(obfuscatedDir, `${wrapperLeaf}.proto`) : null;

        logger.log(`[${realm}] mapping...`);

        const result = await mapRealm({
            realm,
            originalDir,
            obfuscatedDir,
            wrappers,
            dump,
            manual: realmManual(allManual, realm),
            llm,
            scope: opts.scope,
            strict: opts.strict,
            maxLlm: opts.maxLlm,
            llmFields: opts.llmFields,
            maxFieldLlm: opts.maxFieldLlm,
            hints: realmHints(allHints, realm),
            logger,
            wrapperFile,
        });

        const outDir = path.join(opts.out, realm);

        fs.mkdirSync(outDir, { recursive: true });

        const mapping = toJsonResult(result, opts.protocolVersion || null);
        mappings[realm] = mapping;

        writeJson(path.join(outDir, 'mapping.json'), mapping);
        writeJson(path.join(outDir, 'fields.json'), mapsToObjects(result.fieldMaps));
        writeJson(path.join(outDir, 'locals.json'), result.locals);
        writeJson(path.join(outDir, 'unresolved.json'), result.unresolved);
        writeJson(path.join(outDir, 'report.json'), reportJson(result));

        if (opts.decode) {
            const decoded = decodeDump(dump, result.schemas.obf, result.matches, result.fieldMaps, realm);
            writeJson(path.join(outDir, 'decoded.json'), decoded);
        }
        if (opts.rewrite && result.rewritten) {
            fs.writeFileSync(path.join(outDir, `rewritten_${wrapperLeaf}.proto`), result.rewritten);
        }
        if (result.warnings.length) {
            const shown = result.warnings.slice(0, 5);
            for (const warning of shown) logger.warn(`[${realm}] ${warning}`);
            if (result.warnings.length > shown.length) {
                logger.warn(`[${realm}] ... ${result.warnings.length - shown.length} more warnings in report.json`);
            }
        }
        summary[realm] = {
            stats: result.stats,
            llm: result.llm,
            durationMs: result.durationMs,
        };
        logger.log(`[${realm}] ${result.stats.matched}/${result.stats.scope} mapped; top-level ${result.stats.topLevelMatched}/${result.stats.topLevel}; ${result.unresolved.length} unresolved`);
    }

    writeJson(path.join(opts.out, 'summary.json'), summary);
    llm.save();
    return { mappings, summary };
}

async function createProtoMappings(realmOrOptions = {}, originalDir, obfuscatedDir, wrappers, options = {}) {
    const legacy = typeof realmOrOptions === 'string';
    const supplied = legacy
        ? { ...options, realm: realmOrOptions, originalDir, obfuscatedDir, wrappers }
        : realmOrOptions;
    if (!supplied || typeof supplied !== 'object' || Array.isArray(supplied)) {
        throw new TypeError('Mapper options must be an object.');
    }
    const opts = {
        ...parseArgs([]),
        scope: 'all',
        dump: null,
        manual: null,
        hints: null,
        ...supplied,
    };
    if (!supplied.wrappers && supplied.obfuscatedDir) {
        const base = opts.realm === 'all' ? supplied.obfuscatedDir : path.dirname(supplied.obfuscatedDir);
        opts.wrappers = path.join(base, 'wrappers.json');
    }
    const result = await runMapping(opts);
    return legacy && opts.realm !== 'all' ? result.mappings[opts.realm] : result;
}

module.exports = createProtoMappings;

if (require.main === module) {
    (async () => {
        const opts = parseArgs(process.argv.slice(2));
        if (opts.help) printHelp();
        else await runMapping(opts, true);
    })().catch(error => {
        console.error(error && error.stack ? error.stack : error);
        process.exitCode = 1;
    });
}
