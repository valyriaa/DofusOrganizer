'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Readable } = require('node:stream');
const { readPacketArray } = require('./json-array-reader');

const SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const defaultRoot = path.join(os.homedir(), '.dofus-organizer', process.env.IID || 'default', 'recordings');

function stringify(value) {
    const ancestors = [];
    return JSON.stringify(value, function (key, item) {
        if (typeof item === 'bigint') return item.toString();
        if (!item || typeof item !== 'object') return item;
        while (ancestors.length && ancestors[ancestors.length - 1] !== this) ancestors.pop();
        if (ancestors.includes(item)) return '[circular]';
        ancestors.push(item);
        return item;
    });
}

function capturePacket(packet, meta, seq) {
    const errors = [];
    let raw = null, payload = null, mappedPayload = null;
    try {
        const value = packet?.raw;
        if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) raw = { encoding: 'base64', data: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
        else if (typeof value === 'string') raw = { encoding: 'utf8', data: value };
    } catch (error) { errors.push(`raw: ${error.message}`); }
    const unity = typeof packet?.asObject === 'function';
    try { payload = unity ? packet.asObject() : packet; }
    catch (error) { errors.push(`payload: ${error.message}`); }
    try { mappedPayload = unity && typeof packet.asMappedObject === 'function' ? packet.asMappedObject() : payload; }
    catch (error) { errors.push(`mapped payload: ${error.message}`); }
    const from = packet?.fromType || packet?.from || null;
    const direction = from === 'client' ? 'out' : (from === 'server' || from === 'target') ? 'in' : 'unknown';
    const handlerKey = packet?.manager && packet?.handler ? `${packet.manager}.${packet.handler}` : null;
    const messageType = handlerKey ? meta.mappings?.handlers?.[handlerKey]?.message || null : null;
    const result = {
        seq, timestamp: Date.now(), gameId: meta.gameId, realm: meta.realm, server: meta.server,
        pid: meta.pid, direction, from,
        type: packet?.type || null, mappedType: packet?.mappedType || null,
        header: packet?.header || null, manager: packet?.manager || null, handler: packet?.handler || null,
        messageType, raw, payload, mappedPayload
    };
    if (packet?.decodeError) errors.push(`decode: ${packet.decodeError}`);
    if (errors.length) result.captureErrors = errors;
    return result;
}

async function writeAt(file, buffer, position) {
    let written = 0;
    while (written < buffer.length) {
        const result = await file.write(buffer, written, buffer.length - written, position + written);
        if (!result.bytesWritten) throw new Error('Failed to write packet dump.');
        written += result.bytesWritten;
    }
}

class DumpSession {
    constructor(meta, vm, container, dir, file) {
        this.meta = meta;
        this.vm = vm;
        this.client = vm.client;
        this.container = container;
        this.dir = dir;
        this.file = file;
        this.offset = 1; // position of the closing bracket in []
        this.accepted = 0;
        this.persisted = 0;
        this.tail = Promise.resolve();
        this.error = null;
        this.closePromise = null;
        this.packetListener = packet => this.capture(packet);
        this.rawListener = packet => this.capture(packet);
        const reportCloseError = error => console.error(`[MCP recorder] ${this.meta.sessionId} could not finish:`, error.message);
        this.scriptListener = script => { if (script?.id === this.meta.scriptId) this.close('stopped').catch(reportCloseError); };
        this.vmListener = () => this.close('disconnected').catch(reportCloseError);
        this.client.on('packet', this.packetListener);
        this.client.on('packet-dump', this.rawListener);
        vm.on('vm-stopped', this.scriptListener);
        vm.once('stopped', this.vmListener);
    }

