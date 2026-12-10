const fs = require('fs');
const protobuf = require('protobufjs');
const {
    loadSchema,
    isAnyField,
    kindOfField,
    leafOf,
} = require('./schema');
const { makeSimilarity, prefilter } = require('./similarity');
const {
    generateLocals,
    buildTypeUrls,
    rewriteProto,
    decodeDump,
    mapToObject,
    mapsToObjects,
} = require('./output');

const WRAPPER_ORIG = {
    auth: 'AuthMessage',
    world: 'WorldMessage',
};

function resolveType(schema, name) {
    if (!name) return null;
    let key = String(name).replace(/^\./, '');
    if (schema.byPath.has(key)) return schema.byPath.get(key);
    const direct = schema.types.find(t => t._pmLeaf === key);
    if (direct) return direct;
    const lower = key.toLowerCase();
    const ci = schema.types.filter(t => t._pmLeaf.toLowerCase() === lower);
    return ci.length === 1 ? ci[0] : null;
}

function loadManualMappings(file) {
    if (!file || !fs.existsSync(file)) return {};
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        throw new Error(`Cannot parse manual mappings ${file}: ${error.message}`);
    }
}

function transitiveClosure(schema, roots) {
    const seen = new Set();
    const queue = [...roots];
    while (queue.length) {
        const path = queue.shift();
        if (!path || seen.has(path)) continue;
        const node = schema.byPath.get(path);
        if (!node) continue;
        seen.add(path);
        if (!(node instanceof protobuf.Type)) continue;
        for (const field of node.fieldsArray) {
            if (field.resolvedType && !isAnyField(field)) {
                queue.push(field.resolvedType._pmPath);
            }
        }
    }
    return seen;
}

function kindBucket(node) {
    return node instanceof protobuf.Enum ? 'enum' : 'msg';
}

function isCompatibleField(a, b) {
    const ka = kindOfField(a);
    const kb = kindOfField(b);
    if (ka === kb) return true;
    return false;
}

