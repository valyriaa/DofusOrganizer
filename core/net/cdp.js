const http = require('http');
const net = require('net');
const { URL } = require('url');
const crypto = require('crypto');
const EventEmitter = require('events').EventEmitter;

function httpGetJson(port, path) {
    const options = { hostname: '127.0.0.1', port: port, path, method: 'GET' };
    return new Promise((resolve, reject) => {
        const req = http.request(options, res => {
            let raw = '';
            res.setEncoding('utf8');
            res.on('data', d => raw += d);
            res.on('end', () => {
                if (res.statusCode < 200 || res.statusCode >= 300) {
                    return reject(new Error('HTTP status ' + res.statusCode));
                }
                try {
                    const j = JSON.parse(raw);
                    resolve(j);
                } catch (e) {
                    reject(new Error('Failed to parse JSON from ' + path + ': ' + e.message));
                }
            });
        });
        req.on('error', reject);
        req.end();
    });
}

function connectWebSocket(wsUrl) {
    return new Promise((resolve, reject) => {
        let u;
        try { u = new URL(wsUrl); } catch (e) { return reject(e); }
        const isSecure = u.protocol === 'wss:';
        const host = u.hostname || '127.0.0.1';
        const wsPort = u.port ? parseInt(u.port, 10) : (isSecure ? 443 : 80);
        const path = u.pathname + (u.search || '');

        if (isSecure) return reject(new Error('wss:// not supported by this minimal client'));

        const key = crypto.randomBytes(16).toString('base64');
        const headers =
            `GET ${path} HTTP/1.1\r\n` +
            `Host: ${host}:${wsPort}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`;

        const socket = net.connect(wsPort, host, () => socket.write(headers));
        socket.setNoDelay(true);

        let handshakeDone = false;
        let isDestroyedFlag = false;
        let buffered = Buffer.alloc(0);

        const messageListeners = [];
        const closeListeners = [];
        const errorListeners = [];

        function sendJson(obj) {
            const text = JSON.stringify(obj);
            const frame = buildClientFrame(Buffer.from(text, 'utf8'));
            socket.write(frame);
        }

        function isDestroyed() {
            return isDestroyedFlag;
        }

        function destroy() {
            socket.destroy();
            isDestroyedFlag = true;
        }

        socket.on('error', err => {
            if (!handshakeDone) reject(err);
            else errorListeners.forEach(fn => fn(err));
        });

        socket.on('close', () => {
            if (!handshakeDone) reject(new Error('WebSocket closed before handshake'));
            else closeListeners.forEach(fn => fn());
            isDestroyedFlag = true;
        });

        socket.on('data', chunk => {
            if (!handshakeDone) {
                buffered = Buffer.concat([buffered, chunk]);
                const s = buffered.toString('utf8');
                const headerEndIdx = s.indexOf('\r\n\r\n');
                if (headerEndIdx !== -1) {
                    const lines = s.split('\r\n');
                    const statusLine = lines[0] || '';
                    if (!statusLine.includes('101')) {
                        socket.end();
                        return reject(new Error('WebSocket handshake failed. Status: ' + statusLine));
                    }
                    handshakeDone = true;
                    const headerEnd = headerEndIdx + 4;
                    const remaining = buffered.slice(headerEnd);
                    buffered = Buffer.alloc(0);
                    if (remaining.length > 0) handleFrameBytes(remaining);
                    resolve({
                        sendJson,
                        destroy,
                        isDestroyed,
                        onMessage: fn => messageListeners.push(fn),
                        onClose: fn => closeListeners.push(fn),
                        onError: fn => errorListeners.push(fn)
                    });
                }
            } else {
                handleFrameBytes(chunk);
            }
        });

        let frameBuf = Buffer.alloc(0);
        let messageBuf = Buffer.alloc(0);

        function handleFrameBytes(bytes) {
            frameBuf = Buffer.concat([frameBuf, bytes]);
            while (true) {
                if (frameBuf.length < 2) return;
                const fin = (frameBuf[0] & 0x80) !== 0;
                const opcode = frameBuf[0] & 0x0f;
                const masked = (frameBuf[1] & 0x80) !== 0;
                let payloadLen = frameBuf[1] & 0x7f;
                let offset = 2;

                if (payloadLen === 126) {
                    if (frameBuf.length < offset + 2) return;
                    payloadLen = frameBuf.readUInt16BE(offset);
                    offset += 2;
                } else if (payloadLen === 127) {
                    if (frameBuf.length < offset + 8) return;
                    const high = frameBuf.readUInt32BE(offset);
                    const low = frameBuf.readUInt32BE(offset + 4);
                    payloadLen = high * 2 ** 32 + low;
                    offset += 8;
                }

                let mask;
                if (masked) {
                    if (frameBuf.length < offset + 4) return;
                    mask = frameBuf.slice(offset, offset + 4);
                    offset += 4;
                }

                if (frameBuf.length < offset + payloadLen) return;
                const payload = frameBuf.slice(offset, offset + payloadLen);
                frameBuf = frameBuf.slice(offset + payloadLen);

                let data;
                if (masked) {
                    const unmasked = Buffer.alloc(payload.length);
                    for (let i = 0; i < payload.length; i++) unmasked[i] = payload[i] ^ mask[i % 4];
                    data = unmasked;
                } else {
                    data = payload;
                }

                if (opcode === 0x1 || opcode === 0x0) {
                    messageBuf = Buffer.concat([messageBuf, data]);
                    if (fin) {
                        try {
                            const txt = messageBuf.toString('utf8');
                            messageListeners.forEach(fn => { try { fn(txt); } catch (e) { } });
                        } catch (e) { }
                        messageBuf = Buffer.alloc(0);
                    }
                } else if (opcode === 0x8) {
                    socket.end();
                }
            }
        }

        function buildClientFrame(payloadBuf) {
            const payloadLen = payloadBuf.length;
            let head;
            if (payloadLen < 126) head = Buffer.alloc(2);
            else if (payloadLen < 65536) head = Buffer.alloc(4);
            else head = Buffer.alloc(10);

            head[0] = 0x80 | 0x1;

            if (payloadLen < 126) {
                head[1] = 0x80 | payloadLen;
            } else if (payloadLen < 65536) {
                head[1] = 0x80 | 126;
                head.writeUInt16BE(payloadLen, 2);
            } else {
                head[1] = 0x80 | 127;
                const high = Math.floor(payloadLen / 2 ** 32);
                const low = payloadLen >>> 0;
                head.writeUInt32BE(high, 2);
                head.writeUInt32BE(low, 6);
            }

            const mask = crypto.randomBytes(4);
            const masked = Buffer.alloc(payloadBuf.length);
            for (let i = 0; i < payloadBuf.length; i++) masked[i] = payloadBuf[i] ^ mask[i % 4];
            return Buffer.concat([head, mask, masked]);
        }
    });
}

