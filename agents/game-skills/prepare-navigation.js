#!/usr/bin/env node
'use strict';

// Unity map-asset adapter. Output is supplied as parameters to navigation-vm.js;
// the remote game VM does not read the agent host's maps_out directory.
const fs = require('node:fs');
const path = require('node:path');

const GRID_SIZE = 560;
const DIRECTIONS = {
    right: { neighbor: 'rightNeighbourId', opposite: 'leftNeighbourId', mask: 1, edge: id => id % 14 === 13 },
    left: { neighbor: 'leftNeighbourId', opposite: 'rightNeighbourId', mask: 16, edge: id => id % 14 === 0 },
    up: { neighbor: 'topNeighbourId', opposite: 'bottomNeighbourId', mask: 64, edge: id => id < 28 },
    down: { neighbor: 'bottomNeighbourId', opposite: 'topNeighbourId', mask: 4, edge: id => id >= 532 },
};

function encodeBits(bits) {
    if (!Array.isArray(bits) || bits.length !== GRID_SIZE) throw new Error('Expected 560 bits');
    const bytes = Buffer.alloc(70);
    bits.forEach((value, index) => { if (value) bytes[index >> 3] |= 1 << (index & 7); });
    return bytes.toString('base64');
}

function createMapLoader(mapDir) {
    const cache = new Map();
    return id => {
        if (!Number.isSafeInteger(id) || id < 0) throw new Error('Invalid map ID');
        if (cache.has(id)) return cache.get(id);
        const file = path.join(mapDir, `${id}.json`);
        let asset;
        try { asset = JSON.parse(fs.readFileSync(file, 'utf8')); }
        catch (error) {
            if (error.code === 'ENOENT') { cache.set(id, null); return null; }
            throw new Error(`Cannot load map ${id}: ${error.message}`);
        }
        if ((asset.id !== undefined && asset.id !== id) || (asset.m_Name && asset.m_Name !== `map_${id}`)) {
            throw new Error(`Asset identity mismatch for map ${id}`);
        }
        const data = asset.mapData && typeof asset.mapData === 'object' ? asset.mapData : asset;
        if (!Array.isArray(data.cellsData) || data.cellsData.length !== GRID_SIZE) throw new Error(`Incomplete cells for map ${id}`);
        const cells = Array(GRID_SIZE).fill(null);
        for (const cell of data.cellsData) {
            const n = cell?.cellNumber;
            if (!Number.isInteger(n) || n < 0 || n >= GRID_SIZE || cells[n] ||
                ![0, 1, false, true].includes(cell.mov) || !Number.isInteger(cell.mapChangeData)) {
                throw new Error(`Invalid cell data on map ${id}`);
            }
            cells[n] = cell;
        }
        if (cells.includes(null)) throw new Error(`Missing cells on map ${id}`);
        // Retain only navigation data: full map JSON also contains large meshes
        // and references and would make destination searches consume gigabytes.
        const result = { id,
            data: Object.fromEntries(Object.values(DIRECTIONS).map(rule => [rule.neighbor, data[rule.neighbor]])),
            cells: cells.map(cell => ({ cellNumber: cell.cellNumber, mov: cell.mov,
                mapChangeData: cell.mapChangeData, nonWalkableDuringRP: cell.nonWalkableDuringRP })) };
        cache.set(id, result);
        return result;
    };
}

function exitsFor(map, direction) {
    const rule = DIRECTIONS[direction];
    if (!rule) throw new Error(`Unknown direction: ${direction}`);
    // Masks are inferred from current Unity asset flags. Left/right and one up
    // transition have succeeded; general up/down use still needs verification.
    const found = map.cells.filter(cell => rule.edge(cell.cellNumber) &&
        (cell.mapChangeData & rule.mask) !== 0 && cell.mov && !cell.nonWalkableDuringRP);
    // Prefer flag values actually observed for horizontal transitions.
    const preferred = direction === 'right' ? 1 : direction === 'left' ? 56 : null;
    const exact = preferred === null ? [] : found.filter(cell => cell.mapChangeData === preferred);
    return { cells: (exact.length ? exact : found).map(cell => cell.cellNumber),
             confidence: exact.length ? 'observed_pattern' : 'inferred_flag' };
}

function nextFor(map, direction, loadMap) {
    const rule = DIRECTIONS[direction];
    if (!rule) throw new Error(`Unknown direction: ${direction}`);
    const id = map.data[rule.neighbor];
    if (!Number.isSafeInteger(id)) return { status: 'unknown_neighbor' };
    if (id < 0) return { status: 'no_neighbor' };
    if (id === 0 && map.id !== 0) {
        const zero = loadMap(0);
        if (!zero || zero.data[rule.opposite] !== map.id) return { status: 'ambiguous_zero_neighbor' };
    }
    const exits = exitsFor(map, direction);
    if (!exits.cells.length) return { status: 'no_exit', nextMapId: id };
    return { status: 'ok', nextMapId: id, ...exits };
}

function packStep(map, direction, result) {
    return { from: map.id, to: result.nextMapId, direction,
             movementBits: encodeBits(map.cells.map(cell => cell.mov && !cell.nonWalkableDuringRP)),
             transitionBits: encodeBits(map.cells.map(cell => cell.mapChangeData !== 0)),
             exitCells: result.cells, exitConfidence: result.confidence };
}