function mapRealm(options) {
    const {
        realm,
        originalDir,
        obfuscatedDir,
        wrappers,
        manual = {},
        llm = null,
        logger = console,
        strict = false,
        maxLlm = 200,
        llmFields = false,
        maxFieldLlm = 50,
        hints = [],
    } = options;

    if (!WRAPPER_ORIG[realm]) throw new Error(`Unknown realm ${realm}`);

    return Promise.all([
        loadSchema(originalDir),
        loadSchema(obfuscatedDir),
    ]).then(async ([origSchema, obfSchema]) => {
        const started = Date.now();
        const sim = makeSimilarity({ maxDepth: 3 });
        const matches = new Map();
        const reverse = new Map();
        const meta = new Map();
        const propagateSet = new Set();
        const fieldMaps = new Map();
        const fieldEvidence = new Map();
        const enumMaps = new Map();
        const oneofMaps = new Map();
        const warnings = [];

        function commit(obfPath, origPath, info = {}) {
            if (!obfPath || !origPath) return false;
            if (matches.has(obfPath)) return false;
            if (reverse.has(origPath)) return false;
            matches.set(obfPath, origPath);
            reverse.set(origPath, obfPath);
            const record = {
                method: info.method || 'fuzzy',
                score: info.score || 0,
                gap: info.gap || 0,
                confidence: info.confidence === undefined ? null : info.confidence,
                reason: info.reason || null,
            };
            meta.set(obfPath, record);
            if (info.propagate) propagateSet.add(obfPath);
            return true;
        }

        const wrapperObfName = wrappers && wrappers[realm];
        const wrapperKey = wrapperObfName ? String(wrapperObfName).split('/').pop().replace(/^\./, '') : '';
        let wrapperObf = obfSchema.byPath.get(wrapperKey);
        if (!(wrapperObf instanceof protobuf.Type)) {
            const leaf = wrapperKey.split('.').pop();
            const candidates = obfSchema.types.filter(t => t instanceof protobuf.Type && t._pmLeaf === leaf);
            if (candidates.length > 1) {
                throw new Error(`Ambiguous obfuscated ${realm} wrapper ${wrapperObfName}: ${candidates.map(t => t._pmPath).join(', ')}`);
            }
            wrapperObf = candidates[0];
        }
        const wrapperOrig = resolveType(origSchema, WRAPPER_ORIG[realm]);
        if (!wrapperObf) throw new Error(`Cannot find obfuscated ${realm} wrapper ${wrapperObfName || '(missing)'}`);
        if (!wrapperOrig) throw new Error(`Cannot find original ${realm} wrapper ${WRAPPER_ORIG[realm]}`);
        commit(wrapperObf._pmPath, wrapperOrig._pmPath, {
            method: 'anchor',
            score: 1,
            gap: 1,
            confidence: 1,
            reason: `wrapper ${wrapperObf._pmLeaf} -> ${wrapperOrig._pmLeaf}`,
            propagate: true,
        });

        for (const [from, to] of Object.entries(manual)) {
            if (from === '$schema' || String(from).startsWith('//')) continue;
            const obf = resolveType(obfSchema, from);
            const orig = resolveType(origSchema, to);
            if (!obf || !orig) {
                warnings.push(`Manual mapping not resolved: ${from} -> ${to}`);
                continue;
            }
            if (matches.has(obf._pmPath)) {
                if (matches.get(obf._pmPath) !== orig._pmPath) {
                    warnings.push(`Manual mapping ignored (already mapped): ${from} -> ${to}`);
                }
                continue;
            }
            if (reverse.has(orig._pmPath)) {
                warnings.push(`Manual mapping ignored (target already used): ${from} -> ${to}`);
                continue;
            }
            commit(obf._pmPath, orig._pmPath, {
                method: 'manual',
                score: 1,
                gap: 1,
                confidence: 1,
                reason: 'manual mapping',
                propagate: true,
            });
        }

        const scopeNodes = obfSchema.types;

        function candidateList(obfNode, obfPath, limit = 12, includeTaken = false) {
            if (matches.has(obfPath)) return [];
            const bucket = kindBucket(obfNode);
            let pool = origSchema.types.filter(t => kindBucket(t) === bucket);
            if (!includeTaken) pool = pool.filter(t => !reverse.has(t._pmPath));
            const scored = [];
            for (const origNode of pool) {
                if (!prefilter(obfNode, origNode)) continue;
                const score = sim.typeSim(obfNode, origNode, 3);
                if (score <= 0) continue;
                const ownerPath = reverse.get(origNode._pmPath) || null;
                const ownerMeta = ownerPath ? meta.get(ownerPath) : null;
                scored.push({
                    type: origNode,
                    score,
                    takenBy: ownerPath,
                    takenMethod: ownerMeta ? ownerMeta.method : null,
                });
            }
            scored.sort((a, b) => b.score - a.score || a.type._pmPath.localeCompare(b.type._pmPath));
            if (scored.length <= limit) return scored;
            const topScore = scored[0].score;
            const tied = scored.filter(c => topScore - c.score < 0.01);
            if (tied.length > limit) {
                const picked = [];
                const step = (tied.length - 1) / Math.max(1, limit - 1);
                for (let i = 0; i < limit; i++) picked.push(tied[Math.round(i * step)]);
                return picked;
            }
            return scored.slice(0, limit);
        }

        function assess(candidates) {
            if (!candidates.length) return { top: 0, second: 0, gap: 0, deterministic: false, weak: false };
            const top = candidates[0].score;
            const second = candidates[1] ? candidates[1].score : 0;
            const gap = top - second;
            const deterministic = (top >= 0.90 && gap >= 0.02) || (top >= 0.62 && gap >= 0.10);
            const weak = (top >= 0.55 && gap >= 0.04) || (top >= 1.15 && gap >= 0.01);
            return { top, second, gap, deterministic, weak };
        }

        function propagate() {
            let total = 0;
            let changed = true;
            let rounds = 0;
            while (changed && rounds < 8) {
                changed = false;
                rounds++;
                for (const obfPath of [...propagateSet]) {
                    const origPath = matches.get(obfPath);
                    if (!origPath) continue;
                    const a = obfSchema.byPath.get(obfPath);
                    const b = origSchema.byPath.get(origPath);
                    if (!(a instanceof protobuf.Type) || !(b instanceof protobuf.Type)) continue;
                    const parentMeta = meta.get(obfPath);
                    const anchorParent = !!parentMeta && (parentMeta.method === 'anchor' || parentMeta.method === 'manual');
                    const { pairs } = sim.alignFields(a, b, 3);
                    for (const pair of pairs) {
                        if (pair.weight < 0.60) continue;
                        if (!pair.a.resolvedType || !pair.b.resolvedType) continue;
                        const childA = pair.a.resolvedType;
                        const childB = pair.b.resolvedType;
                        if (kindBucket(childA) !== kindBucket(childB)) continue;
                        const childScore = sim.typeSim(childA, childB, 2);
                        if (childScore < (anchorParent ? 0.30 : 0.45)) continue;
                        if (commit(childA._pmPath, childB._pmPath, {
                            method: 'propagate',
                            score: childScore,
                            gap: 1,
                            confidence: Math.min(1, childScore),
                            reason: `${leafOf(obfPath)}.${pair.a.name} -> ${leafOf(origPath)}.${pair.b.name}`,
                            propagate: true,
                        })) {
                            changed = true;
                            total++;
                        }
                    }
                }
            }
            return total;
        }

        const stats = { propagate: 0, deterministic: 0, observed: 0, weak: 0, llm: 0 };

        stats.propagate += propagate();

        function signatureOfEnum(node) {
            return Object.values(node.values).sort((a, b) => a - b).join(',');
        }

        function mapExactOrphanEnums() {
            const origEnums = origSchema.types.filter(t => t instanceof protobuf.Enum);
            let count = 0;
            for (const obfNode of scopeNodes) {
                if (!(obfNode instanceof protobuf.Enum) || matches.has(obfNode._pmPath)) continue;
                if (Object.keys(obfNode.values).length < 3) continue;
                const sig = signatureOfEnum(obfNode);
                const candidates = origEnums.filter(t => !reverse.has(t._pmPath) && signatureOfEnum(t) === sig);
                if (candidates.length !== 1) continue;
                if (commit(obfNode._pmPath, candidates[0]._pmPath, {
                    method: 'enum-exact',
                    score: 1,
                    gap: 1,
                    confidence: 1,
                    propagate: false,
                })) count++;
            }
            return count;
        }

        stats.enumExact = mapExactOrphanEnums();

        function deterministicPass(maxRounds) {
            let totalCommitted = 0;
            let totalPropagated = 0;
            for (let round = 0; round < maxRounds; round++) {
                const plans = [];
                for (const obfNode of scopeNodes) {
                    if (matches.has(obfNode._pmPath)) continue;
                    if (obfNode instanceof protobuf.Enum) continue;
                    const candidates = candidateList(obfNode, obfNode._pmPath);
                    if (!candidates.length) continue;
                    const a = assess(candidates);
                    if (!a.deterministic) continue;
                    plans.push({ obfNode, candidates, assessment: a });
                }
                plans.sort((x, y) => {
                    return y.assessment.top - x.assessment.top || y.assessment.gap - x.assessment.gap;
                });
                let committed = 0;
                for (const plan of plans) {
                    const target = plan.candidates[0].type._pmPath;
                    if (commit(plan.obfNode._pmPath, target, {
                        method: 'deterministic',
                        score: plan.assessment.top,
                        gap: plan.assessment.gap,
                        confidence: Math.min(1, plan.assessment.top),
                        propagate: true,
                    })) {
                        committed++;
                        stats.deterministic++;
                    }
                }
                totalCommitted += committed;
                const propagated = propagate();
                totalPropagated += propagated;
                stats.propagate += propagated;
                if (!committed && !propagated) break;
            }
            return { committed: totalCommitted, propagated: totalPropagated };
        }

        deterministicPass(5);

        if (!strict) {
            const plans = [];
            for (const obfNode of scopeNodes) {
                if (matches.has(obfNode._pmPath)) continue;
                if (obfNode instanceof protobuf.Enum) continue;
                const candidates = candidateList(obfNode, obfNode._pmPath);
                if (!candidates.length) continue;
                const a = assess(candidates);
                if (!a.weak) continue;
                plans.push({ obfNode, candidates, assessment: a });
            }
            plans.sort((x, y) => {
                return y.assessment.gap - x.assessment.gap || y.assessment.top - x.assessment.top;
            });
            for (const plan of plans) {
                if (commit(plan.obfNode._pmPath, plan.candidates[0].type._pmPath, {
                    method: 'fuzzy-weak',
                    score: plan.assessment.top,
                    gap: plan.assessment.gap,
                    confidence: Math.min(1, plan.assessment.top),
                    propagate: false,
                })) stats.weak++;
            }
            stats.propagate += propagate();
        }

        const hintsList = hints.slice();
        if (llm && llm.enabled) {
            if (llmFields) hintsList.push('Field names in the obfuscated schema are random; use schema structure.');
        }

        let llmError = null;
        if (llm && llm.enabled) {
            const ambiguous = [];
            for (const obfNode of scopeNodes) {
                const obfPath = obfNode._pmPath;
                if (matches.has(obfPath)) continue;
                if (obfNode instanceof protobuf.Enum) continue;
                const candidates = candidateList(obfNode, obfPath, 9);
                if (!candidates.length) continue;
                const a = assess(candidates);
                ambiguous.push({ obfNode, candidates, assessment: a });
            }
            ambiguous.sort((x, y) => y.assessment.top - x.assessment.top);

            const budget = Math.max(0, maxLlm);
            let used = 0;
            for (const item of ambiguous) {
                if (used >= budget) break;
                const obfPath = item.obfNode._pmPath;
                used++;
                try {
                    const answer = await llm.chooseType({
                        realm,
                        obfType: item.obfNode,
                        candidates: item.candidates,
                        hints: hintsList,
                    });
                    if (!answer || !answer.choice) continue;
                    const chosen = resolveType(origSchema, answer.choice);
                    if (!chosen) {
                        warnings.push(`LLM chose unknown type ${answer.choice} for ${leafOf(obfPath)}`);
                        continue;
                    }
                    const confidence = typeof answer.confidence === 'number' ? answer.confidence : null;
                    const owner = reverse.get(chosen._pmPath);
                    if (owner) {
                        const ownerMeta = meta.get(owner);
                        const canPreempt = !!ownerMeta
                            && confidence !== null && confidence >= 0.7
                            && ownerMeta.method !== 'anchor'
                            && ownerMeta.method !== 'manual';
                        if (!canPreempt) continue;
                        matches.delete(owner);
                        reverse.delete(chosen._pmPath);
                        meta.delete(owner);
                        propagateSet.delete(owner);
                        warnings.push(`LLM reassigned ${chosen._pmPath} from ${leafOf(owner)} to ${leafOf(obfPath)}`);
                    }
                    if (commit(obfPath, chosen._pmPath, {
                        method: 'llm',
                        score: item.assessment.top,
                        gap: item.assessment.gap,
                        confidence,
                        reason: answer.reason || null,
                        propagate: confidence === null || confidence >= 0.7,
                    })) {
                        stats.llm++;
                        stats.propagate += propagate();
                    }
                } catch (error) {
                    llmError = error.message;
                    warnings.push(`LLM error for ${leafOf(obfPath)}: ${error.message}`);
                    if (/401|403|API key|not set/i.test(error.message)) break;
                }
            }
        } else {
            llmError = llm && llm.disabledByUser
                ? 'LLM disabled by --no-llm'
                : 'OPENAI_API_KEY is not set; LLM ambiguity resolution skipped';
        }

        deterministicPass(2);

        for (const [obfPath, origPath] of matches) {
            const a = obfSchema.byPath.get(obfPath);
            const b = origSchema.byPath.get(origPath);
            if (!(a instanceof protobuf.Type) || !(b instanceof protobuf.Type)) continue;
            const { pairs } = sim.alignFields(a, b, 3);
            const fm = new Map();
            const evidence = new Map();
            for (const pair of pairs) {
                const threshold = kindOfField(pair.a) === 'msg' ? 0.55 : 0.50;
                if (pair.weight >= threshold) {
                    fm.set(pair.a.name, pair.b.name);
                    evidence.set(pair.a.name, { method: 'heuristic-align', score: Number(pair.weight.toFixed(4)), confirmed: false });
                }
            }
            if (obfPath === wrapperObf._pmPath) {
                for (const field of a.fieldsArray) {
                    const childPath = field.resolvedType?._pmPath;
                    const originalChild = childPath && matches.get(childPath);
                    if (!originalChild) continue;
                    const obfuscatedFields = a.fieldsArray.filter(f => f.resolvedType?._pmPath === childPath);
                    const originalFields = b.fieldsArray.filter(f => f.resolvedType?._pmPath === originalChild);
                    if (obfuscatedFields.length !== 1 || originalFields.length !== 1) continue;
                    const originalField = originalFields[0];
                    for (const [name, target] of fm) {
                        if (target === originalField.name && name !== field.name) fm.delete(name);
                    }
                    fm.set(field.name, originalField.name);
                    evidence.set(field.name, { method: 'wrapper-structure', score: 1, confirmed: false });
                }
            }
            fieldMaps.set(obfPath, fm);
            fieldEvidence.set(obfPath, evidence);

            const groups = new Map();
            for (const pair of pairs) {
                if (!pair.a.partOf || !pair.b.partOf) continue;
                if (!fm.has(pair.a.name)) continue;
                const key = pair.a.partOf.name;
                if (!groups.has(key)) groups.set(key, new Map());
                const gm = groups.get(key);
                gm.set(pair.b.partOf.name, (gm.get(pair.b.partOf.name) || 0) + 1);
            }
            const om = new Map();
            for (const [obfGroup, counts] of groups) {
                const best = [...counts.entries()].sort((x, y) => y[1] - x[1])[0];
                if (best) om.set(obfGroup, best[0]);
            }
            oneofMaps.set(obfPath, om);
        }

        for (const [obfPath, origPath] of matches) {
            const a = obfSchema.byPath.get(obfPath);
            const b = origSchema.byPath.get(origPath);
            if (!(a instanceof protobuf.Enum) || !(b instanceof protobuf.Enum)) continue;
            const byValue = new Map();
            for (const [name, value] of Object.entries(b.values)) {
                if (!byValue.has(value)) byValue.set(value, name);
            }
            const em = new Map();
            for (const [name, value] of Object.entries(a.values)) {
                if (byValue.has(value)) em.set(name, byValue.get(value));
            }
            enumMaps.set(obfPath, em);
        }

        if (llm && llm.enabled && llmFields) {
            let used = 0;
            for (const [obfPath, origPath] of matches) {
                if (used >= maxFieldLlm) break;
                const a = obfSchema.byPath.get(obfPath);
                const b = origSchema.byPath.get(origPath);
                if (!(a instanceof protobuf.Type) || !(b instanceof protobuf.Type)) continue;
                const fm = fieldMaps.get(obfPath) || new Map();
                const unmapped = a.fieldsArray.filter(f => !fm.has(f.name));
                if (!unmapped.length) continue;
                used++;
                try {
                    const answer = await llm.mapFields({
                        realm,
                        obfType: a,
                        origType: b,
                        hints: hintsList,
                        alreadyMapped: mapToObject(fm),
                    });
                    const proposed = answer && answer.fieldMap && typeof answer.fieldMap === 'object'
                        ? answer.fieldMap
                        : {};
                    const usedOrig = new Set(fm.values());
                for (const [obfName, origName] of Object.entries(proposed)) {
                        const fa = a.fieldsArray.find(f => f.name === obfName);
                        const fb = b.fieldsArray.find(f => f.name === origName);
                        if (!fa || !fb || fm.has(obfName) || usedOrig.has(origName)) continue;
                        if (!isCompatibleField(fa, fb)) continue;
                    fm.set(obfName, origName);
                    usedOrig.add(origName);
                    const evidence = fieldEvidence.get(obfPath) || new Map();
                    evidence.set(obfName, { method: 'llm', confidence: typeof answer.confidence === 'number' ? answer.confidence : null, confirmed: false });
                    fieldEvidence.set(obfPath, evidence);
                }
                fieldMaps.set(obfPath, fm);
                } catch (error) {
                    warnings.push(`LLM field mapping error for ${leafOf(obfPath)}: ${error.message}`);
                }
            }
        }

        const unresolved = [];
        for (const obfNode of scopeNodes) {
            if (matches.has(obfNode._pmPath)) continue;
            const candidates = candidateList(obfNode, obfNode._pmPath, 3);
            unresolved.push({
                obf: obfNode._pmPath,
                leaf: obfNode._pmLeaf,
                kind: kindBucket(obfNode),
                direction: null,
                sample: null,
                candidates: candidates.map(c => ({
                    orig: c.type._pmPath,
                    score: Number(c.score.toFixed(4)),
                })),
            });
        }

        const messages = {};
        for (const [obfPath, origPath] of matches) {
            if (obfSchema.byPath.get(obfPath) instanceof protobuf.Type) messages[obfPath] = origPath;
        }
        const enums = {};
        for (const [obfPath, origPath] of matches) {
            if (obfSchema.byPath.get(obfPath) instanceof protobuf.Enum) enums[obfPath] = origPath;
        }

        const topLevel = [];

        const typeUrls = buildTypeUrls(matches, obfSchema);
        const locals = generateLocals(matches, fieldMaps, obfSchema);
        let rewritten = null;
        const wrapperFile = options.wrapperFile;
        if (wrapperFile && fs.existsSync(wrapperFile)) {
            rewritten = rewriteProto(fs.readFileSync(wrapperFile, 'utf8'), matches, fieldMaps);
        }

        return {
            realm,
            matches,
            reverse,
            meta,
            fieldMaps,
            fieldEvidence,
            enumMaps,
            oneofMaps,
            typeUrls,
            locals,
            rewritten,
            unresolved,
            warnings,
            topLevel,
            stats: {
                ...stats,
                matched: matches.size,
                scope: scopeNodes.length,
                topLevel: 0,
                topLevelMatched: topLevel.length,
                originals: origSchema.types.length,
                obfuscated: obfSchema.types.length,
            },
            llm: llm ? { enabled: !!llm.enabled, model: llm.model, stats: llm.stats, error: llmError } : { enabled: false },
            durationMs: Date.now() - started,
            schemas: { obf: obfSchema, orig: origSchema },
        };
    });
}

