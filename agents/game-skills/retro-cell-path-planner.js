'use strict';

const HASH = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'; // Retro map cell alphabet.
const DIRECTIONS = [
    { code: 'a', roleplayOnly: true },
    { code: 'b', roleplayOnly: false },
    { code: 'c', roleplayOnly: true },
    { code: 'd', roleplayOnly: false },
    { code: 'e', roleplayOnly: true },
    { code: 'f', roleplayOnly: false },
    { code: 'g', roleplayOnly: true },
    { code: 'h', roleplayOnly: false },
];

function cellCountForDimensions(width, height) {
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
        throw new Error('Retro map width and height must be positive integers');
    }
    return width * height + (width - 1) * (height - 1);
}

function cellIdToCode(cellId) {
    if (!Number.isInteger(cellId) || cellId < 0 || cellId > 4095) throw new Error(`Invalid Retro cell ID ${cellId}`);
    return HASH[cellId >> 6] + HASH[cellId & 0x3f];
}

function cellCodeToId(code) {
    if (typeof code !== 'string' || code.length !== 2) return null;
    const high = HASH.indexOf(code[0]), low = HASH.indexOf(code[1]);
    return high < 0 || low < 0 ? null : high * 64 + low;
}

function orthY(width, cellId) {
    const span = width * 2 - 1;
    const lineNumber = Math.floor(cellId / span);
    const lineOffset = (cellId % span) % width;
    return lineOffset - lineNumber;
}

function orthXFromY(width, cellId, y) {
    return Math.floor((cellId + y * (width - 1)) / width);
}

function cellEdgeDistances(width, height, cellId) {
    const count = cellCountForDimensions(width, height);
    if (!Number.isInteger(cellId) || cellId < 0 || cellId >= count) {
        throw new Error(`Cell ${cellId} is outside a ${width}x${height} Retro map`);
    }
    const y = orthY(width, cellId);
    const x = orthXFromY(width, cellId, y);
    const diff = x - y, sum = x + y;
    return {
        top: Math.abs(diff),
        right: Math.abs(sum - (width - 1) * 2),
        bottom: Math.abs(diff - (height - 1) * 2),
        left: Math.abs(sum)
    };
}

function cellEdgeDirection(width, height, cellId, { maxDistance = 1 } = {}) {
    if (!Number.isInteger(maxDistance) || maxDistance < 0) throw new Error('maxDistance must be a non-negative integer');
    const distances = cellEdgeDistances(width, height, cellId);
    const edgeDistance = Math.min(...Object.values(distances));
    const nearestDirections = Object.keys(distances).filter(direction => distances[direction] === edgeDistance);
    return {
        direction: edgeDistance <= maxDistance && nearestDirections.length === 1 ? nearestDirections[0] : null,
        edgeDistance,
        nearestDirections,
        edgeDistances: distances
    };
}

function isEdgeCell(width, height, cellId) {
    return Object.values(cellEdgeDistances(width, height, cellId)).some(distance => distance === 0);
}

function directionOffset(width, direction) {
    switch (direction) {
        case 'a': return 1;
        case 'b': return width;
        case 'c': return width * 2 - 1;
        case 'd': return width - 1;
        case 'e': return -1;
        case 'f': return -width;
        case 'g': return -(width * 2 - 1);
        case 'h': return -width + 1;
        default: return null;
    }
}

function isCellWalkable(cell, mode = 'roleplay', { avoidInteractive = true } = {}) {
    if (!cell || (cell.active !== true && cell.active !== 1) || cell.movement === 0) return false;
    if (mode === 'fight' && cell.movement === 1) return false;
    if (avoidInteractive && (cell.object2Interactive === true || cell.object2_interactive === 1)) return false;
    return true;
}

function neighbors(map, cellId, mode = 'roleplay', options = {}) {
    if (!map || !Number.isInteger(map.width) || !Number.isInteger(map.height) || !Array.isArray(map.cells)) {
        throw new Error('A normalized Retro map is required');
    }
    if (!Number.isInteger(cellId) || cellId < 0 || cellId >= map.cells.length) {
        throw new Error(`Cell ${cellId} is outside map ${map.mapId}`);
    }
    if (!['roleplay', 'fight'].includes(mode)) throw new Error('mode must be roleplay or fight');

    const result = [];
    for (const direction of DIRECTIONS) {
        if (mode === 'fight' && direction.roleplayOnly) continue;
        const nextCellId = cellId + directionOffset(map.width, direction.code);
        if (nextCellId < 0 || nextCellId >= map.cells.length || isEdgeCell(map.width, map.height, nextCellId)) continue;
        if (!isCellWalkable(map.cells[nextCellId], mode, options)) continue;
        result.push({ cell: nextCellId, direction: direction.code });
    }
    return result;
}

