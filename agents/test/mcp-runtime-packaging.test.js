'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { copyBundledKnowledge, copyMcpServerRuntime } = require('../package-knowledge');

test('MCP runtime is staged beside the packaged app without diagnostics or local records', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-mcp-package-'));
    try {
        const agentRoot = path.join(root, 'agents');
        const resourcesRoot = path.join(root, 'resources');
        const put = (base, relative, value = 'runtime') => {
            const file = path.join(base, relative);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, value);
        };
        fs.mkdirSync(resourcesRoot, { recursive: true });
        for (const relative of [
            'server.js', 'knowledge-catalog.js', 'package.json',
            'core/navigation-controller.js', 'core/fm-controller.js', 'core/fm-api.js', 'game-skills/catalog.js', 'game-skills/retro_fm.js',
            'recordings/dump-store.js', 'recordings/records/local.json',
            'skills/organizer-dofus/schemas/recording-v3.schema.json',
            'node_modules/@modelcontextprotocol/sdk/server/mcp.js',
            'node_modules/.bin/mcp', 'diagnostics/private.js', 'test/private.test.js',
            'maps_out/12.json', 'diagnostics/retro/extractor_cli.js'
        ]) put(agentRoot, relative);
        put(agentRoot, 'diagnostics/retro/mapdef-index.json', JSON.stringify({
            format: 'dofus-retro-mapdef-key-index', format_version: 1, records: [{ mapId: 12, date: '20240102030405', key: '0011' }]
        }));
        put(path.join(root, 'core'), 'net/mapping/dofus/versioned.js');

        copyMcpServerRuntime(agentRoot, resourcesRoot);
        const knowledgeRoot = path.join(resourcesRoot, 'app', 'agent-knowledge');
        copyBundledKnowledge(agentRoot, knowledgeRoot);

        const packagedAgents = path.join(resourcesRoot, 'agents');
        for (const relative of [
            'server.js', 'knowledge-catalog.js', 'core/navigation-controller.js', 'core/fm-controller.js', 'core/fm-api.js',
            'game-skills/catalog.js', 'recordings/dump-store.js',
            'skills/organizer-dofus/schemas/recording-v3.schema.json',
            'node_modules/@modelcontextprotocol/sdk/server/mcp.js'
        ]) assert.ok(fs.existsSync(path.join(packagedAgents, relative)), relative);
        assert.ok(fs.existsSync(path.join(resourcesRoot, 'core/net/mapping/dofus/versioned.js')));
        assert.ok(fs.existsSync(path.join(knowledgeRoot, 'game-skills/retro_fm.js')));
        for (const relative of [
            'recordings/records/local.json', 'node_modules/.bin/mcp',
            'diagnostics/private.js', 'test/private.test.js', 'maps_out/12.json'
        ]) assert.equal(fs.existsSync(path.join(packagedAgents, relative)), false, relative);
        const packagedMapDefIndex = path.join(knowledgeRoot, 'map-extractors/retro/mapdef-index.json');
        assert.deepEqual(JSON.parse(fs.readFileSync(packagedMapDefIndex, 'utf8')).records, [
            { mapId: 12, date: '20240102030405', key: '0011' }
        ]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
