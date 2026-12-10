'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { startServer } = require(process.env.ORGANIZER_MCP_TEST_SERVER || '../server');
const { copyBundledKnowledge } = require('../package-knowledge');
const { sourcePath: earlyStateSourcePath } = require('../core/early-state-observer');

const token = 'test-token-with-at-least-24-characters';

async function connect(t, options = {}) {
    const server = await startServer({ instances: [], token, port: 0, ...options });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const client = new Client({ name: 'knowledge-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    t.after(() => client.close());
    return client;
}

async function call(client, name, args = {}) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, undefined, result.content[0].text);
    return JSON.parse(result.content[0].text);
}

async function download(client, id) {
    const result = await client.callTool({ name: 'get_knowledge', arguments: { id } });
    assert.equal(result.isError, undefined, result.content[0].text);
    return { content: result.content[0].text, metadata: result.structuredContent };
}

test('MCP discovers and reads only installed knowledge and reflects administrator changes', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-knowledge-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    for (const dir of ['skills', 'records', 'helpers', 'drafts']) fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, 'skills', 'custom.md'), '---\nname: custom-navigation\ngame: shared\n---\n# Custom navigation\nReviewed guidance.\n');
    fs.writeFileSync(path.join(root, 'helpers', 'custom.js'), '// approved helper source\n');
    fs.writeFileSync(path.join(root, 'records', 'invalid.json'), '{"format_version":2}');
    fs.writeFileSync(path.join(root, 'drafts', 'secret.md'), '# private-draft-secret');
    fs.copyFileSync(path.join(__dirname, '../recordings/records/shared-map-navigation.json'), path.join(root, 'records', 'published.json'));
    try { fs.symlinkSync(path.join(root, 'drafts'), path.join(root, 'skills', 'linked'), 'dir'); }
    catch (error) { if (!['EPERM', 'ENOSYS'].includes(error.code)) throw error; }
    const client = await connect(t, { knowledgeRoot: root });
    assert.match(client.getInstructions(), /Use list_knowledge\/get_knowledge only when the task needs/);
    assert.match(client.getInstructions(), /Answer capability questions.*directly without tools/);
    assert.match(client.getInstructions(), /Use two modes\. Live mode:/);
    assert.match(client.getInstructions(), /wait for an explicit yes in chat/);
    assert.match(client.getInstructions(), /Diagnostic tools also require an open recording/);
    assert.match(client.getInstructions(), /To investigate this, open a recording session/);
    assert.match(client.getInstructions(), /Fast path for simple movement/);
    assert.match(client.getInstructions(), /reuse them; do not repeat list_contexts\/read_world_state/);
    assert.match(client.getInstructions(), /inline short Agent\.onRequest handler/);
    assert.match(client.getInstructions(), /Map\.move\(\{random:true,count:n\}\)/);
    assert.match(client.getInstructions(), /call start_recording directly/);
    assert.match(client.getInstructions(), /outdated Organizer-Dofus MCP server/);
    assert.equal(client.getServerVersion().version, '1.5.0');
    const names = (await client.listTools()).tools.map(item => item.name);
    for (const name of ['list_knowledge', 'get_knowledge', 'run_script', 'call_script', 'read_world_state', 'confirm_self_identity']) assert.ok(names.includes(name));
    assert.match(client.getInstructions(), /call confirm_self_identity once/);
    const startRecordingDescription = (await client.listTools()).tools.find(item => item.name === 'start_recording').description;
    assert.match(startRecordingDescription, /Capture alone does not approve investigation/);
    assert.match(startRecordingDescription, /loads the built-in recorder/);
    assert.match(client.getInstructions(), /query_recording/);
    assert.ok(!names.includes('plan_map_route'));
    assert.ok(!names.includes('plan_cell_path'));
    const result = await call(client, 'list_knowledge', { query: 'custom-navigation', game: 'retro' });
    assert.equal(result.total, 1);
    assert.ok(result.skipped >= 1);
    const item = result.entries[0];
    assert.equal(item.source, 'admin');
    assert.equal(item.scope.game, 'shared');
    assert.equal(item.compatibility, 'unknown');
    assert.equal(item.path, 'skills/custom.md');
    assert.ok(!JSON.stringify(result).includes(root));
    const skill = await download(client, item.id);
    assert.match(skill.content, /Reviewed guidance/);
    assert.equal(skill.metadata.path, 'skills/custom.md');
    const resource = await client.readResource({ uri: item.uri });
    assert.match(resource.contents[0].text, /Reviewed guidance/);
    assert.equal(resource.contents[0].mimeType, 'text/markdown');
    const index = await client.readResource({ uri: 'organizer://knowledge' });
    assert.ok(JSON.parse(index.contents[0].text).total > 0);
    assert.ok((await client.listResourceTemplates()).resourceTemplates.some(item => item.uriTemplate === 'organizer://knowledge/{id}'));
    const basics = await call(client, 'list_knowledge', { query: 'basics/map.txt' });
    assert.equal(basics.entries[0].mimeType, 'text/plain');
    assert.ok((await download(client, basics.entries[0].id)).content.length > 0);
    const schema = await call(client, 'list_knowledge', { query: 'recording-v3.schema.json', kind: 'helper' });
    assert.equal(JSON.parse((await client.readResource({ uri: schema.entries[0].uri })).contents[0].text).$schema, 'http://json-schema.org/draft-07/schema#');
    const privateResults = await call(client, 'list_knowledge', { query: 'private-draft-secret' });
    assert.ok(privateResults.entries.every(entry => !entry.path.includes('drafts')));
    assert.equal((await call(client, 'list_knowledge', { query: 'custom.js', kind: 'helper' })).entries[0].path, 'helpers/custom.js');
    assert.equal((await call(client, 'list_knowledge', { query: 'Map-to-map navigation workflow', kind: 'record' })).entries.filter(entry => entry.source === 'admin').length, 1);
    const first = await call(client, 'list_knowledge', { limit: 1 });
    const second = await call(client, 'list_knowledge', { limit: 1, offset: first.nextOffset });
    assert.notEqual(first.entries[0].id, second.entries[0].id);
    fs.unlinkSync(path.join(root, 'skills', 'custom.md'));
    const missing = await client.callTool({ name: 'get_knowledge', arguments: { id: item.id } });
    assert.equal(missing.isError, true);
    assert.equal(missing.structuredContent.error.code, 'KNOWLEDGE_NOT_FOUND');
    await assert.rejects(client.readResource({ uri: item.uri }));
});

