#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const RETRO_DIR = __dirname;
const DEFAULT_INPUT_DIR = RETRO_DIR;
const DEFAULT_OUTPUT_DIR = path.join(RETRO_DIR, 'maps_out');
const HASH = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_';
const GENERATOR = 'retro-map-extractor';
const FORMAT = 'dofus-retro-map-info';
const FORMAT_VERSION = 1;

const CELL_FIELDS = [
    'active',
    'line_of_sight',
    'movement',
    'ground_level',
    'ground_slope',
    'ground_id',
    'ground_flip',
    'ground_rotation',
    'object1_id',
    'object1_flip',
    'object1_rotation',
    'object2_id',
    'object2_flip',
    'object2_interactive',
];

const CELL_BIT_LAYOUT = {
    active: { offset: 0, width: 1 },
    line_of_sight: { offset: 1, width: 1 },
    movement: { offset: 2, width: 3 },
    ground_level: { offset: 5, width: 4 },
    ground_slope: { offset: 9, width: 4 },
    ground_id: { offset: 13, width: 11 },
    ground_flip: { offset: 24, width: 1 },
    ground_rotation: { offset: 25, width: 2 },
    object1_id: { offset: 27, width: 14 },
    object1_flip: { offset: 41, width: 1 },
    object1_rotation: { offset: 42, width: 2 },
    object2_id: { offset: 44, width: 14 },
    object2_flip: { offset: 58, width: 1 },
    object2_interactive: { offset: 59, width: 1 },
};

const SWF_ASSIGNMENTS = new Set([
    'id', 'width', 'height', 'backgroundNum', 'ambianceId', 'musicId',
    'bOutdoor', 'capabilities', 'mapData', 'canAggro', 'canUseInventory',
    'canUseObject', 'canChangeCharac',
]);

function usage() {
    return `Usage: node extractor_cli.js [options]

Extract Retro map SWFs to one JSON file per numeric map ID. The version suffix
after the underscore is used for matching map keys, but is not written into
the output filename or JSON.

Options:
  --input-dir DIR      Recursively scan for map SWFs (default: this folder)
  --output-dir DIR     JSON output folder (default: ./maps_out)
  --mapdef-dir DIR     StarLoco MapDef sources
  --mapdef-index FILE  Compact MapDef key index generated for packaged extraction
  --keys-json FILE     Optional JSON object keyed by "mapId_version" with hex keys
  --map-id ID          Extract only this map ID (may be repeated)
  --limit N            Process at most N selected map IDs
  --force              Overwrite non-generated JSON files already in maps_out
  --include-cipher     Also include encrypted mapData hex for successfully decoded maps
  --dry-run            Parse and summarize without writing JSON files
  --quiet              Suppress per-map dry-run status lines
  --help               Show this help

JSON cell format:
  cells_data is an array of 14-integer arrays, in cell-ID order. Use cell_fields
  and cell_bit_layout to decode each record. If no matching versioned map key is
  available, cells_data is null and cell_data_cipher_hex is retained for later
  decoding. A matching MapDef key is used only when its map date matches the SWF.
`;
}

function parseArgs(argv) {
    const options = {
        inputDir: DEFAULT_INPUT_DIR,
        outputDir: DEFAULT_OUTPUT_DIR,
        mapDefDir: null,
        mapDefIndex: null,
        keysJson: null,
        mapIds: new Set(),
        limit: null,
        force: false,
        includeCipher: false,
        dryRun: false,
        quiet: false,
        help: false,
    };

    const valueOptions = new Map([
        ['--input-dir', 'inputDir'],
        ['--output-dir', 'outputDir'],
        ['--mapdef-dir', 'mapDefDir'],
        ['--mapdef-index', 'mapDefIndex'],
        ['--keys-json', 'keysJson'],
        ['--map-id', 'mapId'],
        ['--limit', 'limit'],
    ]);

    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg === '--help' || arg === '-h') {
            options.help = true;
            continue;
        }
        if (arg === '--force') {
            options.force = true;
            continue;
        }
        if (arg === '--include-cipher') {
            options.includeCipher = true;
            continue;
        }
        if (arg === '--dry-run') {
            options.dryRun = true;
            continue;
        }
        if (arg === '--quiet') {
            options.quiet = true;
            continue;
        }

        const optionName = valueOptions.get(arg);
        if (!optionName || index + 1 >= argv.length) {
            throw new Error(`Unknown option or missing value: ${arg}`);
        }
        const value = argv[++index];
        if (optionName === 'mapId') {
            const mapId = Number(value);
            if (!Number.isSafeInteger(mapId) || mapId < 0) {
                throw new Error(`Invalid map ID: ${value}`);
            }
            options.mapIds.add(mapId);
        } else if (optionName === 'limit') {
            const limit = Number(value);
            if (!Number.isSafeInteger(limit) || limit < 1) {
                throw new Error(`Invalid limit: ${value}`);
            }
            options.limit = limit;
        } else {
            options[optionName] = path.resolve(value);
        }
    }

    return options;
}

