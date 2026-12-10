'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The caller supplies a fresh package directory; do not copy private drafts or
// operating-system metadata from the developer's checkout.
function copyBundledKnowledge(agentRoot, knowledgeRoot) {
    const allowedRoots = [
        { relative: 'skills/organizer-dofus', extensions: new Set(['.md', '.txt', '.js', '.json']), accept: (file, extension) => {
            if (extension === '.md' || extension === '.txt') return true;
            if (extension === '.js') return true;
            return file.split(path.sep).includes('schemas') || file.split(path.sep).includes('examples');
        } },
        { relative: 'game-skills', extensions: new Set(['.md', '.txt', '.js']), accept: () => true },
        { relative: 'recordings/records', extensions: new Set(['.json']), accept: () => true }
    ];
    for (const { relative, extensions, accept } of allowedRoots) {
        const sourceRoot = path.join(agentRoot, relative);
        if (!fs.existsSync(sourceRoot)) continue;
        fs.cpSync(sourceRoot, path.join(knowledgeRoot, relative), { recursive: true, filter: source => {
            const stat = fs.lstatSync(source);
            if (stat.isSymbolicLink() || path.basename(source).startsWith('.')) return false;
            if (stat.isDirectory()) return true;
            const extension = path.extname(source).toLowerCase();
            if (!extensions.has(extension)) return false;
            const withinRoot = path.relative(sourceRoot, source);
            return accept(withinRoot, extension);
        } });
    }

    const extractors = [
        ['diagnostics/il2cpp-map/extract_maps.py', 'map-extractors/unity/extract_maps.py'],
        ['diagnostics/il2cpp-map/requirements.txt', 'map-extractors/unity/requirements.txt'],
        ['diagnostics/retro/extractor_cli.js', 'map-extractors/retro/extractor_cli.js'],
        ['diagnostics/retro/mapdef-index.json', 'map-extractors/retro/mapdef-index.json']
    ];
    for (const [sourceRelative, targetRelative] of extractors) {
        const source = path.join(agentRoot, sourceRelative);
        if (!fs.existsSync(source) || !fs.lstatSync(source).isFile()) continue;
        const target = path.join(knowledgeRoot, targetRelative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(source, target);
    }
}

function copyMcpServerRuntime(agentRoot, resourcesRoot) {
    const serverRoot = path.join(resourcesRoot, 'agents');
    const runtimeRoots = new Set(['core', 'game-skills', 'node_modules', 'recordings']);
    const runtimeFiles = new Set(['server.js', 'knowledge-catalog.js', 'package.json']);
    const nodeModules = path.join(agentRoot, 'node_modules');
    if (!fs.existsSync(nodeModules)) throw new Error(`MCP runtime dependencies are missing from ${nodeModules}`);

    fs.cpSync(agentRoot, serverRoot, {
        recursive: true,
        filter(source) {
            const relative = path.relative(agentRoot, source);
            if (!relative) return true;
            const parts = relative.split(path.sep);
            if (parts.some(part => part.startsWith('.') || part === 'test' || part === 'diagnostics' || part.startsWith('maps_out'))) return false;

            const stat = fs.lstatSync(source);
            if (stat.isSymbolicLink()) return false;
            const root = parts[0];
            if (runtimeFiles.has(relative)) return true;
            if (!runtimeRoots.has(root)) return false;
            if (root === 'recordings') {
                if (parts.includes('records')) return false;
                return stat.isDirectory() || path.extname(source) === '.js';
            }
            if (root === 'node_modules' && parts.includes('.bin')) return false;
            return true;
        }
    });

    const schemasSource = path.join(agentRoot, 'skills', 'organizer-dofus', 'schemas');
    const schemasTarget = path.join(serverRoot, 'skills', 'organizer-dofus', 'schemas');
    fs.cpSync(schemasSource, schemasTarget, {
        recursive: true,
        filter: source => !path.basename(source).startsWith('.')
    });

    const sharedMappingSource = path.join(agentRoot, '..', 'core', 'net', 'mapping', 'dofus', 'versioned.js');
    const sharedMappingTarget = path.join(resourcesRoot, 'core', 'net', 'mapping', 'dofus', 'versioned.js');
    fs.mkdirSync(path.dirname(sharedMappingTarget), { recursive: true });
    fs.copyFileSync(sharedMappingSource, sharedMappingTarget);
}

module.exports = { copyBundledKnowledge, copyMcpServerRuntime };
