const protobuf = require('protobufjs');
const { isAnyField, kindOfField, NUMERIC } = require('./schema');
const { makeSimilarity, hungarianMax, prefilter } = require('./similarity');

function pathOf(type) {
    return type.fullName.replace(/^\./, '');
}

function parentIndex(schema) {
    const result = new Map();
    for (const type of schema.types) {
        if (!(type instanceof protobuf.Type)) continue;
        for (const field of type.fieldsArray) {
            if (!field.resolvedType || isAnyField(field)) continue;
            const child = pathOf(field.resolvedType);
            if (!result.has(child)) result.set(child, new Set());
            result.get(child).add(pathOf(type));
        }
    }
    return result;
}

function affectedTypes(schema, changedTypes) {
    const parents = parentIndex(schema);
    const result = new Set(changedTypes);
    const queue = [...result];
    while (queue.length) {
        for (const parent of parents.get(queue.shift()) || []) {
            if (result.has(parent)) continue;
            result.add(parent);
            queue.push(parent);
        }
    }
    return result;
}

function propagateManualType({ mapping, obfuscated, original, obfPath, originalPath }) {
    let nextId = 1;
    for (const type of [...obfuscated.types, ...original.types]) type._pmId = nextId++;
    const sim = makeSimilarity({ maxDepth: 3 });
    const obfParents = parentIndex(obfuscated);
    const origParents = parentIndex(original);
    const beforeCount = Object.keys(mapping.messages).length;
    const previousMessages = { ...mapping.messages };
    const displaced = new Map();
    const conflicts = [];
    const conflictKeys = new Set();
    const changedTypes = new Set();
    const confirmed = new Map();
    const invalidated = new Set();
    const queue = [];
    const queued = new Set();
    const processed = new Map();

    mapping.fields ||= {};
    mapping.unresolved ||= [];
    mapping.manual ||= {};
    mapping.manual.types ||= {};
    mapping.manual.fields ||= {};
    mapping.manual.autoFields ||= {};
    for (const item of mapping.topLevel || []) {
        if (item.method === 'manual' && mapping.messages[item.obf] === item.orig && !mapping.manual.types[item.obf]) {
            mapping.manual.types[item.obf] = item.orig;
        }
    }

    function conflict(name, target, reason) {
        const key = `${name}\0${target}\0${reason}`;
        if (conflictKeys.has(key)) return;
        conflictKeys.add(key);
        conflicts.push({ obfuscatedType: name, originalType: target, reason });
    }

    function enqueue(name) {
        if (!mapping.messages[name] || queued.has(name)) return;
        queued.add(name);
        queue.push(name);
    }

    function hasManualChoices(name) {
        return !!mapping.manual.types[name] || Object.keys(mapping.manual.fields[name] || {}).length > 0;
    }

    function unresolved(name, previous) {
        const type = obfuscated.byPath.get(name);
        let entry = mapping.unresolved.find(item => item.obf === name);
        if (!entry) {
            entry = { obf: name, leaf: type?.name || name.split('.').pop(), kind: type instanceof protobuf.Enum ? 'enum' : 'msg', direction: null, sample: null, candidates: [] };
            mapping.unresolved.push(entry);
        }
        if (!Array.isArray(entry.candidates)) entry.candidates = [];
        if (previous && !entry.candidates.some(candidate => candidate.orig === previous)) {
            entry.candidates.unshift({ orig: previous, score: null });
        }
        return entry;
    }

    function remove(name) {
        const previous = mapping.messages[name];
        if (!previous) return;
        delete mapping.messages[name];
        delete mapping.fields[name];
        if (mapping.oneofs) delete mapping.oneofs[name];
        if (mapping.enums) delete mapping.enums[name];
        if (mapping.enumValues) delete mapping.enumValues[name];
        delete mapping.manual.types[name];
        delete mapping.manual.fields[name];
        delete mapping.manual.autoFields[name];
        confirmed.delete(name);
        invalidated.add(name);
        unresolved(name, previous);
        const type = obfuscated.byPath.get(name);
        displaced.set(name, { obfuscatedType: name, packetType: `type.ankama.com/${type?.name || name.split('.').pop()}` });
        changedTypes.add(name);
        for (const parent of obfParents.get(name) || []) enqueue(parent);
    }

    function bind(name, target, explicit = false) {
        const node = obfuscated.byPath.get(name);
        const targetNode = original.byPath.get(target);
        if (!node || !targetNode || (node instanceof protobuf.Enum) !== (targetNode instanceof protobuf.Enum)) return false;
        if (!explicit && ((confirmed.has(name) && confirmed.get(name) !== target) ||
            (mapping.messages[name] && mapping.messages[name] !== target && hasManualChoices(name)))) {
            conflict(name, target, 'conflicts with a confirmed mapping');
            return false;
        }
        const owners = Object.entries(mapping.messages).filter(([other, value]) => other !== name && value === target).map(([other]) => other);
        if (!explicit && owners.some(owner => confirmed.has(owner) || hasManualChoices(owner))) {
            conflict(name, target, 'original type has a confirmed owner');
            return false;
        }
        const old = mapping.messages[name];
        if (old === target && !owners.length) {
            confirmed.set(name, target);
            enqueue(name);
            return false;
        }
        for (const owner of owners) remove(owner);
        if (old && old !== target) remove(name);
        mapping.messages[name] = target;
        invalidated.delete(name);
        if (node instanceof protobuf.Enum) {
            mapping.enums ||= {};
            mapping.enums[name] = target;
        }
        mapping.unresolved = mapping.unresolved.filter(item => item.obf !== name);
        displaced.delete(name);
        confirmed.set(name, target);
        changedTypes.add(name);
        enqueue(name);
        for (const parent of obfParents.get(name) || []) enqueue(parent);
        return true;
    }

    bind(obfPath, originalPath, true);
    mapping.manual.types[obfPath] = originalPath;

    function fieldWeight(a, b) {
        if (!!a.map !== !!b.map || !!a.repeated !== !!b.repeated || (a.map && a.keyType !== b.keyType)) return 0;
        const ka = kindOfField(a);
        const kb = kindOfField(b);
        let score = sim.fieldSim(a, b, 3);
        // Version changes can turn a numeric identifier into a string while retaining its field number.
        if (!score && a.id === b.id && (NUMERIC.has(ka) || ka === 'string') && (NUMERIC.has(kb) || kb === 'string')) score = 0.65;
        if (!score) return 0;
        if (a.resolvedType && b.resolvedType && !isAnyField(a) && !isAnyField(b)) {
            const current = mapping.messages[pathOf(a.resolvedType)];
            const target = pathOf(b.resolvedType);
            if (current === target) score += 0.4;
            else if (mapping.manual.types[pathOf(a.resolvedType)] || confirmed.has(pathOf(a.resolvedType))) score = Math.max(0, score - 0.15);
        }
        return score;
    }

    function alignFields(a, b) {
        const name = pathOf(a);
        const previous = mapping.fields[name] || {};
        const manual = mapping.manual.fields[name] || {};
        const auto = mapping.manual.autoFields[name] || {};
        const locks = { ...manual };
        const lockedTargets = new Map(Object.entries(locks).map(([from, to]) => [to, from]));
        for (const [from, to] of Object.entries(previous)) {
            if (locks[from] || auto[from] === to || lockedTargets.has(to)) continue;
            const af = a.fields[from];
            const bf = b.fields[to];
            if (!af || !bf) continue;
            if (af.resolvedType && bf.resolvedType && !isAnyField(af) && !isAnyField(bf)) {
                const child = pathOf(af.resolvedType);
                const selected = confirmed.get(child) || mapping.manual.types[child];
                if (selected && selected !== pathOf(bf.resolvedType)) continue;
            }
            locks[from] = to;
            lockedTargets.set(to, from);
        }
        const weights = a.fieldsArray.map(af => b.fieldsArray.map(bf => {
            if (locks[af.name] && locks[af.name] !== bf.name) return 0;
            if (lockedTargets.has(bf.name) && lockedTargets.get(bf.name) !== af.name) return 0;
            if (locks[af.name] === bf.name) return 5;
            const score = fieldWeight(af, bf);
            return score && previous[af.name] === bf.name ? score + 0.08 : score;
        }));
        const result = {};
        if (weights.length && b.fieldsArray.length) {
            for (const pair of hungarianMax(weights).pairs) {
                const af = a.fieldsArray[pair.a];
                const bf = b.fieldsArray[pair.b];
                const score = weights[pair.a][pair.b];
                if (score < 0.55 && locks[af.name] !== bf.name) continue;
                const row = weights[pair.a].filter((_, index) => index !== pair.b);
                const col = weights.map(rowValues => rowValues[pair.b]).filter((_, index) => index !== pair.a);
                const gap = Math.min(score - Math.max(0, ...row), score - Math.max(0, ...col));
                const anchored = af.resolvedType && bf.resolvedType && !isAnyField(af) && mapping.messages[pathOf(af.resolvedType)] === pathOf(bf.resolvedType);
                if (locks[af.name] !== bf.name && af.id !== bf.id && !anchored && gap < 0.06) continue;
                result[af.name] = bf.name;
            }
        }
        // Do not overwrite an unmapped field with another field's display name.
        for (const [from, to] of Object.entries(result)) {
            if (a.fields[to] && to !== from && !result[to] && locks[from] !== to) delete result[from];
        }
        mapping.manual.autoFields[name] = Object.fromEntries(Object.entries(result).filter(([from]) => !locks[from]));
        if (JSON.stringify(previous) !== JSON.stringify(result)) {
            mapping.fields[name] = result;
            changedTypes.add(name);
        }
        return result;
    }

    function alignEnum(a, b) {
        const byValue = new Map();
        for (const [name, value] of Object.entries(b.values)) if (!byValue.has(value)) byValue.set(value, name);
        const values = {};
        for (const [name, value] of Object.entries(a.values)) if (byValue.has(value)) values[name] = byValue.get(value);
        mapping.enumValues ||= {};
        if (JSON.stringify(mapping.enumValues[pathOf(a)] || {}) !== JSON.stringify(values)) {
            mapping.enumValues[pathOf(a)] = values;
            changedTypes.add(pathOf(a));
        }
    }

    function alignOneofs(a, b, fields) {
        const counts = new Map();
        for (const [from, to] of Object.entries(fields)) {
            const left = a.fields[from]?.partOf;
            const right = b.fields[to]?.partOf;
            if (!left || !right) continue;
            if (!counts.has(left.name)) counts.set(left.name, new Map());
            const targets = counts.get(left.name);
            targets.set(right.name, (targets.get(right.name) || 0) + 1);
        }
        const result = {};
        for (const [name, targets] of counts) {
            const ranked = [...targets.entries()].sort((a, b) => b[1] - a[1]);
            if (!ranked[1] || ranked[0][1] > ranked[1][1]) result[name] = ranked[0][0];
        }
        mapping.oneofs ||= {};
        if (JSON.stringify(mapping.oneofs[pathOf(a)] || {}) !== JSON.stringify(result)) {
            mapping.oneofs[pathOf(a)] = result;
            changedTypes.add(pathOf(a));
        }
    }

    function hasInvalidChild(a, b) {
        const name = pathOf(a);
        const fields = mapping.fields[name] || {};
        for (const field of a.fieldsArray) {
            if (!field.resolvedType || isAnyField(field)) continue;
            const originalField = b.fields[fields[field.name]];
            if (!originalField?.resolvedType || isAnyField(originalField)) continue;
            const child = pathOf(field.resolvedType);
            const expected = pathOf(originalField.resolvedType);
            const current = confirmed.get(child);
            const removed = invalidated.has(child) && !mapping.messages[child] && previousMessages[child] === expected;
            if (!removed && (!current || current === expected)) continue;
            if (current && b.fieldsArray.some(candidate => candidate.resolvedType && pathOf(candidate.resolvedType) === current &&
                !!candidate.repeated === !!field.repeated && !!candidate.map === !!field.map)) continue;
            if (hasManualChoices(name)) {
                conflict(name, pathOf(b), `field '${field.name}' conflicts with a confirmed child mapping`);
                continue;
            }
            return true;
        }
        return false;
    }

    function resolveParents(child, target) {
        const left = [...(obfParents.get(child) || [])];
        const right = [...(origParents.get(target) || [])];
        for (const parent of left) if (mapping.messages[parent]) enqueue(parent);
        if (!left.length || !right.length) return;
        const scores = left.map(name => right.map(origName => {
            const a = obfuscated.byPath.get(name);
            const b = original.byPath.get(origName);
            if (!(a instanceof protobuf.Type) || !(b instanceof protobuf.Type)) return 0;
            const leftFields = a.fieldsArray.filter(field => field.resolvedType && pathOf(field.resolvedType) === child);
            const rightFields = b.fieldsArray.filter(field => field.resolvedType && pathOf(field.resolvedType) === target);
            const matchingId = leftFields.some(af => rightFields.some(bf => af.id === bf.id &&
                !!af.repeated === !!bf.repeated && !!af.map === !!bf.map));
            if (!matchingId && !prefilter(a, b)) return 0;
            let support = 0;
            let contradictions = 0;
            for (const field of a.fieldsArray) {
                if (!field.resolvedType || isAnyField(field)) continue;
                const childPath = pathOf(field.resolvedType);
                const mapped = mapping.messages[childPath];
                if (!mapped) continue;
                if (b.fieldsArray.some(candidate => candidate.resolvedType && pathOf(candidate.resolvedType) === mapped &&
                    !!candidate.repeated === !!field.repeated && !!candidate.map === !!field.map)) support++;
                else if (confirmed.has(childPath) || mapping.manual.types[childPath]) contradictions++;
            }
            return Math.max(0, sim.typeSim(a, b, 3) + (matchingId ? 0.12 : 0) +
                Math.min(0.36, support * 0.12) - Math.min(0.4, contradictions * 0.2));
        }));
        for (let i = 0; i < left.length; i++) {
            const current = mapping.messages[left[i]];
            const ranked = right.map((name, j) => ({ name, index: j, score: scores[i][j] })).sort((a, b) => b.score - a.score);
            if (!current) {
                const proposed = ranked.filter(item => item.score >= 0.4).slice(0, 3)
                    .map(item => ({ orig: item.name, score: Number(item.score.toFixed(4)) }));
                if (proposed.length) {
                    const entry = unresolved(left[i]);
                    const seen = new Set(proposed.map(item => item.orig));
                    entry.candidates = [...proposed, ...entry.candidates.filter(item => !seen.has(item.orig))];
                }
            }
            const best = ranked[0];
            if (!best || best.score < 0.60 || (ranked[1] && best.score - ranked[1].score < 0.08)) {
                if (current && right.includes(current)) enqueue(left[i]);
                continue;
            }
            const competitors = left.map((name, row) => ({ name, score: scores[row][best.index] })).sort((a, b) => b.score - a.score);
            if (competitors[0].name !== left[i] || (competitors[1] && competitors[0].score - competitors[1].score < 0.08)) {
                if (current && right.includes(current)) enqueue(left[i]);
                continue;
            }
            if (current === best.name) enqueue(left[i]);
            else bind(left[i], best.name);
        }
    }

    let steps = 0;
    const maxSteps = Math.max(100, obfuscated.types.length * 10);
    while (queue.length && steps++ < maxSteps) {
        const name = queue.shift();
        queued.delete(name);
        const target = mapping.messages[name];
        const a = obfuscated.byPath.get(name);
        const b = original.byPath.get(target);
        if (!a || !b) continue;
        if (a instanceof protobuf.Type && b instanceof protobuf.Type && name !== obfPath && hasInvalidChild(a, b)) {
            remove(name);
            continue;
        }
        const childState = a instanceof protobuf.Type
            ? a.fieldsArray.map(field => field.resolvedType && mapping.messages[pathOf(field.resolvedType)] || '').join('|')
            : '';
        const signature = `${target}\0${JSON.stringify(mapping.fields[name] || {})}\0${childState}`;
        if (processed.get(name) === signature) continue;
        processed.set(name, signature);

        if (a instanceof protobuf.Enum && b instanceof protobuf.Enum) {
            alignEnum(a, b);
        } else if (a instanceof protobuf.Type && b instanceof protobuf.Type) {
            const fields = alignFields(a, b);
            alignOneofs(a, b, fields);
            for (const [from, to] of Object.entries(fields)) {
                const af = a.fields[from];
                const bf = b.fields[to];
                if (!af?.resolvedType || !bf?.resolvedType || isAnyField(af) || isAnyField(bf)) continue;
                if ((af.resolvedType instanceof protobuf.Enum) !== (bf.resolvedType instanceof protobuf.Enum)) continue;
                const child = pathOf(af.resolvedType);
                const childTarget = pathOf(bf.resolvedType);
                if (child === name && childTarget === target) continue;
                bind(child, childTarget);
            }
        }
        resolveParents(name, target);
    }
    if (queue.length) conflict(obfPath, originalPath, 'propagation did not converge');

    if (mapping.stats && typeof mapping.stats.matched === 'number') {
        mapping.stats.matched += Object.keys(mapping.messages).length - beforeCount;
    }
    if (Array.isArray(mapping.topLevel)) {
        mapping.topLevel = mapping.topLevel.filter(item => mapping.messages[item.obf]);
        for (const item of mapping.topLevel) {
            const target = mapping.messages[item.obf];
            if (target !== previousMessages[item.obf]) {
                Object.assign(item, { orig: target, origLeaf: target.split('.').pop(), method: item.obf === obfPath ? 'manual' : 'propagate' });
            }
        }
        if (mapping.stats && typeof mapping.stats.topLevelMatched === 'number') mapping.stats.topLevelMatched = mapping.topLevel.length;
    }
    return { displaced: [...displaced.values()], resolved: [...changedTypes].filter(name => mapping.messages[name]), changedTypes: [...changedTypes], conflicts };
}

module.exports = { propagateManualType, affectedTypes };