function isWithin(child, parent) {
    const relative = path.relative(parent, child);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function parseAssetName(filePath) {
    const basename = path.basename(filePath);
    const match = basename.match(/^(\d+)_([^/]+)\.swf$/i);
    if (!match) return null;
    return {
        mapId: Number(match[1]),
        version: match[2].replace(/X$/i, ''),
    };
}

function assetIsBetter(candidate, current, inputDir) {
    if (candidate.version !== current.version) {
        return candidate.version.localeCompare(current.version, undefined, { numeric: true }) > 0;
    }
    const candidateRelative = path.relative(inputDir, candidate.path);
    const currentRelative = path.relative(inputDir, current.path);
    const candidateInMaps = candidateRelative.split(path.sep).includes('maps');
    const currentInMaps = currentRelative.split(path.sep).includes('maps');
    if (candidateInMaps !== currentInMaps) return candidateInMaps;
    return candidateRelative.localeCompare(currentRelative) < 0;
}

function discoverMapAssets(inputDir, outputDir) {
    if (!fs.existsSync(inputDir) || !fs.statSync(inputDir).isDirectory()) {
        throw new Error(`Input directory does not exist: ${inputDir}`);
    }

    const byId = new Map();
    const skippedDirectories = new Set(['.git', 'node_modules', 'maps_out']);
    const stack = [inputDir];

    while (stack.length) {
        const current = stack.pop();
        let entries;
        try {
            entries = fs.readdirSync(current, { withFileTypes: true });
        } catch (error) {
            console.warn(`Skipping unreadable directory ${current}: ${error.message}`);
            continue;
        }

        for (const entry of entries) {
            const fullPath = path.join(current, entry.name);
            if (entry.isDirectory()) {
                if (skippedDirectories.has(entry.name) || isWithin(fullPath, outputDir)) continue;
                stack.push(fullPath);
                continue;
            }
            if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.swf')) continue;

            const name = parseAssetName(fullPath);
            if (!name) continue;
            const stat = fs.statSync(fullPath);
            const candidate = { ...name, path: fullPath, size: stat.size };
            const currentChoice = byId.get(candidate.mapId);
            if (!currentChoice || assetIsBetter(candidate, currentChoice, inputDir)) {
                byId.set(candidate.mapId, candidate);
            }
        }
    }

    return [...byId.values()].sort((left, right) => left.mapId - right.mapId);
}

function readNullTerminatedString(buffer, offset) {
    const end = buffer.indexOf(0, offset);
    if (end < 0) throw new Error('Unterminated SWF string');
    return { value: buffer.toString('utf8', offset, end), next: end + 1 };
}

function parseConstantPool(payload) {
    if (payload.length < 2) throw new Error('Truncated AVM1 ConstantPool action');
    const count = payload.readUInt16LE(0);
    let offset = 2;
    const constants = [];
    for (let index = 0; index < count; index++) {
        const item = readNullTerminatedString(payload, offset);
        constants.push(item.value);
        offset = item.next;
    }
    return constants;
}

function parseActionPush(payload, constants) {
    const values = [];
    let offset = 0;
    while (offset < payload.length) {
        const type = payload[offset++];
        switch (type) {
            case 0: {
                const item = readNullTerminatedString(payload, offset);
                values.push(item.value);
                offset = item.next;
                break;
            }
            case 1:
                if (offset + 4 > payload.length) throw new Error('Truncated AVM1 float');
                values.push(payload.readFloatLE(offset));
                offset += 4;
                break;
            case 2:
                values.push(null);
                break;
            case 3:
                values.push(undefined);
                break;
            case 4:
                if (offset >= payload.length) throw new Error('Truncated AVM1 register');
                values.push({ register: payload[offset++] });
                break;
            case 5:
                if (offset >= payload.length) throw new Error('Truncated AVM1 boolean');
                values.push(payload[offset++] !== 0);
                break;
            case 6:
                if (offset + 8 > payload.length) throw new Error('Truncated AVM1 double');
                values.push(payload.readDoubleLE(offset));
                offset += 8;
                break;
            case 7:
                if (offset + 4 > payload.length) throw new Error('Truncated AVM1 integer');
                values.push(payload.readInt32LE(offset));
                offset += 4;
                break;
            case 8: {
                if (offset >= payload.length) throw new Error('Truncated AVM1 Constant8');
                const constantIndex = payload[offset++];
                values.push(constants[constantIndex]);
                break;
            }
            case 9: {
                if (offset + 2 > payload.length) throw new Error('Truncated AVM1 Constant16');
                const constantIndex = payload.readUInt16LE(offset);
                offset += 2;
                values.push(constants[constantIndex]);
                break;
            }
            default:
                throw new Error(`Unsupported AVM1 Push value type ${type}`);
        }
    }
    return values;
}

function assignmentsFromActionStream(actionBytes) {
    const assignments = {};
    let constants = [];
    let offset = 0;

    while (offset < actionBytes.length) {
        const code = actionBytes[offset++];
        if (code === 0) break;

        let payload = Buffer.alloc(0);
        if (code >= 0x80) {
            if (offset + 2 > actionBytes.length) throw new Error('Truncated AVM1 action header');
            const length = actionBytes.readUInt16LE(offset);
            offset += 2;
            if (offset + length > actionBytes.length) throw new Error('Truncated AVM1 action payload');
            payload = actionBytes.subarray(offset, offset + length);
            offset += length;
        }

        if (code === 0x88) {
            constants = parseConstantPool(payload);
        } else if (code === 0x96) {
            let values;
            try {
                values = parseActionPush(payload, constants);
            } catch (error) {
                continue;
            }
            for (let index = 0; index + 1 < values.length; index++) {
                const name = values[index];
                if (typeof name === 'string' && SWF_ASSIGNMENTS.has(name)) {
                    assignments[name] = values[index + 1];
                }
            }
        }
    }

    return assignments;
}

function readSwfAssignments(filePath) {
    const original = fs.readFileSync(filePath);
    if (original.length < 12) throw new Error('SWF is too short');

    const signature = original.toString('ascii', 0, 3);
    let swf;
    if (signature === 'CWS') {
        const body = zlib.inflateSync(original.subarray(8));
        swf = Buffer.concat([original.subarray(0, 8), body]);
    } else if (signature === 'FWS') {
        swf = original;
    } else if (signature === 'ZWS') {
        throw new Error('ZWS/LZMA-compressed SWF is not supported by this extractor');
    } else {
        throw new Error(`Unknown SWF signature ${JSON.stringify(signature)}`);
    }

    if (swf.length < 12) throw new Error('Decompressed SWF is too short');
    const version = swf[3];
    const rectangleBits = swf[8] >>> 3;
    const rectangleBytes = Math.ceil((5 + rectangleBits * 4) / 8);
    let offset = 8 + rectangleBytes + 4; // RECT, frame rate, frame count
    const assignments = {};

    while (offset + 2 <= swf.length) {
        const record = swf.readUInt16LE(offset);
        offset += 2;
        const tagCode = record >>> 6;
        let tagLength = record & 0x3f;
        if (tagLength === 0x3f) {
            if (offset + 4 > swf.length) throw new Error('Truncated SWF long tag length');
            tagLength = swf.readUInt32LE(offset);
            offset += 4;
        }
        if (offset + tagLength > swf.length) throw new Error(`Truncated SWF tag ${tagCode}`);
        const tag = swf.subarray(offset, offset + tagLength);
        offset += tagLength;
        if (tagCode === 0) break;

        if (tagCode === 12) {
            Object.assign(assignments, assignmentsFromActionStream(tag));
        } else if (tagCode === 59 && tag.length >= 2) {
            Object.assign(assignments, assignmentsFromActionStream(tag.subarray(2)));
        }
    }

    return { version, assignments };
}

function parseLuaString(token) {
    const text = token.trim();
    if (text.length < 2 || (text[0] !== '"' && text[0] !== "'")) return text;
    const quote = text[0];
    const body = text.slice(1, -1);
    return body.replace(/\\([\\"'nrtbf])/g, (_match, code) => {
        switch (code) {
            case 'n': return '\n';
            case 'r': return '\r';
            case 't': return '\t';
            case 'b': return '\b';
            case 'f': return '\f';
            default: return code;
        }
    }).replace(new RegExp(`\\\\${quote}`, 'g'), quote);
}

function splitLuaCallArguments(source, openParen, maxArguments = 9) {
    const args = [];
    let argumentStart = openParen + 1;
    let parenDepth = 1;
    let braceDepth = 0;
    let bracketDepth = 0;
    let quote = null;
    let escaped = false;
    let lineComment = false;

    for (let index = openParen + 1; index < source.length; index++) {
        const ch = source[index];
        const next = source[index + 1];

        if (lineComment) {
            if (ch === '\n' || ch === '\r') lineComment = false;
            continue;
        }
        if (quote) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === quote) quote = null;
            continue;
        }
        if (ch === '-' && next === '-') {
            lineComment = true;
            index++;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === '(') {
            parenDepth++;
            continue;
        }
        if (ch === ')') {
            parenDepth--;
            if (parenDepth === 0) {
                args.push(source.slice(argumentStart, index).trim());
                return args;
            }
            continue;
        }
        if (ch === '{') braceDepth++;
        else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
        else if (ch === '[') bracketDepth++;
        else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);

        if (ch === ',' && parenDepth === 1 && braceDepth === 0 && bracketDepth === 0) {
            args.push(source.slice(argumentStart, index).trim());
            if (args.length >= maxArguments) return args;
            argumentStart = index + 1;
        }
    }
    return args;
}

