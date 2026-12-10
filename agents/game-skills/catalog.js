'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const YAML = require('yaml');
const { validateRecording } = require('../recordings/validate');
const { auditPortable } = require('../recordings/portable');

const defaults = {
    skillsDirs: [path.join(__dirname, '../skills/organizer-dofus/game-skills'), path.join(os.homedir(), '.organizer-dofus-agent/game-skills')],
    recordingsDirs: [path.join(__dirname, '../recordings/records'), path.join(os.homedir(), '.organizer-dofus-agent/recordings/records')]
};

function filesIn(directories, extension, errors) {
    const files = new Set();
    function visit(directory) {
        let entries;
        try { entries = fs.readdirSync(directory, { withFileTypes: true }); }
        catch (error) {
            if (error.code !== 'ENOENT') errors.push({ path: directory, error: error.message });
            return;
        }
        for (const entry of entries) {
            const full = path.join(directory, entry.name);
            if (entry.isDirectory()) visit(full);
            else if (entry.isFile() && entry.name.toLowerCase().endsWith(extension)) files.add(path.resolve(full));
        }
    }
    for (const dir of new Set(directories.map(item => path.resolve(item)))) visit(dir);
    return [...files].sort();
}

function parseMarkdown(text, file) {
    let metadata = {};
    const frontmatter = text.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/);
    if (frontmatter) {
        const parsed = YAML.parse(frontmatter[1]);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metadata = parsed;
    }
    const heading = text.match(/^#\s+(.+)$/m);
    return {
        name: typeof metadata.name === 'string' && metadata.name ? metadata.name : heading?.[1]?.trim() || path.basename(file, '.md'),
        description: typeof metadata.description === 'string' ? metadata.description : '',
        scope: {
            game: ['unity', 'retro', 'shared'].includes(metadata.game) ? metadata.game : null,
            game_version: typeof metadata.game_version === 'string' ? metadata.game_version : null
        },
        status: typeof metadata.status === 'string' ? metadata.status : 'unknown'
    };
}

function compatibility(scope, game, version) {
    if (game && scope.game && scope.game !== 'shared' && scope.game !== game) return 'mismatch';
    if (version && scope.game_version && scope.game_version !== version) return 'mismatch';
    if (!game || !scope.game || !version || !scope.game_version) return 'unknown';
    return 'matching_scope';
}

function discover(options = {}) {
    const errors = [];
    const entries = [];
    const query = String(options.query || '').toLowerCase();
    const skillsDirs = options.skillsDirs || defaults.skillsDirs;
    const recordingsDirs = options.recordingsDirs || defaults.recordingsDirs;
    for (const file of filesIn(skillsDirs, '.md', errors)) {
        try {
            const text = fs.readFileSync(file, 'utf8');
            if (query && !text.toLowerCase().includes(query) && !file.toLowerCase().includes(query)) continue;
            const info = parseMarkdown(text, file);
            const warnings = auditPortable(text);
            entries.push({ source: 'markdown', path: file, ...info, compatibility: compatibility(info.scope, options.game, options.version), portability: warnings.length ? 'local_details_detected' : 'requires_review', portabilityWarnings: warnings });
        } catch (error) { errors.push({ path: file, error: error.message }); }
    }
    for (const file of filesIn(recordingsDirs, '.json', errors)) {
        try {
            const recording = JSON.parse(fs.readFileSync(file, 'utf8'));
            const result = validateRecording(recording);
            if (!result.valid) { errors.push({ path: file, error: result.errors.join('; ') }); continue; }
            for (const item of recording.game_knowledge) {
                if (query && !JSON.stringify(item).toLowerCase().includes(query) && !recording.title.toLowerCase().includes(query)) continue;
                entries.push({ source: 'recording', path: file, recordingId: recording.id, knowledgeId: item.id, name: item.topic, description: item.claim, kind: item.kind, status: item.status, steps: item.steps || [], evidence: item.evidence, scope: recording.scope, compatibility: compatibility(recording.scope, options.game, options.version), portability: recording.format_version < 3 ? 'legacy_unreviewed' : 'requires_review' });
            }
        } catch (error) { errors.push({ path: file, error: error.message }); }
    }
    return { entries, errors };
}

function cli(args) {
    const options = { skillsDirs: [...defaults.skillsDirs], recordingsDirs: [...defaults.recordingsDirs] };
    for (let i = 0; i < args.length; i++) {
        const flag = args[i];
        if (flag === '--help') return { help: 'Usage: node game-skills/catalog.js [--query text] [--game unity|retro] [--version version] [--skills-dir path] [--recordings-dir path]' };
        if (!['--query', '--game', '--version', '--skills-dir', '--recordings-dir'].includes(flag) || i + 1 >= args.length) throw new Error(`Invalid argument: ${flag}`);
        const value = args[++i];
        if (flag === '--skills-dir') options.skillsDirs.push(value);
        else if (flag === '--recordings-dir') options.recordingsDirs.push(value);
        else options[flag.slice(2)] = value;
    }
    if (options.game && !['unity', 'retro'].includes(options.game)) throw new Error('Game must be unity or retro.');
    return discover(options);
}

if (require.main === module) {
    try { console.log(JSON.stringify(cli(process.argv.slice(2)), null, 2)); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
}

module.exports = { discover, compatibility, parseMarkdown, defaults };
