'use strict';

// Only bundled and explicitly installed files are published over MCP. Local
// agent memory, session drafts and packet dumps are intentionally not scanned.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseMarkdown, compatibility } = require('./game-skills/catalog');
const { validateRecording } = require('./recordings/validate');

const MAX_FILE = 256 * 1024;
const DOCUMENT_EXTENSIONS = new Set(['.md', '.txt']);
const SEARCH_STOP_WORDS = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'by', 'can', 'for', 'from', 'have', 'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'please', 'the', 'to', 'what', 'with', 'you']);

function normalizedWords(value) {
    return String(value || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]+/g) || [];
}

function compactAliases(value) {
    const words = normalizedWords(value);
    const aliases = new Set();
    for (let start = 0; start < words.length; start++) {
        for (let end = start + 1; end <= Math.min(words.length, start + 5); end++) {
            const group = words.slice(start, end);
            aliases.add(group.join(''));
            if (group.length >= 3) {
                for (let skip = 1; skip < group.length - 1; skip++) {
                    aliases.add(group.filter((_, index) => index !== skip).join(''));
                }
            }
        }
    }
    return aliases;
}

function knowledgeScore(item, query, terms) {
    const name = normalizedWords(item.name);
    const file = normalizedWords(item.path);
    const description = normalizedWords(item.description);
    const content = normalizedWords(item.content);
    const aliases = compactAliases(`${item.name} ${item.path}`);
    const compactQuery = query.replace(/[^a-z0-9]/g, '');
    if (compactQuery && (aliases.has(compactQuery) || name.join('') === compactQuery || file.join('') === compactQuery)) return { score: 10000, matchedTerms: terms.length };
    let score = 0, matchedTerms = 0;
    for (const term of terms) {
        let matched = false;
        if (name.includes(term)) { score += 30; matched = true; }
        else if (aliases.has(term)) { score += 24; matched = true; }
        if (file.includes(term)) { score += 18; matched = true; }
        if (description.includes(term)) { score += 8; matched = true; }
        if (content.includes(term)) { score += 1; matched = true; }
        if (matched) matchedTerms++;
    }
    return { score, matchedTerms };
}

function createKnowledgeCatalog({ bundledRoot = __dirname, knowledgeRoot } = {}) {
    if (knowledgeRoot && (typeof knowledgeRoot !== 'string' || !path.isAbsolute(knowledgeRoot))) throw new Error('MCP knowledge directory must be an absolute path.');
    function collect() {
        const items = [];
        let skipped = 0;
        function visit(base, relative, source, kindForFile, extensions) {
            const directory = path.join(base, relative);
            let entries;
            try {
                if (!fs.lstatSync(directory).isDirectory()) { skipped++; return; }
                entries = fs.readdirSync(directory, { withFileTypes: true });
            }
            catch (error) { if (error.code !== 'ENOENT') skipped++; return; }
            for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
                const child = path.join(relative, entry.name);
                if (entry.isDirectory()) visit(base, child, source, kindForFile, extensions);
                else if (entry.isFile()) {
                    const extension = path.extname(entry.name).toLowerCase();
                    if (extensions.has(extension)) add(base, child, source, kindForFile(extension, child));
                }
            }
        }
        function add(base, relative, source, kind) {
            try {
                const file = path.join(base, relative);
                const stat = fs.lstatSync(file);
                if (!stat.isFile() || stat.size > MAX_FILE) { skipped++; return; }
                const content = fs.readFileSync(file, 'utf8');
                let info;
                if (kind === 'record') {
                    const record = JSON.parse(content);
                    if (record.format_version !== 3 || !validateRecording(record).valid) { skipped++; return; }
                    info = { name: record.title, description: record.game_knowledge.map(item => item.topic).join(', '), scope: record.scope, status: 'published', recordingId: record.id };
                } else if (kind === 'skill') {
                    info = parseMarkdown(content, file);
                } else {
                    info = { name: path.basename(relative), description: kind === 'helper' ? 'Dynamically discovered helper or game-script source; inspect its runtime and dependencies before use.' : '', scope: { game: null, game_version: null }, status: 'installed' };
                }
                const key = `${source}/${kind}/${relative.split(path.sep).join('/')}`;
                const id = `${kind}-${source}-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
                const mimeType = relative.endsWith('.json') ? 'application/json' : relative.endsWith('.js') ? 'text/javascript' : relative.endsWith('.txt') ? 'text/plain' : 'text/markdown';
                items.push({ id, kind, source, path: relative.split(path.sep).join('/'), ...info, uri: `organizer://knowledge/${id}`, mimeType, content });
            } catch { skipped++; }
        }
        const skillFiles = extension => DOCUMENT_EXTENSIONS.has(extension) ? 'skill' : 'helper';
        visit(bundledRoot, 'skills/organizer-dofus', 'bundled', skillFiles, new Set(['.md', '.txt', '.js', '.json']));
        visit(bundledRoot, 'game-skills', 'bundled', extension => extension === '.js' ? 'helper' : 'skill', new Set(['.md', '.txt', '.js']));
        visit(bundledRoot, 'recordings/records', 'bundled', () => 'record', new Set(['.json']));
        if (knowledgeRoot) {
            visit(knowledgeRoot, 'skills', 'admin', skillFiles, new Set(['.md', '.txt', '.js', '.json']));
            visit(knowledgeRoot, 'records', 'admin', () => 'record', new Set(['.json']));
            visit(knowledgeRoot, 'helpers', 'admin', () => 'helper', new Set(['.js', '.md', '.txt', '.json']));
        }
        return { items, skipped };
    }
    return {
        list({ query = '', kind, game, version, offset = 0, limit = 50 } = {}) {
            const { items, skipped } = collect();
            const needle = String(query).toLowerCase().trim();
            const terms = [...new Set(normalizedWords(needle).filter(word => word.length > 1 && !SEARCH_STOP_WORDS.has(word)))];
            let filtered = items.filter(item => (!kind || item.kind === kind) && compatibility(item.scope, game, version) !== 'mismatch');
            if (needle) {
                const ranked = filtered.map(item => ({ item, ...knowledgeScore(item, needle, terms) })).filter(entry => entry.score > 0);
                const exact = ranked.filter(entry => entry.score >= 10000);
                let relevant = exact;
                if (!relevant.length) {
                    const strongest = Math.max(0, ...ranked.map(entry => entry.matchedTerms));
                    relevant = terms.length > 1 && strongest >= 2
                        ? ranked.filter(entry => entry.matchedTerms === strongest)
                        : ranked;
                }
                filtered = relevant.sort((a, b) => b.score - a.score || a.item.path.localeCompare(b.item.path)).map(entry => entry.item);
            }
            const entries = filtered.slice(offset, offset + limit).map(({ content, ...item }) => ({ ...item, compatibility: compatibility(item.scope, game, version) }));
            return { total: filtered.length, offset, nextOffset: offset + entries.length < filtered.length ? offset + entries.length : null, skipped, entries };
        },
        get(id) {
            return collect().items.find(item => item.id === id) || null;
        }
    };
}

module.exports = { createKnowledgeCatalog };