    capture(packet) {
        if (this.closePromise || this.error) return;
        const seq = ++this.accepted;
        let line, snapshot;
        try { snapshot = capturePacket(packet, { ...this.meta, mappings: this.container.gameMappings }, seq); line = stringify(snapshot); }
        catch (error) {
            let raw = snapshot?.raw || null;
            if (!raw) {
                try {
                    const value = packet?.raw;
                    if (Buffer.isBuffer(value) || ArrayBuffer.isView(value)) raw = { encoding: 'base64', data: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
                    else if (typeof value === 'string') raw = { encoding: 'utf8', data: value };
                } catch { }
            }
            line = stringify({ seq, timestamp: snapshot?.timestamp || Date.now(), gameId: this.meta.gameId, realm: this.meta.realm, direction: snapshot?.direction || 'unknown', raw, captureErrors: [`serialization: ${error.message}`] });
        }
        this.tail = this.tail.then(async () => {
            if (this.error) return;
            const buffer = Buffer.from((this.persisted ? ',' : '') + line + ']');
            await writeAt(this.file, buffer, this.offset);
            this.offset += buffer.length - 1;
            this.persisted++;
        }).catch(error => {
            this.error = error;
            this.detach();
            console.error(`[MCP recorder] ${this.meta.sessionId} dump write failed:`, error.message);
            this.close('failed').catch(() => {});
        });
    }

    detach() {
        this.client.off('packet', this.packetListener);
        this.client.off('packet-dump', this.rawListener);
        this.vm.off('vm-stopped', this.scriptListener);
        this.vm.off('stopped', this.vmListener);
    }

    async flush() {
        await this.tail;
        if (this.error) throw new Error(`Packet dump write failed after ${this.persisted} packets: ${this.error.message}`);
        return this.offset;
    }

    close(reason) {
        if (this.closePromise) return this.closePromise;
        this.detach();
        this.closePromise = (async () => {
            let failure;
            try { await this.flush(); await this.file.sync(); }
            catch (error) { failure = error; }
            try { await this.file.close(); } catch (error) { failure = failure || error; }
            this.meta.status = failure ? 'failed' : reason;
            this.meta.endedAt = Date.now();
            this.meta.packetCount = this.persisted;
            if (failure) this.meta.error = failure.message;
            try { await fs.promises.writeFile(path.join(this.dir, 'manifest.json'), JSON.stringify(this.meta, null, 2)); }
            catch (error) { this.meta.status = 'failed'; this.meta.error = `Could not update recording manifest: ${error.message}`; throw error; }
            if (failure) throw failure;
        })();
        return this.closePromise;
    }
}

function matches(entry, options) {
    if (options.direction && entry.direction !== options.direction) return false;
    if (options.sinceMs !== undefined && entry.timestamp < options.sinceMs) return false;
    if (options.untilMs !== undefined && entry.timestamp > options.untilMs) return false;
    if (options.type && ![entry.type, entry.mappedType, entry.messageType, entry.header, entry.manager && entry.handler ? `${entry.manager}.${entry.handler}` : null].includes(options.type)) return false;
    if (options.cursor !== undefined && (options.order === 'oldest' ? entry.seq <= options.cursor : entry.seq >= options.cursor)) return false;
    if (options.contains) {
        const target = options.contains.toLowerCase();
        const pending = [entry];
        let matched = false;
        while (pending.length) {
            const value = pending.pop();
            if (typeof value === 'string' && value.toLowerCase().includes(target)) { matched = true; break; }
            if (value && typeof value === 'object') for (const child of Object.values(value)) pending.push(child);
        }
        if (!matched) return false;
    }
    return true;
}

async function queryFile(file, closingBracketOffset, options) {
    const limit = options.limit || 20;
    const order = options.order || 'newest';
    const source = Readable.from((async function* () {
        // The old closing bracket may be overwritten by a concurrent append;
        // read the immutable prefix and append our own bracket to the snapshot.
        for await (const chunk of fs.createReadStream(file, { start: 0, end: closingBracketOffset - 1 })) yield chunk;
        yield Buffer.from(']');
    })());
    const selected = [];
    let total = 0;
    try {
        for await (const value of readPacketArray(source)) {
            if (!matches(value, { ...options, order })) continue;
            total++;
            if (order === 'oldest') { if (selected.length < limit) selected.push(value); }
            else { selected.push(value); if (selected.length > limit) selected.shift(); }
        }
    } finally { source.destroy(); }
    if (order === 'newest') selected.reverse();
    return { entries: selected, matched: total, nextCursor: total > limit ? selected[selected.length - 1].seq : null };
}

function createDumpStore(root = defaultRoot) {
    const active = new Map();
    const startingIds = new Set();
    const startingScripts = new WeakMap();
    function location(sessionId) {
        if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) throw new Error('sessionId must be 1–64 letters, digits, underscores or hyphens.');
        return path.join(root, sessionId);
    }
    async function start({ sessionId, scriptId, gameId, vm, container, purpose = 'recording', protocolStatus = null }) {
        const dir = location(sessionId);
        if (active.has(sessionId) || startingIds.has(sessionId)) throw new Error(`Recording session '${sessionId}' is already active.`);
        let pending = startingScripts.get(vm);
        if (!pending) startingScripts.set(vm, pending = new Set());
        if (pending.has(scriptId)) throw new Error('This VM script is already starting a recording.');
        if ([...active.values()].some(item => !item.closePromise && item.vm === vm && item.meta.scriptId === scriptId)) throw new Error('This VM script already has an active recording.');
        startingIds.add(sessionId);
        pending.add(scriptId);
        try {
            await fs.promises.mkdir(root, { recursive: true });
            await fs.promises.mkdir(dir);
            const file = await fs.promises.open(path.join(dir, 'dumps.json'), 'wx+', 0o600);
            try {
                await file.writeFile('[]');
                const meta = {
                    sessionId, scriptId, gameId, hash: vm.hash, pid: vm.process.pid,
                    realm: vm.client.type, server: vm.client.server, purpose,
                    protocolVersion: protocolStatus?.runtimeVersion || null,
                    mappingVersion: protocolStatus?.mappingVersion || null,
                    mappingStatus: protocolStatus?.status || null,
                    startedAt: Date.now(), status: 'recording'
                };
                await fs.promises.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(meta, null, 2), { flag: 'wx', mode: 0o600 });
                const session = new DumpSession(meta, vm, container, dir, file);
                active.set(sessionId, session);
                return session;
            } catch (error) { await file.close(); throw error; }
        } finally {
            startingIds.delete(sessionId);
            pending.delete(scriptId);
        }
    }
    async function get(sessionId) {
        const dir = location(sessionId);
        const session = active.get(sessionId);
        if (session) return { dir, session, meta: session.meta };
        let meta;
        try { meta = JSON.parse(await fs.promises.readFile(path.join(dir, 'manifest.json'), 'utf8')); }
        catch (error) { if (error.code === 'ENOENT') throw new Error(`Recording session '${sessionId}' was not found.`); throw error; }
        if (meta.status === 'recording') meta.status = 'interrupted';
        return { dir, session: null, meta };
    }
    async function query(sessionId, options = {}) {
        const { dir, session, meta } = await get(sessionId);
        const file = path.join(dir, 'dumps.json');
        let closingBracketOffset;
        if (session && !session.closePromise) closingBracketOffset = await session.flush();
        else {
            if (session?.closePromise) await session.closePromise;
            const handle = await fs.promises.open(file, 'r');
            try {
                closingBracketOffset = (await handle.stat()).size - 1;
                if (closingBracketOffset < 1) throw new Error('Packet dump is incomplete or corrupt.');
                const closing = Buffer.alloc(1);
                const read = await handle.read(closing, 0, 1, closingBracketOffset);
                if (read.bytesRead !== 1 || closing[0] !== 0x5d) throw new Error('Packet dump is incomplete or corrupt: missing closing bracket.');
            } finally { await handle.close(); }
        }
        if (closingBracketOffset < 1) throw new Error('Packet dump is incomplete or corrupt.');
        const result = await queryFile(file, closingBracketOffset, options);
        return { sessionId, status: meta.status, ...result };
    }
    async function list() {
        let entries;
        try { entries = await fs.promises.readdir(root, { withFileTypes: true }); }
        catch (error) { if (error.code === 'ENOENT') return []; throw error; }
        const result = [];
        for (const entry of entries) {
            if (!entry.isDirectory() || !SESSION_ID.test(entry.name)) continue;
            try {
                const item = await get(entry.name);
                result.push({ ...item.meta, ...(item.session ? { packetCount: item.session.persisted, pendingPackets: item.session.accepted - item.session.persisted } : {}), dumpPath: path.join(item.dir, 'dumps.json') });
            }
            catch (error) { result.push({ sessionId: entry.name, status: 'error', error: error.message }); }
        }
        return result;
    }
    async function closeAll() { await Promise.allSettled([...active.values()].map(session => session.close('stopped'))); }
    return { start, get, query, list, closeAll, root };
}

module.exports = { createDumpStore, capturePacket, defaultRoot };