function routeToMap(loadMap, start, target) {
    if (!Number.isSafeInteger(target) || target < 0) throw new Error('Invalid target map ID');
    const queue = [start], previous = new Map([[start, null]]), missing = new Set();
    for (let index = 0; index < queue.length; index++) {
        const id = queue[index];
        if (id === target) {
            const directions = [];
            for (let cursor = id; cursor !== start;) {
                const step = previous.get(cursor);
                directions.push(step.direction);
                cursor = step.from;
            }
            return { status: 'found', directions: directions.reverse(), missingMaps: [...missing] };
        }
        const map = loadMap(id);
        if (!map) { missing.add(id); continue; }
        for (const direction of Object.keys(DIRECTIONS)) {
            const next = nextFor(map, direction, loadMap);
            if (next.status !== 'ok' || previous.has(next.nextMapId)) continue;
            previous.set(next.nextMapId, { from: id, direction });
            queue.push(next.nextMapId);
        }
    }
    return { status: 'no_known_route', directions: null, missingMaps: [...missing] };
}

function prepareTrajectory({ startMapId, directions, mapIds, until, targetMapId, loadMap }) {
    if (!Number.isSafeInteger(startMapId) || startMapId < 0 || typeof loadMap !== 'function') throw new Error('A valid start map and map loader are required');
    if ([directions !== undefined, mapIds !== undefined, until !== undefined, targetMapId !== undefined].filter(Boolean).length !== 1) {
        throw new Error('Provide exactly one of directions, mapIds, until, or targetMapId');
    }
    let route = directions, routeSearch = null;
    if (targetMapId !== undefined) {
        routeSearch = routeToMap(loadMap, startMapId, targetMapId);
        if (routeSearch.status !== 'found') return { status: 'no_known_route', startMapId, steps: [], routeSearch };
        route = routeSearch.directions;
    }
    if (until !== undefined && !DIRECTIONS[until]) throw new Error(`Unknown direction: ${until}`);
    if (mapIds !== undefined && (!Array.isArray(mapIds) || !mapIds.every(id => Number.isSafeInteger(id) && id >= 0))) {
        throw new Error('mapIds must be an array of non-negative map IDs');
    }
    if (route !== undefined && (!Array.isArray(route) || !route.every(step => typeof step === 'string' && DIRECTIONS[step]))) {
        throw new Error('Directions must be an array of left, right, up or down');
    }
    const steps = [], seen = new Map();
    let current = startMapId, index = 0, terminal = null;
    while (until !== undefined || index < (mapIds === undefined ? route.length : mapIds.length)) {
        if (until !== undefined && seen.has(current)) { terminal = { status: 'cycle', mapId: current, repeatIndex: seen.get(current) }; break; }
        seen.set(current, index);
        const map = loadMap(current);
        if (!map) { terminal = { status: 'missing_asset', mapId: current }; break; }
        let direction = until === undefined ? (mapIds === undefined ? route[index] : null) : until;
        if (mapIds !== undefined) {
            const choices = Object.keys(DIRECTIONS).filter(key => map.data[DIRECTIONS[key].neighbor] === mapIds[index]);
            if (choices.length !== 1) { terminal = { status: choices.length ? 'ambiguous_neighbor' : 'not_adjacent', mapId: current, requestedMapId: mapIds[index] }; break; }
            direction = choices[0];
        }
        const next = nextFor(map, direction, loadMap);
        if (next.status !== 'ok') { terminal = { ...next, mapId: current, direction }; break; }
        steps.push(packStep(map, direction, next));
        current = next.nextMapId;
        index++;
    }
    if (!terminal) terminal = { status: 'complete', mapId: current };
    return { status: 'prepared', startMapId, steps, terminal, routeSearch,
             warnings: ['Exit masks and geometry are specific to the current Unity asset format; verify directions against live observations.'] };
}

function cli(argv) {
    const options = { mapDir: path.resolve(__dirname, '..', 'maps_out') };
    for (let i = 0; i < argv.length; i++) {
        const key = argv[i];
        if (!['--start', '--directions', '--maps', '--until', '--target', '--map-dir'].includes(key) || i + 1 >= argv.length) {
            throw new Error(`Invalid or missing option: ${key}`);
        }
        const value = argv[++i];
        if (key === '--start') options.startMapId = Number(value);
        else if (key === '--directions') options.directions = value ? value.split(',').map(x => x.trim().toLowerCase()) : [];
        else if (key === '--maps') options.mapIds = value ? value.split(',').map(x => Number(x.trim())) : [];
        else if (key === '--until') options.until = value.toLowerCase();
        else if (key === '--target') options.targetMapId = Number(value);
        else options.mapDir = path.resolve(value);
    }
    return prepareTrajectory({ ...options, loadMap: createMapLoader(options.mapDir) });
}

if (require.main === module) {
    try { console.log(JSON.stringify(cli(process.argv.slice(2)))); }
    catch (error) { console.error(JSON.stringify({ status: 'error', message: error.message })); process.exitCode = 1; }
}
module.exports = { DIRECTIONS, encodeBits, createMapLoader, exitsFor, nextFor, routeToMap, prepareTrajectory, cli };