module.exports = class CdpInstance extends EventEmitter {
    #requests = new Map();
    #completedRequests = [];
    #pending = new Map();
    #connection = null;
    #readyPromise = null;
    #isReady = false;
    #hasDisconnected = false;
    #lastRequest = null;
    #nextId = 1;
    #port;
    #initScript;
    #listenNetwork;

    constructor(port, initScript, listenNetwork = false) {
        super();
        this.#port = port;
        this.#initScript = initScript;
        this.#listenNetwork = listenNetwork;
    }

    get lastRequest() {
        return this.#lastRequest;
    }

    get requests() {
        return this.#completedRequests;
    }

    async waitReady() {
        if (this.#readyPromise) {
            return this.#readyPromise;
        }

        if (this.#isReady && this.#connection && !this.#connection.isDestroyed()) {
            return;
        }

        this.#readyPromise = this.#connect();
        try {
            await this.#readyPromise;
        } finally {
            this.#readyPromise = null;
        }
    }

    async #connect() {

        const maxWaitMs = 30 * 1000;
        const intervalMs = 100;
        const start = Date.now();
        let ready = false;

        while (Date.now() - start < maxWaitMs) {
            try {
                await httpGetJson(this.#port, '/json');
                ready = true;
                break;
            } catch (_) {
                await new Promise(r => setTimeout(r, intervalMs));
            }
        }

        if (!ready) {
            throw new Error(`Port ${this.#port} not responding after 30 seconds`);
        }

        let wsUrl = null;
        let attempts = 3;
        while (attempts > 0 && !wsUrl) {
            try {
                const targets = await httpGetJson(this.#port, '/json');
                const validTarget = targets.find(t => t.webSocketDebuggerUrl);
                if (validTarget) {
                    wsUrl = validTarget.webSocketDebuggerUrl;
                }
            } catch (e) {
                attempts--;
                if (attempts === 0) throw e;
                await new Promise(r => setTimeout(r, 50));
            }
        }

        if (!wsUrl) {
            throw new Error('No valid WebSocket target found via DevTools endpoint.');
        }

        this.#connection = await connectWebSocket(wsUrl);
        this.#hasDisconnected = false;

        this.#connection.onError((err) => {
            this.emit('error', err);
            this.destroy();
        });

        this.#connection.onClose(() => {
            this.#isReady = false;
            this.destroy();
        });

        this.#connection.onMessage(txt => this.process(txt));

        await this.send({ method: 'Page.enable' });
        await this.send({ method: 'Runtime.enable' });
        await this.send({ method: 'Runtime.addBinding', params: { name: '__cdpNotify' } });

        if (this.#listenNetwork) {
            await this.send({ method: 'Network.enable' });
            await this.send({
                method: 'Fetch.enable',
                params: { patterns: [{ requestStage: 'Request' }] }
            });
        }

        if (this.#initScript) {
            await this.send({ method: 'Runtime.evaluate', params: { expression: this.#initScript } });
        }

        this.#isReady = true;
    }

    send(obj) {
        if (!this.#connection) {
            return Promise.reject(new Error('CDP Session connection not initialized. Run waitReady() first.'));
        }
        const id = this.#nextId++;
        obj.id = id;
        return new Promise((resolve, reject) => {
            this.#pending.set(id, { resolve, reject });
            try {
                this.#connection.sendJson(obj);
            } catch (e) {
                this.#pending.delete(id);
                reject(e);
            }
        });
    }

    async evaluate(predicate, ...args) {
        let expression;

        if (typeof predicate === 'function') {
            const serializedArgs = args.map(arg => JSON.stringify(arg)).join(', ');
            expression = `(${predicate.toString()})(${serializedArgs})`;
        } else {
            expression = String(predicate);
        }

        const response = await this.send({
            method: 'Runtime.evaluate',
            params: {
                expression,
                awaitPromise: true,
                returnByValue: true
            }
        });

        if (response.exceptionDetails) {
            const errDescription = response.exceptionDetails.exception?.description || response.exceptionDetails.text;
            throw new Error(`Evaluation failed: ${errDescription}`);
        }

        return response.result?.value;
    }

    process(txt) {
        let obj;
        try {
            obj = JSON.parse(txt);
        } catch (e) {
            console.error(e)
            return;
        }

        if (obj.id) {
            const p = this.#pending.get(obj.id);
            if (p) {
                this.#pending.delete(obj.id);
                if (obj.error) p.reject(new Error(JSON.stringify(obj.error)));
                else p.resolve(obj.result);
            }
            return;
        }

        if (obj.method === 'Runtime.bindingCalled' && obj.params && obj.params.name === '__cdpNotify') {
            try {
                const payload = JSON.parse(obj.params.payload);
                this.emit("message", payload);
            } catch (e) { }
            return;
        }

        if (obj.method === 'Fetch.requestPaused' && obj.params) {
            const p = obj.params;
            const url = p.request && p.request.url;
            const reqId = p.requestId;

            this.send({
                method: 'Fetch.continueRequest',
                params: { requestId: reqId }
            }).catch(() => { });

            return;
        }

        if (obj.method === 'Network.requestWillBeSent' && obj.params) {
            const p = obj.params;
            const r = {
                type: 'request',
                requestId: p.requestId,
                url: p.request && p.request.url,
                method: p.request && p.request.method,
                headers: p.request && p.request.headers,
                postData: p.request && p.request.postData
            };

            this.#requests.set(p.requestId, r);
            this.#lastRequest = r;
            this.emit('request', r);

        } else if (obj.method === 'Network.responseReceived' && obj.params) {
            const p = obj.params;
            const resourceType = p.type;
            const url = p.response?.url;

            const meta = {
                type: 'response',
                requestId: p.requestId,
                url: url,
                status: p.response && p.response.status,
                headers: p.response && p.response.headers
            };

            this.send({ method: 'Network.getResponseBody', params: { requestId: p.requestId } })
                .then(bodyRes => {
                    if (bodyRes && typeof bodyRes === 'object') {
                        meta.body = bodyRes.body;
                        meta.base64Encoded = !!bodyRes.base64Encoded;

                    } else {
                        meta.body = null;
                        meta.base64Encoded = false;
                    }
                    this.#finalizeRequestMeta(p.requestId, meta);
                })
                .catch(err => {
                    meta.body = null;
                    meta.error = String(err && err.message ? err.message : err);
                    this.#finalizeRequestMeta(p.requestId, meta);
                });
        }
    }

    #finalizeRequestMeta(requestId, responseMeta) {
        if (!this.#requests.has(requestId)) return;
        const request = this.#requests.get(requestId);

        const structuredTransaction = { request, response: responseMeta };
        this.#completedRequests.push(structuredTransaction);

        this.#requests.delete(requestId);

        this.emit('response', responseMeta);
        this.emit('transaction', structuredTransaction);
    }

    destroy() {
        this.#isReady = false;
        if (this.#hasDisconnected) return;
        this.#hasDisconnected = true;

        const conn = this.#connection;
        this.#connection = null;

        if (conn && typeof conn.destroy === 'function') {
            conn.destroy();
        }

        const error = new Error('CDP instance was destroyed or connection was suddenly closed');
        for (const p of this.#pending.values()) {
            p.reject(error);
        }

        this.#requests.clear();
        this.#pending.clear();
        this.emit('disconnect');
    }

    isDestroyed() {
        return this.#hasDisconnected || !this.#connection || this.#connection.isDestroyed();
    }
}