#!/usr/bin/env node
'use strict';

// Offline candidate routes for the standard 560-cell Dofus map grid.
// Live map ID, self cell, and blocking cells must be supplied from current state.
const fs = require('node:fs');
const path = require('node:path');

const WIDTH = 14;
const HEIGHT = 40;
const COUNT = WIDTH * HEIGHT;

function integer(value, label, min, max) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
        throw new Error(`${label} must be an integer between ${min} and ${max}`);
    }
    return value;
}

// Request directions correspond to bits 12-14 of captured path waypoints.
// This staggered-grid model is inferred from recorded paths, not engine code.
function neighbors(cellId) {
    integer(cellId, 'cell', 0, COUNT - 1);
    const row = Math.floor(cellId / WIDTH);
    const column = cellId % WIDTH;
    const odd = row % 2 === 1;
    const steps = [
        [0, 0, 1], [1, 1, odd ? 1 : 0], [2, 2, 0],
        [3, 1, odd ? 0 : -1], [4, 0, -1],
        [5, -1, odd ? 0 : -1], [6, -2, 0], [7, -1, odd ? 1 : 0],
    ];
    return steps.flatMap(([direction, dr, dc]) => {
        const nextRow = row + dr, nextColumn = column + dc;
        if (nextRow < 0 || nextRow >= HEIGHT || nextColumn < 0 || nextColumn >= WIDTH) return [];
        return [{ cell: nextRow * WIDTH + nextColumn, direction }];
    });
}