function toJsonResult(result, protocolVersion = null) {
    return {
        realm: result.realm,
        protocolVersion: protocolVersion || null,
        generatedAt: new Date().toISOString(),
        stats: result.stats,
        llm: result.llm,
        durationMs: result.durationMs,
        messages: mapToObject(result.matches),
        typeEvidence: mapToObject(result.meta),
        enums: Object.fromEntries(
            [...result.matches.entries()]
                .filter(([obfPath]) => result.schemas.obf.byPath.get(obfPath) instanceof protobuf.Enum)
                .sort(([a], [b]) => a.localeCompare(b))
        ),
        fields: mapsToObjects(result.fieldMaps),
        fieldEvidence: mapsToObjects(result.fieldEvidence || new Map()),
        enumValues: mapsToObjects(result.enumMaps),
        oneofs: mapsToObjects(result.oneofMaps),
        typeUrls: result.typeUrls,
        locals: result.locals,
        topLevel: result.topLevel,
        unresolved: result.unresolved,
        warnings: result.warnings,
    };
}

function reportJson(result) {
    const byMethod = {};
    for (const record of result.meta.values()) {
        byMethod[record.method] = (byMethod[record.method] || 0) + 1;
    }
    return {
        realm: result.realm,
        generatedAt: new Date().toISOString(),
        stats: result.stats,
        byMethod,
        llm: result.llm,
        durationMs: result.durationMs,
        matchedTopLevel: result.topLevel,
        unresolved: result.unresolved,
        warnings: result.warnings,
    };
}

module.exports = {
    mapRealm,
    toJsonResult,
    reportJson,
    resolveType,
    loadManualMappings,
    transitiveClosure,
    decodeDump,
};
