'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { cellEdgeDirection, planRetroPath } = require('../game-skills/retro-cell-path-planner');

const FORMAT = 'dofus-retro-map-info'; // Produced by diagnostics/retro/extractor_cli.js.
const MAX_CACHED_MAPS = 128;

function validId(mapId) {
    if (!Number.isSafeInteger(mapId) || mapId < 0) throw new Error('mapId must be a non-negative safe integer');
    return mapId;
}

function defaultDirectories() {
    return [
        process.env.ORGANIZER_RETRO_MAPS_DIR,
        path.join(__dirname, '../diagnostics/retro/maps_out'),
        process.resourcesPath && path.join(process.resourcesPath, 'app', 'agent-knowledge', 'retro', 'maps_out'),
        path.join(process.env.USERPROFILE || process.env.HOME || '', '.dofus-organizer', 'retro', 'maps_out')
    ].filter(value => typeof value === 'string' && value.length);
}

function parseMapFile(mapId, file) {
    let document;
    try { document = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { throw new Error(`Cannot load Retro map ${mapId}: ${error.message}`); }

    if (!document || typeof document !== 'object' || Array.isArray(document)) {
        throw new Error(`Invalid Retro map JSON for map ${mapId}`);
    }
    if (document.format !== FORMAT) throw new Error(`Map ${mapId} is not in ${FORMAT} format`);
    if (document.map_id !== mapId) throw new Error(`Map ${mapId} JSON map_id does not match its filename`);

    const metadata = document.metadata || {};
    const width = metadata.width, height = metadata.height;
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
        throw new Error(`Map ${mapId} has invalid width/height metadata`);
    }

    const cellCount = document.cell_count;
    const cellDataStatus = document.cell_data_status || 'unknown';
    const cellsData = document.cells_data;
    let cells = null;
    if (cellDataStatus === 'decoded' && Array.isArray(cellsData)) {
        if (!Number.isInteger(cellCount) || cellCount !== cellsData.length) {
            throw new Error(`Map ${mapId} cell_count does not match cells_data`);
        }
        if (!Array.isArray(document.cell_fields)) throw new Error(`Map ${mapId} is missing cell_fields`);
        const indexes = Object.fromEntries(document.cell_fields.map((field, index) => [field, index]));
        const required = ['active', 'line_of_sight', 'movement', 'ground_level', 'ground_slope', 'ground_id',
            'ground_flip', 'ground_rotation', 'object1_id', 'object1_flip', 'object1_rotation',
            'object2_id', 'object2_flip', 'object2_interactive'];
        if (required.some(field => !Number.isInteger(indexes[field]))) {
            throw new Error(`Map ${mapId} has an unsupported cell_fields layout`);
        }
        cells = cellsData.map((row, cellId) => {
            if (!Array.isArray(row) || row.length < document.cell_fields.length ||
                row.some(value => !Number.isInteger(value) || value < 0)) {
                throw new Error(`Map ${mapId} has an invalid cell_data row at ${cellId}`);
            }
            const value = field => row[indexes[field]];
            return {
                cellId,
                active: value('active') === 1,
                lineOfSight: value('line_of_sight') === 1,
                movement: value('movement'),
                groundLevel: value('ground_level'),
                groundSlope: value('ground_slope'),
                groundId: value('ground_id'),
                groundFlip: value('ground_flip') === 1,
                groundRotation: value('ground_rotation'),
                object1Id: value('object1_id'),
                object1Flip: value('object1_flip') === 1,
                object1Rotation: value('object1_rotation'),
                object2Id: value('object2_id'),
                object2Flip: value('object2_flip') === 1,
                object2Interactive: value('object2_interactive') === 1,
            };
        });
    }

    const exitCells = cells ? cells.filter(cell => cell.object1Id === 1030 || cell.object2Id === 1030).map(cell => {
        const edge = cellEdgeDirection(width, height, cell.cellId);
        return {
            cellId: cell.cellId,
            direction: edge.direction,
            edgeDistance: edge.edgeDistance,
            nearestDirections: edge.nearestDirections,
            kind: edge.direction ? 'directional_candidate' : 'non_directional_candidate',
            object1Id: cell.object1Id === 1030 ? 1030 : null,
            object2Id: cell.object2Id === 1030 ? 1030 : null
        };
    }) : [];

    return {
        mapId,
        file,
        format: FORMAT,
        metadata,
        width,
        height,
        cellCount: Number.isInteger(cellCount) ? cellCount : null,
        cellDataStatus,
        cells,
        exitCells,
        exitCellsStatus: cells ? 'loaded' : 'cell_data_unavailable',
        moveEndCells: Array.isArray(document.move_end_cells) ? document.move_end_cells.filter(Number.isInteger) : [],
        transitionsKnown: Array.isArray(document.move_end_cells),
        warnings: Array.isArray(document.warnings) ? document.warnings : [],
        cipherDataAvailable: typeof document.cell_data_cipher_hex === 'string',
    };
}

