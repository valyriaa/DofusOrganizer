const protobuf = require('protobufjs');
const { PRIMITIVES, NUMERIC, kindOfField, isAnyField } = require('./schema');

function hungarianMin(cost) {
    let a = cost;
    let transposed = false;
    if (a.length > (a[0] ? a[0].length : 0)) {
        transposed = true;
        a = a[0].map((_, j) => a.map(row => row[j]));
    }
    const n = a.length;
    const m = n && a[0] ? a[0].length : 0;
    if (!n || !m) return { cost: 0, pairs: [] };

    const INF = 1e100;
    const u = new Array(n + 1).fill(0);
    const v = new Array(m + 1).fill(0);
    const p = new Array(m + 1).fill(0);
    const way = new Array(m + 1).fill(0);

    for (let i = 1; i <= n; i++) {
        p[0] = i;
        let j0 = 0;
        const minv = new Array(m + 1).fill(INF);
        const used = new Array(m + 1).fill(false);
        do {
            used[j0] = true;
            const i0 = p[j0];
            let delta = INF;
            let j1 = 0;
            for (let j = 1; j <= m; j++) {
                if (used[j]) continue;
                const cur = a[i0 - 1][j - 1] - u[i0] - v[j];
                if (cur < minv[j]) {
                    minv[j] = cur;
                    way[j] = j0;
                }
                if (minv[j] < delta) {
                    delta = minv[j];
                    j1 = j;
                }
            }
            for (let j = 0; j <= m; j++) {
                if (used[j]) {
                    u[p[j]] += delta;
                    v[j] -= delta;
                } else {
                    minv[j] -= delta;
                }
            }
            j0 = j1;
        } while (p[j0] !== 0);
        do {
            const j1 = way[j0];
            p[j0] = p[j1];
            j0 = j1;
        } while (j0);
    }

    const rowToCol = new Array(n).fill(-1);
    for (let j = 1; j <= m; j++) {
        if (p[j] && p[j] <= n) rowToCol[p[j] - 1] = j - 1;
    }

    let total = 0;
    const pairs = [];
    for (let i = 0; i < n; i++) {
        const j = rowToCol[i];
        if (j < 0) continue;
        total += a[i][j];
        if (transposed) pairs.push({ a: j, b: i, weight: -a[i][j] });
        else pairs.push({ a: i, b: j, weight: -a[i][j] });
    }
    return { cost: total, pairs };
}

function hungarianMax(weights) {
    if (!weights.length || !weights[0] || !weights[0].length) return { score: 0, pairs: [] };
    const cost = weights.map(row => row.map(w => -w));
    const result = hungarianMin(cost);
    return {
        score: result.pairs.reduce((sum, pair) => sum + weights[pair.a][pair.b], 0),
        pairs: result.pairs.filter(pair => pair.b < weights[pair.a].length),
    };
}

function primitiveSim(a, b) {
    if (a === b) return 1;
    if (a === 'any' || b === 'any') return a === b ? 1 : 0;
    if (a === 'msg' || b === 'msg' || a === 'enum' || b === 'enum') return 0;
    return NUMERIC.has(a) && NUMERIC.has(b) ? 0.5 : 0;
}

function enumSim(a, b) {
    if (!(a instanceof protobuf.Enum) || !(b instanceof protobuf.Enum)) return 0;
    const av = Object.values(a.values).sort((x, y) => x - y);
    const bv = Object.values(b.values).sort((x, y) => x - y);
    if (!av.length && !bv.length) return 1;
    const bSet = new Set(bv);
    const overlap = av.filter(v => bSet.has(v)).length;
    return (2 * overlap) / (av.length + bv.length);
}