test('packaged knowledge is discoverable from the application-provided root', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-package-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const packaged = path.join(root, 'app', 'agent-knowledge');
    copyBundledKnowledge(path.join(__dirname, '..'), packaged);
    assert.equal(earlyStateSourcePath({ appDir: path.join(root, 'app'), resourcesPath: path.join(root, 'resources') }), path.join(packaged, 'skills/organizer-dofus/scripts/early-state-observer.js'));
    const client = await connect(t, { bundledKnowledgeRoot: packaged });
    const catalog = await call(client, 'list_knowledge', { limit: 100 });
    assert.equal(catalog.skipped, 0);
    for (const relative of ['skills/organizer-dofus/basics/map.txt', 'skills/organizer-dofus/scripts/recorder.js', 'skills/organizer-dofus/scripts/early-state-observer.js', 'skills/organizer-dofus/schemas/recording-v3.schema.json', 'skills/organizer-dofus/game-skills/map-api.md', 'game-skills/navigation-vm.js', 'recordings/records/shared-map-navigation.json']) {
        const item = catalog.entries.find(entry => entry.path === relative);
        assert.ok(item, relative);
        const text = (await client.readResource({ uri: item.uri })).contents[0].text;
        assert.ok(text.length > 0);
        if (relative.endsWith('early-state-observer.js')) assert.match(text, /OBSERVER_BUILD = 6/);
    }
    assert.ok(fs.existsSync(path.join(packaged, 'map-extractors/unity/extract_maps.py')));
    assert.ok(fs.existsSync(path.join(packaged, 'map-extractors/unity/requirements.txt')));
    assert.ok(fs.existsSync(path.join(packaged, 'map-extractors/retro/extractor_cli.js')));
    assert.equal(fs.existsSync(path.join(packaged, 'skills/organizer-dofus/.DS_Store')), false);
    assert.equal(fs.existsSync(path.join(packaged, 'recordings/drafts')), false);
});

test('new scripts and skills are discovered and packaged without catalog or server edits', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'organizer-dynamic-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const source = path.join(root, 'source');
    const packaged = path.join(root, 'package', 'agent-knowledge');
    for (const dir of ['game-skills/navigation', 'skills/organizer-dofus/scripts', 'skills/organizer-dofus/game-skills/tools', 'recordings/records']) {
        fs.mkdirSync(path.join(source, dir), { recursive: true });
    }
    fs.writeFileSync(path.join(source, 'game-skills/navigation/future-cell-planner.js'), 'Agent.onRequest(() => ({status:"ready"}));\n');
    fs.writeFileSync(path.join(source, 'skills/organizer-dofus/game-skills/tools/future-game-script.js'), 'Net.any(() => {});\n');
    fs.writeFileSync(path.join(source, 'skills/organizer-dofus/game-skills/future-travel.md'), '# Future travel\nUse observed exits.\n');
    fs.writeFileSync(path.join(source, 'skills/organizer-dofus/scripts/private.tmp'), 'not distributable');
    copyBundledKnowledge(source, packaged);

    const client = await connect(t, { bundledKnowledgeRoot: packaged });
    const script = await call(client, 'list_knowledge', { query: 'future-cell-planner.js', kind: 'helper' });
    assert.equal(script.total, 1);
    assert.match((await download(client, script.entries[0].id)).content, /Agent\.onRequest/);
    const nestedScript = await call(client, 'list_knowledge', { query: 'future-game-script.js', kind: 'helper' });
    assert.equal(nestedScript.total, 1);
    assert.match((await download(client, nestedScript.entries[0].id)).content, /Net\.any/);
    const skill = await call(client, 'list_knowledge', { query: 'future-travel.md', kind: 'skill' });
    assert.equal(skill.total, 1);
    assert.match((await download(client, skill.entries[0].id)).content, /observed exits/);
    assert.equal(fs.existsSync(path.join(packaged, 'skills/organizer-dofus/scripts/private.tmp')), false);
});

test('knowledge search ranks natural-language terms and resolves compact helper names exactly', async t => {
    const client = await connect(t);
    const natural = await call(client, 'list_knowledge', { query: 'Dofus Unity navigate to adjacent map left cell planner movement skill', limit: 10 });
    assert.ok(natural.total > 0);
    assert.ok(natural.entries.length <= 10);
    const compact = await call(client, 'list_knowledge', { query: 'cellplanner', kind: 'helper' });
    assert.ok(compact.entries.some(entry => entry.path === 'game-skills/cell-path-planner.js'));
    const vm = await call(client, 'list_knowledge', { query: 'navigation-vm.js', kind: 'helper', game: 'unity' });
    assert.ok(vm.entries.some(entry => entry.path === 'game-skills/navigation-vm.js'));
});