class RetroMapAssetStore {
    #directory = null;
    #cache = new Map();
    #maxCachedMaps;
    #bootedAt = null;

    constructor({ maxCachedMaps = MAX_CACHED_MAPS } = {}) {
        this.#maxCachedMaps = maxCachedMaps;
    }

    boot(directories = defaultDirectories()) {
        for (const directory of new Set(directories.filter(value => typeof value === 'string' && value.length))) {
            try {
                const resolved = path.resolve(directory);
                if (!fs.statSync(resolved).isDirectory()) continue;
                this.#directory = resolved;
                this.#cache.clear();
                this.#bootedAt = Date.now();
                break;
            } catch (error) {
                if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
            }
        }
        return this.status();
    }

    status() {
        return {
            ready: !!this.#directory,
            format: FORMAT,
            directory: this.#directory,
            cachedMapCount: this.#cache.size,
            bootedAt: this.#bootedAt,
        };
    }

    load(mapId) {
        validId(mapId);
        const cached = this.#cache.get(mapId);
        if (cached) {
            this.#cache.delete(mapId);
            this.#cache.set(mapId, cached);
            return cached;
        }
        if (!this.#directory) {
            this.boot();
        }
        if (!this.#directory) throw new Error('Retro map assets are unavailable; configure ORGANIZER_RETRO_MAPS_DIR or extract maps into diagnostics/retro/maps_out.');

        const loaded = parseMapFile(mapId, path.join(this.#directory, `${mapId}.json`));
        this.#cache.set(mapId, loaded);
        while (this.#cache.size > this.#maxCachedMaps) this.#cache.delete(this.#cache.keys().next().value);
        return loaded;
    }

    getMap(mapId) {
        const map = this.load(mapId);
        return JSON.parse(JSON.stringify({
            map_id: map.mapId,
            metadata: map.metadata,
            cell_count: map.cellCount,
            cell_data_status: map.cellDataStatus,
            cells: map.cells,
            exit_cells: map.exitCells,
            exit_cells_status: map.exitCellsStatus,
            move_end_cells: map.moveEndCells,
            transitions_known: map.transitionsKnown,
            warnings: map.warnings,
        }));
    }

    getExitCells(mapId) {
        const map = this.load(mapId);
        return JSON.parse(JSON.stringify({
            mapId: map.mapId,
            status: map.exitCellsStatus,
            candidates: map.exitCells
        }));
    }

    planPath(options) {
        const map = this.load(options.mapId);
        if (!map.cells) throw new Error(`Retro map ${options.mapId} has no decoded cells (${map.cellDataStatus})`);
        return planRetroPath({ ...options, map });
    }
}

const sharedRetroMapAssets = new RetroMapAssetStore();

function bootRetroMapAssets(directories) { return sharedRetroMapAssets.boot(directories); }
function getRetroMapAssets() {
    if (!sharedRetroMapAssets.status().ready) sharedRetroMapAssets.boot();
    return sharedRetroMapAssets;
}

module.exports = { RetroMapAssetStore, bootRetroMapAssets, getRetroMapAssets, parseMapFile, defaultDirectories };