function compressPath(cells, directions) {
    if (cells.length !== directions.length + 1) throw new Error('Path cells and directions do not align');
    const segments = [];
    let runDirection = null, runEndCell = null, runLength = 0;
    const flush = () => {
        if (runDirection === null) return;
        segments.push({ direction: runDirection, cell: runEndCell, steps: runLength });
    };

    for (let index = 0; index < directions.length; index++) {
        const direction = directions[index];
        if (runDirection !== null && direction !== runDirection) {
            flush();
            runLength = 0;
        }
        runDirection = direction;
        runEndCell = cells[index + 1];
        runLength++;
        // The server validates one straight run at a time, with a 64-step cap.
        if (runLength === 64) {
            flush();
            runDirection = null;
            runLength = 0;
        }
    }
    flush();
    return segments;
}

function encodeMovementPath(cells, directions) {
    return compressPath(cells, directions)
        .map(segment => segment.direction + cellIdToCode(segment.cell))
        .join('');
}

function planRetroPath({ map, start, target, randomReachable = false, blocked = [], mode = 'roleplay',
                         avoidInteractive = true, maxSteps = null, random = Math.random } = {}) {
    if (!map || !Array.isArray(map.cells)) throw new Error('A normalized Retro map is required');
    const mapId = map.mapId;
    const count = map.cells.length;
    if (!Number.isInteger(start) || start < 0 || start >= count) throw new Error(`Invalid start cell ${start}`);
    if (!randomReachable && (!Number.isInteger(target) || target < 0 || target >= count)) {
        throw new Error(`Invalid target cell ${target}`);
    }
    if (!Array.isArray(blocked)) throw new Error('blocked must be an array of cell IDs');
    if (!['roleplay', 'fight'].includes(mode)) throw new Error('mode must be roleplay or fight');
    const maxDepth = maxSteps === null ? count : maxSteps;
    if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > count) throw new Error('Invalid maxSteps');

    const blockedCells = new Set(blocked.filter(cell => Number.isInteger(cell) && cell >= 0 && cell < count));
    const transitionCells = new Set((map.moveEndCells || []).filter(Number.isInteger));
    blockedCells.delete(start);
    const allowed = cellId => !blockedCells.has(cellId) && !transitionCells.has(cellId) &&
        isCellWalkable(map.cells[cellId], mode, { avoidInteractive });
    const queue = [start], previous = new Map([[start, null]]), depth = new Map([[start, 0]]);
    let reached = null;

    for (let index = 0; index < queue.length; index++) {
        const here = queue[index];
        if (!randomReachable && here === target && (here === start || allowed(here))) {
            reached = here;
            break;
        }
        if (depth.get(here) >= maxDepth) continue;
        for (const next of neighbors(map, here, mode, { avoidInteractive })) {
            if (previous.has(next.cell) || blockedCells.has(next.cell) || transitionCells.has(next.cell)) continue;
            previous.set(next.cell, { from: here, direction: next.direction });
            depth.set(next.cell, depth.get(here) + 1);
            queue.push(next.cell);
        }
    }

    if (randomReachable) {
        const candidates = queue.filter(cell => cell !== start && allowed(cell));
        if (candidates.length) reached = candidates[Math.min(candidates.length - 1, Math.floor(random() * candidates.length))];
    }

    const warnings = [];
    if (!map.transitionsKnown) warnings.push('This map JSON has no server-side move-end transition cells; a candidate could trigger a map change.');
    if (blocked.length === 0) warnings.push('No additional caller-supplied blocked cells were provided.');
    if (reached === null) {
        return { status: 'no_known_path', mapId, start, target: randomReachable ? 'random' : target, mode, warnings };
    }

    const cells = [reached], directions = [];
    for (let at = reached; at !== start;) {
        const step = previous.get(at);
        if (!step) throw new Error('Broken Retro path predecessor chain');
        directions.push(step.direction);
        at = step.from;
        cells.push(at);
    }
    cells.reverse();
    directions.reverse();
    const segments = compressPath(cells, directions);
    const path = encodeMovementPath(cells, directions);
    return {
        status: 'candidate', mapId, start, target: randomReachable ? 'random' : target,
        destination: reached, cells, directions, segments, path, request: `GA001${path}`,
        steps: directions.length, warnings
    };
}

module.exports = { HASH, DIRECTIONS, cellCountForDimensions, cellIdToCode, cellCodeToId,
    cellEdgeDistances, cellEdgeDirection, isEdgeCell, isCellWalkable, neighbors,
    compressPath, encodeMovementPath, planRetroPath };