function makeSimilarity(options = {}) {
    const maxDepth = options.maxDepth || 3;
    const typeMemo = new Map();
    const fieldMemo = new Map();

    function typeSim(a, b, depth = maxDepth) {
        if (!a || !b) return 0;
        if (a === b) return 1;
        const aEnum = a instanceof protobuf.Enum;
        const bEnum = b instanceof protobuf.Enum;
        if (aEnum !== bEnum) return 0;
        if (aEnum) return enumSim(a, b);
        if (!(a instanceof protobuf.Type) || !(b instanceof protobuf.Type)) return 0;

        const af = a.fieldsArray;
        const bf = b.fieldsArray;
        if (!af.length && !bf.length) return 1;
        if (!af.length || !bf.length) return 0;

        if (depth <= 0) return 0.25;

        const key = `${a._pmId}|${b._pmId}|${depth}`;
        if (typeMemo.has(key)) return typeMemo.get(key);
        typeMemo.set(key, 0.2);

        const weights = af.map(fa => bf.map(fb => fieldSim(fa, fb, depth - 1)));
        const { score } = hungarianMax(weights);
        const result = score / Math.max(af.length, bf.length);
        typeMemo.set(key, result);
        return result;
    }

    function fieldSim(fa, fb, depth = maxDepth) {
        if (!fa || !fb) return 0;
        const ka = kindOfField(fa);
        const kb = kindOfField(fb);
        let s = primitiveSim(ka, kb);
        if (s <= 0) return 0;

        if (ka === 'msg' && kb === 'msg') {
            s = 0.35 + 0.65 * typeSim(fa.resolvedType, fb.resolvedType, depth - 1);
        } else if (ka === 'enum' && kb === 'enum') {
            s = 0.35 + 0.65 * enumSim(fa.resolvedType, fb.resolvedType);
        }

        if (fa.repeated === fb.repeated) s += 0.10;
        else s -= 0.15;
        if (!!fa.partOf === !!fb.partOf) s += 0.05;
        else s -= 0.10;
        if (fa.id === fb.id) s += 0.03;
        if (fa.index === fb.index) s += 0.03;
        return Math.max(0, s);
    }

    function alignFields(a, b, depth = maxDepth) {
        const af = a.fieldsArray;
        const bf = b.fieldsArray;
        if (!af.length || !bf.length) return { score: 0, pairs: [] };
        const weights = af.map(fa => bf.map(fb => fieldSim(fa, fb, depth)));
        const result = hungarianMax(weights);
        const pairs = result.pairs.map(pair => ({
            a: af[pair.a],
            b: bf[pair.b],
            weight: weights[pair.a][pair.b],
        }));
        return { score: result.score, pairs };
    }

    return { typeSim, fieldSim, alignFields, hungarianMax };
}

function scalarSignature(type) {
    return type.fieldsArray
        .filter(f => PRIMITIVES.has(f.type) || isAnyField(f))
        .map(f => `${kindOfField(f)}${f.repeated ? '[]' : ''}${f.optional ? '?' : ''}`)
        .sort();
}

function cheapFeatures(type) {
    const fields = type.fieldsArray;
    return {
        fieldCount: fields.length,
        scalarSig: scalarSignature(type),
        repeatedCount: fields.filter(f => f.repeated).length,
        msgCount: fields.filter(f => kindOfField(f) === 'msg').length,
        enumCount: fields.filter(f => kindOfField(f) === 'enum').length,
        anyCount: fields.filter(f => isAnyField(f)).length,
    };
}

function multisetDice(a, b) {
    if (!a.length && !b.length) return 1;
    const counts = new Map();
    for (const item of a) counts.set(item, (counts.get(item) || 0) + 1);
    let overlap = 0;
    for (const item of b) {
        const c = counts.get(item) || 0;
        if (c > 0) {
            overlap++;
            counts.set(item, c - 1);
        }
    }
    return (2 * overlap) / (a.length + b.length);
}

function prefilter(obf, orig) {
    if (!(obf instanceof protobuf.Type) || !(orig instanceof protobuf.Type)) {
        return (obf instanceof protobuf.Enum) === (orig instanceof protobuf.Enum);
    }
    const a = cheapFeatures(obf);
    const b = cheapFeatures(orig);
    const maxCount = Math.max(a.fieldCount, b.fieldCount, 1);
    if (Math.abs(a.fieldCount - b.fieldCount) > Math.max(3, Math.ceil(maxCount * 0.6))) return false;
    if (Math.abs(a.repeatedCount - b.repeatedCount) > Math.max(2, Math.ceil(maxCount * 0.5))) return false;
    if (Math.abs(a.msgCount - b.msgCount) > Math.max(3, Math.ceil(maxCount * 0.7))) return false;
    if (a.anyCount !== b.anyCount) return false;
    if (a.scalarSig.length || b.scalarSig.length) {
        if (multisetDice(a.scalarSig, b.scalarSig) < 0.25) return false;
    }
    return true;
}

module.exports = {
    hungarianMax,
    makeSimilarity,
    primitiveSim,
    enumSim,
    cheapFeatures,
    scalarSignature,
    multisetDice,
    prefilter,
};