function loadMap(directory, mapId) {
    integer(mapId, 'map ID', 0, Number.MAX_SAFE_INTEGER);
    const file = path.join(directory, `${mapId}.json`);
    let data;
    try { data = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { throw new Error(`Cannot load map ${mapId} from ${file}: ${error.message}`); }
    return parseMap(data, mapId, file);
}

function parseMap(data, mapId, file = null) {
    integer(mapId, 'map ID', 0, Number.MAX_SAFE_INTEGER);
    if (!data || typeof data !== 'object') throw new Error('Invalid map data');
    if (data.id !== undefined && data.id !== mapId) throw new Error('Map JSON ID does not match requested map ID');
    if (data.m_Name && data.m_Name !== `map_${mapId}`) throw new Error('Map asset name does not match requested map ID');
    const map = data.mapData && typeof data.mapData === 'object' ? data.mapData : data;
    if (!Array.isArray(map.cellsData) || map.cellsData.length !== COUNT) {
        throw new Error(`Map must contain ${COUNT} cells; unsupported or incomplete map data`);
    }
    const cells = new Map();
    for (const cell of map.cellsData) {
        if (!cell || typeof cell !== 'object') throw new Error('Invalid cell data');
        const id = integer(cell.cellNumber, 'cellNumber', 0, COUNT - 1);
        if (cells.has(id)) throw new Error(`Duplicate cell ${id}`);
        if (cell.mov !== 0 && cell.mov !== 1 && cell.mov !== false && cell.mov !== true) {
            throw new Error(`Unknown movement flag on cell ${id}`);
        }
        cells.set(id, cell);
    }
    if (cells.size !== COUNT) throw new Error('Map has missing cells');
    return { file, cells };
}

function encodePath(cells, directions) {
    if (cells.length === 1) return [];
    const packed = [];
    for (let index = 0; index < directions.length; index++) {
        if (index === 0 || directions[index] !== directions[index - 1]) {
            packed.push((directions[index] << 12) | cells[index]);
        }
    }
    packed.push((directions[directions.length - 1] << 12) | cells[cells.length - 1]);
    return packed;
}

function planPath({ mapId, start, target, mapDir, mapData, blocked = null, adjacent = false,
                    top = false, randomReachable = false, mode = 'roleplay', avoidTransitions = false,
                    allowTargetTransition = false, maxSteps = COUNT, random = Math.random }) {
    integer(start, 'start', 0, COUNT - 1);
    if (!top && !randomReachable) integer(target, 'target', 0, COUNT - 1);
    if ((top || randomReachable) && adjacent) throw new Error('top/random and adjacent cannot be combined');
    if (top && randomReachable) throw new Error('top and random cannot be combined');
    integer(maxSteps, 'max steps', 0, COUNT);
    if (!['roleplay', 'fight'].includes(mode)) throw new Error('mode must be roleplay or fight');
    if (blocked !== null && !Array.isArray(blocked)) throw new Error('blocked must be an array');
    const { file, cells } = mapData === undefined ? loadMap(mapDir, mapId) : parseMap(mapData, mapId);
    const occupied = new Set((blocked || []).map(cell => integer(cell, 'blocked cell', 0, COUNT - 1)));
    occupied.delete(start);
    const blockedField = mode === 'fight' ? 'nonWalkableDuringFight' : 'nonWalkableDuringRP';
    function allowed(id) {
        const cell = cells.get(id);
        if (occupied.has(id) || !cell.mov || cell[blockedField]) return false;
        if (avoidTransitions && cell.mapChangeData &&
            !(allowTargetTransition && !top && !adjacent && id === target)) return false;
        return true;
    }
    const goals = top || randomReachable ? null : new Set(adjacent ? neighbors(target).map(item => item.cell) : [target]);
    // The character's present cell is a valid zero-step approach, even if it is
    // flagged non-walkable or a transition; the target itself is never entered
    // when an adjacent approach was requested.
    const queue = [start];
    const previous = new Map([[start, null]]);
    const depth = new Map([[start, 0]]);
    let reached = null;
    for (let index = 0; index < queue.length; index++) {
        const here = queue[index];
        if (goals && goals.has(here) && (here === start || allowed(here))) { reached = here; break; }
        if (depth.get(here) >= maxSteps) continue;
        for (const next of neighbors(here)) {
            if (previous.has(next.cell) || !allowed(next.cell)) continue;
            previous.set(next.cell, { cell: here, direction: next.direction });
            depth.set(next.cell, depth.get(here) + 1);
            queue.push(next.cell);
        }
    }
    if (top) {
        const candidates = queue.filter(cell => cell === start || allowed(cell));
        const topRow = Math.min(...candidates.map(cell => Math.floor(cell / WIDTH)));
        const topCells = candidates.filter(cell => Math.floor(cell / WIDTH) === topRow);
        reached = topCells[Math.floor(random() * topCells.length)];
    }
    if (randomReachable) {
        const candidates = queue.filter(cell => cell !== start && allowed(cell));
        const choices = candidates.length ? candidates : [start];
        reached = choices[Math.floor(random() * choices.length)];
    }
    const warnings = [
        'Candidate route: validate movement-zone, dynamic obstacle, interaction-range and server rules before execution.',
    ];
    if (blocked === null) warnings.push('No live occupied or dynamic blocked cells were supplied.');
    if (adjacent) warnings.push('Geometric adjacency does not guarantee the target can be interacted with.');
    if (reached === null) return { status: 'no_known_path', mapId, start, target: randomReachable ? 'random' : target, adjacent, top, random: randomReachable, mode, mapFile: file, warnings };
    const route = [reached], directions = [];
    for (let at = reached; at !== start;) {
        const step = previous.get(at);
        directions.push(step.direction);
        at = step.cell;
        route.push(at);
    }
    route.reverse();
    directions.reverse();
    return { status: 'candidate', mapId, start, target: top ? 'top' : randomReachable ? 'random' : target, destination: reached, adjacent, top, random: randomReachable, mode,
             mapFile: file, steps: directions.length, cells: route, directions,
             candidatePackedPath: encodePath(route, directions), warnings };
}

function cli(argv) {
    const options = { mapDir: path.resolve(__dirname, '..', 'maps_out'), blocked: null };
    const valueOptions = new Set(['--map-id', '--start', '--target', '--map-dir', '--blocked', '--mode', '--max-steps']);
    for (let i = 0; i < argv.length; i++) {
        const key = argv[i];
        if (key === '--adjacent') { options.adjacent = true; continue; }
        if (key === '--top') { options.top = true; continue; }
        if (key === '--random') { options.randomReachable = true; continue; }
        if (key === '--avoid-transitions') { options.avoidTransitions = true; continue; }
        if (key === '--allow-target-transition') { options.allowTargetTransition = true; continue; }
        if (!valueOptions.has(key) || i + 1 >= argv.length) throw new Error(`Invalid or missing option: ${key}`);
        const value = argv[++i];
        if (key === '--map-id') options.mapId = Number(value);
        else if (key === '--start') options.start = Number(value);
        else if (key === '--target') options.target = Number(value);
        else if (key === '--map-dir') options.mapDir = path.resolve(value);
        else if (key === '--mode') options.mode = value;
        else if (key === '--max-steps') options.maxSteps = Number(value);
        else if (key === '--blocked') options.blocked = value === '' ? [] : value.split(',').map(Number);
    }
    if (options.mapId === undefined || options.start === undefined || (!options.top && !options.randomReachable && options.target === undefined)) {
        throw new Error('Required: --map-id ID --start CELL and either --target CELL, --top or --random');
    }
    return planPath(options);
}

if (require.main === module) {
    try { console.log(JSON.stringify(cli(process.argv.slice(2)), null, 2)); }
    catch (error) { console.error(JSON.stringify({ status: 'error', message: error.message })); process.exitCode = 1; }
}

module.exports = { neighbors, loadMap, parseMap, encodePath, planPath, cli };
