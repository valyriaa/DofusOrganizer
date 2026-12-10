'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRetroItemCatalog } = require('../core/retro-item-catalog');

test('Retro item catalog loads once and resolves stable template IDs', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-items-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const file = path.join(directory, 'items.json');
    fs.writeFileSync(file, JSON.stringify([
        { id: 8856, type: 10, name: 'Ceinture Rasboulaire du Rasboul', level: 182 },
        { id: 7435, type: 78, name: 'Rune Do', level: 1 }
    ]));

    const catalog = createRetroItemCatalog({ file });
    assert.equal(catalog.status().itemCount, 2);
    assert.equal(catalog.get('8856').name, 'Ceinture Rasboulaire du Rasboul');
    assert.equal(catalog.enrichItem({ uid: 7, templateId: 7435, quantity: 2 }).name, 'Rune Do');

    fs.writeFileSync(file, '[]');
    assert.equal(catalog.get(8856).name, 'Ceinture Rasboulaire du Rasboul');
    assert.equal(catalog.status().itemCount, 2);
});
