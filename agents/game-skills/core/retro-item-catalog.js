'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function templateKey(value) {
    if (Number.isSafeInteger(value) && value >= 0) return String(value);
    if (typeof value === 'string' && /^\d+$/.test(value)) return String(Number(value));
    return null;
}

function createRetroItemCatalog(options = {}) {
    const file = path.resolve(options.file || process.env.ORGANIZER_RETRO_ITEMS_FILE || path.join(os.homedir(), '.dofus-organizer', 'items.json'));
    let loaded = false, loadedAt = null, loadError = null, byTemplateId = new Map();

    function load() {
        if (loaded) return;
        loaded = true;
        loadedAt = Date.now();
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (!Array.isArray(parsed)) throw new Error('Retro item catalog root must be an array.');
            const index = new Map();
            for (const value of parsed) {
                if (!value || typeof value !== 'object') continue;
                const key = templateKey(value.id ?? value.templateId);
                if (!key) continue;
                index.set(key, Object.freeze({ ...value, id: Number(key) }));
            }
            byTemplateId = index;
        } catch (error) {
            loadError = error?.message || String(error);
            byTemplateId = new Map();
        }
    }

    function get(templateId) {
        load();
        const key = templateKey(templateId);
        return key ? byTemplateId.get(key) || null : null;
    }

    function enrichItem(item) {
        if (!item || typeof item !== 'object') return item;
        const template = get(item.templateId);
        return {
            ...item,
            name: template?.name ?? null,
            type: template?.type ?? null,
            level: template?.level ?? null
        };
    }

    function status() {
        load();
        return {
            available: !loadError,
            file,
            itemCount: byTemplateId.size,
            loadedAt,
            error: loadError
        };
    }

    load();
    return { get, enrichItem, status };
}

module.exports = { createRetroItemCatalog, templateKey };
