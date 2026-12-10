const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { typeInfo } = require('./schema');

function sha1(text) {
    return crypto.createHash('sha1').update(text).digest('hex');
}

function extractJson(text) {
    if (!text) return null;
    const trimmed = text.trim();
    try {
        return JSON.parse(trimmed);
    } catch (_) {
        const start = trimmed.indexOf('{');
        const end = trimmed.lastIndexOf('}');
        if (start < 0 || end <= start) return null;
        try {
            return JSON.parse(trimmed.slice(start, end + 1));
        } catch (_) {
            return null;
        }
    }
}

function compactType(node, depth, options = {}) {
    if (!node) return null;
    const info = typeInfo(node, 0);
    if (!info) return null;
    if (info.kind === 'enum') {
        return {
            name: info.leaf,
            kind: 'enum',
            values: info.values.slice(0, options.maxEnumValues || 40),
        };
    }
    const maxFields = options.maxFields || 70;
    const out = {
        name: info.leaf,
        kind: 'msg',
        fieldCount: info.fields.length,
        fields: info.fields.slice(0, maxFields).map(f => ({
            id: f.id,
            name: f.name,
            type: f.kind === 'msg' || f.kind === 'enum' ? (f.resolved || f.type).split('.').pop() : f.type,
            kind: f.kind,
            repeated: f.repeated,
            optional: f.optional,
            oneof: f.oneof,
        })),
    };
    if (depth > 0) {
        const children = {};
        let count = 0;
        for (const field of node.fieldsArray) {
            if (!field.resolvedType || field.resolvedType._pmKind === 'enum') continue;
            const childPath = field.resolvedType._pmPath;
            if (children[childPath]) continue;
            if (count >= (options.maxChildren || 10)) break;
            children[childPath] = compactType(field.resolvedType, depth - 1, {
                ...options,
                maxFields: options.maxChildFields || 35,
            });
            count++;
        }
        out.children = children;
    }
    return out;
}

class LlmClient {
    constructor(options = {}) {
        this.apiKey = options.apiKey || process.env.OPENAI_API_KEY || null;
        this.model = options.model || process.env.OPENAI_MODEL || 'gpt-4o-mini';
        this.baseUrl = options.baseUrl || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
        this.cachePath = options.cachePath || null;
        this.logger = options.logger || console;
        this.stats = { calls: 0, cached: 0, errors: 0 };
        this.cache = {};
        if (this.cachePath && fs.existsSync(this.cachePath)) {
            try {
                this.cache = JSON.parse(fs.readFileSync(this.cachePath, 'utf8'));
            } catch (_) {
                this.cache = {};
            }
        }
    }

    get enabled() {
        return !!this.apiKey;
    }

    save() {
        if (!this.cachePath) return;
        fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
        fs.writeFileSync(this.cachePath, JSON.stringify(this.cache, null, 2));
    }

    async complete(system, user, options = {}) {
        if (!this.apiKey) throw new Error('OPENAI_API_KEY is not set');
        const key = sha1(`${this.model}\n${system}\n${user}`);
        if (this.cache[key]) {
            this.stats.cached++;
            return this.cache[key];
        }

        const url = `${this.baseUrl.replace(/\/$/, '')}/chat/completions`;
        const body = {
            model: this.model,
            messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
            ],
            temperature: 0,
            max_tokens: options.maxTokens || 900,
            response_format: { type: 'json_object' },
        };

        let response;
        let lastError;
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                response = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${this.apiKey}`,
                    },
                    body: JSON.stringify(body),
                    signal: AbortSignal.timeout(options.timeout || 60000),
                });
                if (response.status === 400 && body.response_format) {
                    delete body.response_format;
                    response = await fetch(url, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            Authorization: `Bearer ${this.apiKey}`,
                        },
                        body: JSON.stringify(body),
                        signal: AbortSignal.timeout(options.timeout || 60000),
                    });
                }
                if (response.ok) break;
                lastError = new Error(`OpenAI HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
            } catch (error) {
                lastError = error;
            }
            if (attempt < 3) await new Promise(resolve => setTimeout(resolve, attempt * 1000));
        }

        if (!response || !response.ok) {
            this.stats.errors++;
            throw lastError || new Error('OpenAI request failed');
        }

        const json = await response.json();
        const choice = json.choices && json.choices[0];
        const content = choice && choice.message && choice.message.content;
        const parsed = extractJson(content);
        if (!parsed) {
            this.stats.errors++;
            throw new Error(`OpenAI returned non-JSON content: ${String(content).slice(0, 300)}`);
        }
        this.stats.calls++;
        this.cache[key] = parsed;
        this.save();
        return parsed;
    }

    async chooseType(args) {
        const { realm, obfType, candidates, hints } = args;
        const system = [
            'You reverse-engineer obfuscated protobuf schemas.',
            'Obfuscated type and field names are random. Field numbers, field types, repetition, oneof membership and nested structure are the reliable signals.',
            'The two schemas may come from slightly different game versions, so a few fields may be added, removed, reordered or renumbered.',
            'Choose the single best original message for the obfuscated message.',
            'Some candidates may already be provisionally assigned to another obfuscated type; prefer an unassigned candidate unless the schema clearly favors the assigned one.',
            'Return strict JSON only: {"choice": "<full original type name or null>", "confidence": <0..1>, "reason": "<short>"}.',
        ].join(' ');

        const payload = {
            realm,
            obfuscatedType: compactType(obfType, 1, { maxFields: 70, maxChildren: 10 }),
            knownFacts: hints || [],
            candidates: candidates.map(c => ({
                name: c.type._pmPath,
                structuralScore: Number(c.score.toFixed(3)),
                provisionallyAssignedTo: c.takenBy || null,
                type: compactType(c.type, 0, { maxFields: 50 }),
            })),
        };
        return this.complete(system, JSON.stringify(payload), { maxTokens: 700 });
    }

    async mapFields(args) {
        const { realm, obfType, origType, hints, alreadyMapped } = args;
        const system = [
            'You align fields between an obfuscated protobuf message and the original message it was matched to.',
            'Use field numbers, field types, repetition, oneof membership and nested types.',
            'Field numbers may differ slightly between schema versions.',
            'Map only fields you are confident about. Never map one original field twice.',
            'Return strict JSON only: {"fieldMap": {"<obfField>": "<origField>"}, "confidence": <0..1>}.',
        ].join(' ');

        const payload = {
            realm,
            obfuscatedType: compactType(obfType, 1, { maxFields: 70, maxChildren: 10 }),
            originalType: compactType(origType, 1, { maxFields: 70, maxChildren: 10 }),
            knownFacts: hints || [],
            alreadyMapped: alreadyMapped || {},
        };
        return this.complete(system, JSON.stringify(payload), { maxTokens: 900 });
    }
}

module.exports = { LlmClient, compactType, extractJson };