function parseLuaMapDefRecords(mapDefDir) {
    const records = new Map();
    if (!fs.existsSync(mapDefDir)) return records;

    const stack = [mapDefDir];
    while (stack.length) {
        const directory = stack.pop();
        let entries;
        try {
            entries = fs.readdirSync(directory, { withFileTypes: true });
        } catch (_error) {
            continue;
        }

        for (const entry of entries) {
            const fullPath = path.join(directory, entry.name);
            if (entry.isDirectory()) {
                if (!['.git', 'node_modules'].includes(entry.name)) stack.push(fullPath);
                continue;
            }
            if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.lua')) continue;

            let source;
            try {
                source = fs.readFileSync(fullPath, 'utf8');
            } catch (_error) {
                continue;
            }

            const matcher = /\bMapDef\s*\(/g;
            let match;
            while ((match = matcher.exec(source)) !== null) {
                const lineStart = source.lastIndexOf('\n', match.index - 1) + 1;
                if (/^\s*--/.test(source.slice(lineStart, match.index))) continue;
                const openParen = source.indexOf('(', match.index);
                const args = splitLuaCallArguments(source, openParen, 9);
                if (args.length < 4) continue;

                const mapId = Number(args[0]);
                const date = parseLuaString(args[1]);
                const key = parseLuaString(args[2]);
                const plainData = parseLuaString(args[3]);
                if (!Number.isSafeInteger(mapId) || !/^\d+$/.test(date)) continue;

                const record = {
                    mapId,
                    date,
                    key,
                    plainData,
                    width: Number(args[4]),
                    height: Number(args[5]),
                    x: Number(args[6]),
                    y: Number(args[7]),
                    subAreaId: Number(args[8]),
                };
                const recordKey = `${mapId}_${date}`;
                if (!records.has(recordKey)) records.set(recordKey, record);
            }
        }
    }
    return records;
}

function buildMapDefIndex(mapDefDir) {
    const records = parseLuaMapDefRecords(mapDefDir);
    return {
        format: 'dofus-retro-mapdef-key-index',
        format_version: 1,
        records: [...records.values()]
            .filter(record => typeof record.key === 'string' && /^(?:[0-9a-f]{2})+$/i.test(record.key))
            .sort((a, b) => a.mapId - b.mapId || String(a.date).localeCompare(String(b.date)))
            .map(({ mapId, date, key, width, height, x, y, subAreaId }) => ({
                mapId, date, key, width, height, x, y, subAreaId
            }))
    };
}

function parseMapDefIndex(filePath) {
    const document = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (document?.format !== 'dofus-retro-mapdef-key-index' || document.format_version !== 1 || !Array.isArray(document.records)) {
        throw new Error(`Invalid Retro MapDef key index: ${filePath}`);
    }
    const records = new Map();
    for (const item of document.records) {
        if (!item || !Number.isSafeInteger(item.mapId) || !/^\d+$/.test(String(item.date)) ||
            typeof item.key !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(item.key)) continue;
        records.set(`${item.mapId}_${item.date}`, {
            ...item,
            plainData: null
        });
    }
    return records;
}

function parseExplicitKeys(filePath) {
    const keys = new Map();
    if (!filePath) return keys;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const object = Array.isArray(parsed) ? parsed : (parsed.maps || parsed);
    if (Array.isArray(object)) {
        for (const item of object) {
            if (!item || item.map_id === undefined || !item.version || !item.key) continue;
            keys.set(`${Number(item.map_id)}_${String(item.version).replace(/X$/i, '')}`, String(item.key));
        }
        return keys;
    }
    if (!object || typeof object !== 'object') throw new Error('keys-json must be an object or an array');
    for (const [name, value] of Object.entries(object)) {
        const match = name.match(/^(\d+)_(\d+)[X]?$/i);
        if (!match) continue;
        const key = typeof value === 'string' ? value : value && value.key;
        if (typeof key === 'string') keys.set(`${Number(match[1])}_${match[2]}`, key);
    }
    return keys;
}

function decodeURIComponentKey(keyHex) {
    if (typeof keyHex !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(keyHex)) {
        throw new Error('Map key is not an even-length hexadecimal string');
    }
    const escaped = Buffer.from(keyHex, 'hex').toString('latin1').replace(/\+/g, ' ');
    return decodeURIComponent(escaped);
}

function checksumKey(key) {
    let sum = 0;
    for (let index = 0; index < key.length; index++) sum += key.charCodeAt(index) % 16;
    return (sum % 16) * 2;
}

function unescapeJava(input) {
    return input.replace(/\\u+([0-9a-fA-F]{4})|\\([btnfr"'\\])|\\([0-7]{1,3})/g, (_match, unicode, standard, octal) => {
        if (unicode) return String.fromCharCode(parseInt(unicode, 16));
        if (octal) return String.fromCharCode(parseInt(octal, 8));
        switch (standard) {
            case 'b': return '\b';
            case 't': return '\t';
            case 'n': return '\n';
            case 'f': return '\f';
            case 'r': return '\r';
            default: return standard;
        }
    });
}

function decryptMapData(cipherHex, keyHex) {
    if (cipherHex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(cipherHex)) {
        throw new Error('SWF mapData is not an even-length hexadecimal string');
    }
    const key = decodeURIComponentKey(keyHex);
    if (!key.length) throw new Error('Decoded map key is empty');
    const checksum = checksumKey(key);
    let output = '';
    for (let offset = 0, index = 0; offset < cipherHex.length; offset += 2, index++) {
        const cipherByte = parseInt(cipherHex.slice(offset, offset + 2), 16);
        const keyIndex = (index + checksum) % key.length;
        output += String.fromCharCode(cipherByte ^ key.charCodeAt(keyIndex));
    }
    return unescapeJava(output);
}

function isMapCiphered(data) {
    let digits = 0;
    for (const character of data) {
        if (character >= '0' && character <= '9') digits++;
        if (digits > 1000) return true;
    }
    return false;
}

function encodeCells(mapData, metadata) {
    if (typeof mapData !== 'string' || !mapData.length) throw new Error('No decrypted mapData string');
    if (mapData.length % 10 !== 0) {
        throw new Error(`Decrypted mapData length ${mapData.length} is not a multiple of 10`);
    }
    const cells = [];
    const movementCounts = {};
    let activeCount = 0;
    let losBlockedCount = 0;
    let object1Count = 0;
    let object2Count = 0;
    let interactiveCount = 0;
    let walkableOutsideFight = 0;
    let walkableInFight = 0;

    for (let offset = 0, cellId = 0; offset < mapData.length; offset += 10, cellId++) {
        const chars = mapData.slice(offset, offset + 10);
        const data = [];
        for (const char of chars) {
            const value = HASH.indexOf(char);
            if (value < 0) throw new Error(`Invalid hashed cell-data symbol ${JSON.stringify(char)} at cell ${cellId}`);
            data.push(value);
        }

        const active = (data[0] & 0x20) >>> 5;
        const lineOfSight = data[0] & 0x01;
        const movement = (data[2] & 0x38) >>> 3;
        const groundLevel = data[1] & 0x0f;
        const groundSlope = (data[4] & 0x3c) >>> 2;
        const groundId = ((data[0] & 0x18) << 6) | ((data[2] & 0x07) << 6) | (data[3] & 0x3f);
        const groundFlip = (data[4] & 0x02) >>> 1;
        const groundRotation = (data[1] & 0x30) >>> 4;
        const object1Id = ((data[0] & 0x04) << 11) | ((data[4] & 0x01) << 12) | ((data[5] & 0x3f) << 6) | (data[6] & 0x3f);
        const object1Flip = (data[7] & 0x08) >>> 3;
        const object1Rotation = (data[7] & 0x30) >>> 4;
        const object2Id = ((data[0] & 0x02) << 12) | ((data[7] & 0x01) << 12) | ((data[8] & 0x3f) << 6) | (data[9] & 0x3f);
        const object2Flip = (data[7] & 0x04) >>> 2;
        const object2Interactive = (data[7] & 0x02) >>> 1;

        cells.push([
            active, lineOfSight, movement, groundLevel, groundSlope, groundId,
            groundFlip, groundRotation, object1Id, object1Flip, object1Rotation,
            object2Id, object2Flip, object2Interactive,
        ]);

        movementCounts[movement] = (movementCounts[movement] || 0) + 1;
        activeCount += active;
        losBlockedCount += lineOfSight ? 0 : 1;
        object1Count += object1Id ? 1 : 0;
        object2Count += object2Id ? 1 : 0;
        interactiveCount += object2Interactive;
        if (active && movement !== 0) walkableOutsideFight++;
        if (active && movement >= 2) walkableInFight++;
    }

    const width = Number(metadata.width);
    const height = Number(metadata.height);
    const expectedCount = width > 0 && height > 0 ? width * height + (width - 1) * (height - 1) : null;
    const warnings = [];
    if (expectedCount !== null && expectedCount !== cells.length) {
        warnings.push(`Decoded ${cells.length} cells but dimensions imply ${expectedCount}`);
    }

    return {
        cells,
        summary: {
            movement_flag_counts: movementCounts,
            active_cells: activeCount,
            walkable_outside_fight: walkableOutsideFight,
            walkable_in_fight: walkableInFight,
            line_of_sight_blocked_cells: losBlockedCount,
            object1_cells: object1Count,
            object2_cells: object2Count,
            object2_interactive_cells: interactiveCount,
        },
        expectedCount,
        warnings,
    };
}

function normalizeMetadata(assignments, filenameMapId) {
    const internalId = Number(assignments.id);
    const number = value => Number.isFinite(Number(value)) ? Number(value) : null;
    const bool = value => typeof value === 'boolean' ? value : (value === 1 ? true : (value === 0 ? false : null));
    const metadata = {
        width: number(assignments.width),
        height: number(assignments.height),
        background_num: number(assignments.backgroundNum),
        ambiance_id: number(assignments.ambianceId),
        music_id: number(assignments.musicId),
        outdoor: bool(assignments.bOutdoor),
        capabilities: number(assignments.capabilities),
        can_aggro: bool(assignments.canAggro),
        can_use_inventory: bool(assignments.canUseInventory),
        can_use_object: bool(assignments.canUseObject),
        can_change_character: bool(assignments.canChangeCharac),
    };
    const warnings = [];
    if (Number.isSafeInteger(internalId) && internalId !== filenameMapId) {
        warnings.push(`SWF internal id ${internalId} differs from filename map ID ${filenameMapId}`);
    }
    for (const key of Object.keys(metadata)) {
        if (metadata[key] === null) delete metadata[key];
    }
    return { metadata, internalId: Number.isSafeInteger(internalId) ? internalId : null, warnings };
}

function isGeneratedMapJson(filePath) {
    try {
        const current = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return current.generator === GENERATOR && current.format === FORMAT;
    } catch (_error) {
        return false;
    }
}

function buildOutput(asset, assignments, options, keyRecords, explicitKeys) {
    const normalized = normalizeMetadata(assignments, asset.mapId);
    const metadata = normalized.metadata;
    const warnings = [...normalized.warnings];
    const doc = {
        format: FORMAT,
        format_version: FORMAT_VERSION,
        generator: GENERATOR,
        map_id: asset.mapId,
        metadata,
        internal_swf_map_id: normalized.internalId,
        cell_count: null,
        cell_fields: CELL_FIELDS,
        cell_bit_layout: CELL_BIT_LAYOUT,
        cell_data_status: 'unavailable',
        cells_data: null,
    };

    if (Number.isFinite(metadata.width) && Number.isFinite(metadata.height)) {
        doc.expected_cell_count = metadata.width * metadata.height + (metadata.width - 1) * (metadata.height - 1);
    }

    const mapData = assignments.mapData;
    if (typeof mapData !== 'string' || !mapData.length) {
        doc.cell_data_status = 'missing-map-data';
        warnings.push('SWF did not expose a mapData string');
        doc.warnings = warnings;
        return doc;
    }

    const mapDef = keyRecords.get(`${asset.mapId}_${asset.version}`);
    const candidateKey = explicitKeys.get(`${asset.mapId}_${asset.version}`) || mapDef?.key;
    const mapKey = candidateKey && /^(?:[0-9a-f]{2})+$/i.test(candidateKey) ? candidateKey : null;
    let decoded = null;
    let decodeError = null;

    if (mapKey) {
        try {
            decoded = encodeCells(decryptMapData(mapData, mapKey), metadata);
            doc.cell_data_source = 'swf-mapdata-decrypted';
            if (mapDef?.plainData && !isMapCiphered(mapDef.plainData) && mapDef.plainData !== decryptMapData(mapData, mapKey)) {
                warnings.push('Decrypted SWF cell data differs from same-version MapDef plaintext');
            }
        } catch (error) {
            decodeError = error;
        }
    }

    if (!decoded && mapDef?.plainData && !isMapCiphered(mapDef.plainData)) {
        try {
            decoded = encodeCells(mapDef.plainData, metadata);
            doc.cell_data_source = 'same-version-mapdef-plaintext';
            warnings.push('Used matching-date MapDef plaintext because SWF decryption was unavailable or invalid');
            decodeError = null;
        } catch (error) {
            decodeError = error;
        }
    }

    if (!decoded) {
        const ciphertext = /^(?:[0-9a-f]{2})+$/i.test(mapData);
        doc.cell_data_status = mapKey ? 'decode-error' : 'missing-key';
        if (ciphertext) doc.cell_data_cipher_hex = mapData;
        warnings.push(decodeError?.message || `No matching key/plaintext found for map ${asset.mapId} version ${asset.version}`);
        doc.warnings = warnings;
        return doc;
    }

    try {
        doc.cell_count = decoded.cells.length;
        doc.cells_data = decoded.cells;
        doc.cell_data_status = 'decoded';
        doc.cell_summary = decoded.summary;
        warnings.push(...decoded.warnings);
        if (options.includeCipher && /^(?:[0-9a-f]{2})+$/i.test(mapData)) {
            doc.cell_data_cipher_hex = mapData;
        }
        if (mapDef) {
            doc.server_map_coordinates = {
                x: Number.isFinite(mapDef.x) ? mapDef.x : null,
                y: Number.isFinite(mapDef.y) ? mapDef.y : null,
                sub_area_id: Number.isFinite(mapDef.subAreaId) ? mapDef.subAreaId : null,
            };
        }
    } catch (error) {
        doc.cell_data_status = 'decode-error';
        doc.cell_data_cipher_hex = mapData;
        warnings.push(error.message);
    }
    if (warnings.length) doc.warnings = warnings;
    return doc;
}

function main() {
    let options;
    try {
        options = parseArgs(process.argv.slice(2));
        if (options.help) {
            process.stdout.write(usage());
            return;
        }

        const assets = discoverMapAssets(options.inputDir, options.outputDir)
            .filter(asset => !options.mapIds.size || options.mapIds.has(asset.mapId))
            .slice(0, options.limit || undefined);
        if (!assets.length) throw new Error(`No map SWFs found in ${options.inputDir}`);

        const explicitKeys = parseExplicitKeys(options.keysJson);
        const keyRecords = options.mapDefIndex
            ? parseMapDefIndex(options.mapDefIndex)
            : parseLuaMapDefRecords(options.mapDefDir);
        if (!options.dryRun) fs.mkdirSync(options.outputDir, { recursive: true });

        const results = { maps: 0, decoded: 0, missingKeys: 0, errors: 0, duplicates: 0 };
        process.stdout.write(`PROGRESS ${JSON.stringify({ gameId: 101, phase: 'extract', current: 0, total: assets.length, ...results })}\n`);
        for (const asset of assets) {
            results.maps++;
            let output;
            try {
                const parsed = readSwfAssignments(asset.path);
                output = buildOutput(asset, parsed.assignments, options, keyRecords, explicitKeys);
                if (output.cell_data_status === 'decoded') results.decoded++;
                else if (output.cell_data_status === 'missing-key') results.missingKeys++;
                if (output.cell_data_status === 'decode-error' || output.cell_data_status === 'missing-map-data') {
                    results.errors++;
                    console.error(`Map ${asset.mapId}: ${output.cell_data_status}: ${(output.warnings || []).join('; ')}`);
                }
            } catch (error) {
                results.errors++;
                console.error(`Map ${asset.mapId}: extract-error: ${error.message}`);
                output = {
                    format: FORMAT,
                    format_version: FORMAT_VERSION,
                    generator: GENERATOR,
                    map_id: asset.mapId,
                    cell_data_status: 'extract-error',
                    error: error.message,
                };
            }

            const outputPath = path.join(options.outputDir, `${asset.mapId}.json`);
            if (options.dryRun) {
                if (!options.quiet) {
                    process.stdout.write(`${asset.mapId}: ${output.cell_data_status}${output.cell_count ? ` (${output.cell_count} cells)` : ''}\n`);
                }
                process.stdout.write(`PROGRESS ${JSON.stringify({ gameId: 101, phase: 'extract', current: results.maps, total: assets.length, mapId: asset.mapId, mapStatus: output.cell_data_status, ...results })}\n`);
                continue;
            }

            if (fs.existsSync(outputPath) && !options.force && !isGeneratedMapJson(outputPath)) {
                throw new Error(`Refusing to overwrite non-generated file ${outputPath}; use --force to replace it`);
            }
            fs.writeFileSync(outputPath, `${JSON.stringify(output)}\n`);
            process.stdout.write(`PROGRESS ${JSON.stringify({ gameId: 101, phase: 'extract', current: results.maps, total: assets.length, mapId: asset.mapId, mapStatus: output.cell_data_status, ...results })}\n`);
        }

        process.stdout.write(`Processed ${results.maps} map IDs: ${results.decoded} decoded, ${results.missingKeys} missing keys, ${results.errors} decode/extract errors. Output: ${options.outputDir}\n`);
        process.stdout.write(`SUMMARY ${JSON.stringify(results)}\n`);
    } catch (error) {
        process.stderr.write(`${error.message}\n\n${usage()}`);
        process.exitCode = 1;
    }
}

if (require.main === module) main();

module.exports = {
    HASH,
    CELL_FIELDS,
    CELL_BIT_LAYOUT,
    parseSwfName: parseAssetName,
    readSwfAssignments,
    decryptMapData,
    encodeCells,
    parseLuaMapDefRecords,
    parseMapDefIndex,
    buildMapDefIndex,
};
