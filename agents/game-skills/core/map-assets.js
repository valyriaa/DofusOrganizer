'use strict';

// Shared file-backed map asset catalog. The asset corpus can be very large, so
// boot indexes filenames and map IDs; normalized cell data is cached once on
// first use and shared by every VM in this Organizer process.
const fs = require('node:fs');
const path = require('node:path');
const { planPath } = require('../game-skills/cell-path-planner');
const { prepareTrajectory } = require('../game-skills/prepare-navigation');

const GRID_SIZE = 560;
const NEIGHBORS = ['rightNeighbourId', 'leftNeighbourId', 'topNeighbourId', 'bottomNeighbourId'];

function validId(mapId) {
    if (!Number.isSafeInteger(mapId) || mapId < 0) throw new Error('mapId must be a non-negative safe integer');
    return mapId;
}

function normalizeMap(mapId, file) {
    let input;
    try { input = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { throw new Error(`Cannot load map ${mapId}: ${error.message}`); }
    if (!input || typeof input !== 'object') throw new Error(`Invalid map ${mapId}`);
    if (input.id !== undefined && input.id !== mapId) throw new Error(`Map ${mapId} asset ID does not match`);
    if (input.m_Name && input.m_Name !== `map_${mapId}`) throw new Error(`Map ${mapId} asset name does not match`);
    const source = input.mapData && typeof input.mapData === 'object' ? input.mapData : input;
    if (!Array.isArray(source.cellsData) || source.cellsData.length !== GRID_SIZE) throw new Error(`Map ${mapId} must contain ${GRID_SIZE} cells`);
    const seen = new Set();
    const cellsData = source.cellsData.map(cell => {
        const cellNumber = cell?.cellNumber;
        if (!Number.isInteger(cellNumber) || cellNumber < 0 || cellNumber >= GRID_SIZE || seen.has(cellNumber) ||
            ![0, 1, false, true].includes(cell.mov)) throw new Error(`Invalid cell data on map ${mapId}`);
        seen.add(cellNumber);
        return {
            cellNumber,
            mov: cell.mov,
            mapChangeData: Number.isInteger(cell.mapChangeData) ? cell.mapChangeData : 0,
            nonWalkableDuringRP: !!cell.nonWalkableDuringRP,
            nonWalkableDuringFight: !!cell.nonWalkableDuringFight
        };
    });
    if (seen.size !== GRID_SIZE) throw new Error(`Map ${mapId} has missing cells`);
    const data = { cellsData };
    for (const key of NEIGHBORS) if (Number.isSafeInteger(source[key])) data[key] = source[key];
    const cells = cellsData.map(({ cellNumber, mov, mapChangeData, nonWalkableDuringRP }) => ({
        cellNumber, mov, mapChangeData, nonWalkableDuringRP
    }));
    return { id: mapId, file, mapData: data, routeMap: { id: mapId, data, cells } };
}

class MapAssetStore {
    #directory = null;
    #cache = new Map();
    #maxCachedMaps;
    #bootedAt = null;

    constructor({ maxCachedMaps = 128 } = {}) { this.#maxCachedMaps = maxCachedMaps; }

    boot(directories = []) {
        const candidates = [...new Set(directories.filter(value => typeof value === 'string' && value.length))];
        for (const directory of candidates) {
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
            directory: this.#directory,
            cachedMapCount: this.#cache.size,
            bootedAt: this.#bootedAt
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
        if (!this.#directory) throw new Error('Map assets are unavailable; configure ORGANIZER_MAPS_DIR or install maps_out.');
        const asset = normalizeMap(mapId, path.join(this.#directory, `${mapId}.json`));
        this.#cache.set(mapId, asset);
        while (this.#cache.size > this.#maxCachedMaps) this.#cache.delete(this.#cache.keys().next().value);
        return asset;
    }

    getMap(mapId) {
        const asset = this.load(mapId);
        return JSON.parse(JSON.stringify({
            id: asset.id,
            mapData: asset.mapData,
            neighbors: Object.fromEntries(NEIGHBORS.map(key => [key, asset.mapData[key] ?? null]))
        }));
    }

    planCellPath(options) {
        const asset = this.load(options.mapId);
        return planPath({ ...options, mapData: asset.mapData });
    }

    prepareMapRoute(options) {
        return prepareTrajectory({ ...options, loadMap: mapId => {
            try { return this.load(mapId).routeMap; }
            catch (error) { if (/^Cannot load map/.test(error.message)) return null; throw error; }
        } });
    }
}

const sharedMapAssets = new MapAssetStore();

function bootMapAssets(directories) { return sharedMapAssets.boot(directories); }
function getMapAssets() { return sharedMapAssets; }

module.exports = { MapAssetStore, bootMapAssets, getMapAssets, normalizeMap };
