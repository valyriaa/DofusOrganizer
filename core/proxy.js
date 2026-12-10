const net = require("net");
const events = require("events");
const { SocksClient } = require('socks');
const proc = require('child_process');

async function getClientPidByRemotePort(remotePort, localPort) {
    const isWin = process.platform === 'win32';
    const checkOS = () => {
        if (isWin) {
            try {
                const stdout = proc.execSync('netstat -ano', { encoding: 'utf8', maxBuffer: 52428800 });
                const lines = stdout.split('\n');

                for (const line of lines) {
                    if (!line.includes('ESTABLISHED')) continue;

                    const parts = line.trim().split(/\s+/);
                    if (parts.length < 5) continue;

                    const netLocalAddr = parts[1];
                    const netForeignAddr = parts[2];
                    const pid = parseInt(parts[parts.length - 1], 10);
                    if (netLocalAddr.endsWith(`:${remotePort}`) && netForeignAddr.endsWith(`:${localPort}`)) {
                        if (pid !== process.pid) return pid;
                    }
                }
            } catch (e) {
                console.error(e)
            }
        } else {
            try {
                const stdout = proc.execSync(`lsof -i :${remotePort} -t`, { encoding: 'utf8' });
                const pids = stdout.trim().split('\n').map(p => parseInt(p, 10)).filter(Boolean);

                const clientPid = pids.find(pid => pid !== process.pid);
                if (clientPid) return clientPid;
            } catch (e) { console.error(e) }
        }
        return null;
    };

    for (let i = 0; i < 10; i++) {
        const pid = checkOS();
        if (pid) return pid;

        await new Promise(resolve => setTimeout(resolve, 50));
    }

    return null;
}

class GameProcessNetClient extends events.EventEmitter {

    #options;
    #clientSocket;
    #targetSocket;
    #pid;
    #_onClientData;
    #_onTargetData;

    #isReadyOnly = false;

    constructor(options, clientSocket, targetSocket, identify = false, isReadyOnly = false) {
        super();

        this.#options = options;
        this.#pid = options.pid;
        this.#clientSocket = clientSocket;
        this.#targetSocket = targetSocket;
        this.#bind();

        this.__identification = identify;
        this.#isReadyOnly = isReadyOnly;

        if (this.pid) {
            this.pre__identification = true;
            this.emit('identified');
            this.#options.callbacks?.onClient?.(this, this.#options);
        }
    }

    get readonly() {
        return this.#isReadyOnly;
    }

    get pid() {
        return this.#pid;
    }

    get options() {
        return this.#options;
    }

    get connected() {
        return this.#clientSocket?.readyState === "open" &&
            this.#targetSocket?.readyState === "open";
    }

    set onClientData(value) {
        this.#_onClientData = value;
    }

    set onTargetData(value) {
        this.#_onTargetData = value;
    }

    waitReady() {
        if (this.pid) {
            return Promise.resolve();
        }
        console.log('waiting pid...')
        return new Promise((resolve, reject) => {
            const failed = () => {
                this.off('identified', success);
                reject(new Error(`client closed before identity packet.`));
            };
            const success = () => {
                this.off('close', failed);
                resolve();
            }
            this.once('identified', success);
            this.once('close', failed);
        });
    }

    sendToTarget(data, timeout = 5000) {
        return this.#write(this.#targetSocket, data, timeout);
    }

    sendToClient(data, timeout = 5000) {
        return this.#write(this.#clientSocket, data, timeout);
    }

    close() {
        console.info(`closing process proxy instance...`);
        this.#clientSocket?.destroy();
        this.#targetSocket?.destroy();
        this.emit("close");
    }

    #bind() {
        this.#clientSocket.on("data", this.#onClientData.bind(this));
        this.#targetSocket.on("data", this.#onTargetData.bind(this));

        const onClientError = (err) => {
            console.warn('net client error: ', err);
            return closeFromClient(err);
        }
        const onTargetError = (err) => {
            console.warn('net target error: ', err);
            return closeFromTarget(err);
        }

        const closeAll = (error, from = "client") => {
            this.#clientSocket.off("error", onClientError);
            this.#clientSocket.off("close", closeFromClient);
            this.#targetSocket.off("error", onTargetError);
            this.#targetSocket.off("close", closeFromTarget);
            this.#clientSocket?.destroy();
            this.#targetSocket?.destroy();
            this.emit("close", { from, error });
        };

        const closeFromClient = (err) => closeAll(err, "client");
        const closeFromTarget = (err) => closeAll(err, "target");

        this.#clientSocket.on("error", onClientError);
        this.#clientSocket.on("close", closeFromClient);
        this.#targetSocket.on("error", onTargetError);
        this.#targetSocket.on("close", closeFromTarget);
    }

    #onClientData(data) {

        if (!this.__identification) {
            data = this.#processIdentificationPacket(data);
        }

        let out = data;

        if (this.#_onClientData) {
            out = this.#_onClientData(data, this) || data;
        }

        if (this.#targetSocket?.writable) {
            this.#targetSocket.write(out);
        }
    }

    #onTargetData(data) {
        let out = data;

        if (this.#_onTargetData) {
            out = this.#_onTargetData(data, this) || data;
        }

        if (this.#clientSocket?.writable) {
            this.#clientSocket.write(out);
        }
    }


    #processIdentificationPacket(data) {
        this.__idBuffer = this.__idBuffer
            ? Buffer.concat([this.__idBuffer, data])
            : data;

        const delimiterIndex = this.__idBuffer.indexOf('\r\n');

        if (delimiterIndex !== -1) {
            const packetLength = delimiterIndex + 2;
            const idPacket = this.__idBuffer.subarray(0, packetLength);
            const remainder = this.__idBuffer.subarray(packetLength);

            const headerStr = idPacket.toString('utf8');
            const match = headerStr.match(/^__ID__(-?\d+)\r\n/);

            if (match) {
                if (!this.pid && !this.#options.skipIdentity) {
                    if (!this.pre__identification) {
                        this.pre__identification = true;
                        this.#pid = Number(match[1]);
                        this.emit('identified');
                        this.#options.callbacks?.onClient?.(this, this.#options);
                    }
                }

                this.__identification = true;
                this.__idBuffer = null;

                return remainder;
            } else {
                this.emit('error', new Error('Malformed ID packet received'));
                return Buffer.alloc(0);
            }
        }
        return Buffer.alloc(0);
    }

    async #write(socket, data, timeout = 5000) {
        if (!socket || !socket.writable) {
            throw new Error("Socket not writable");
        }

        return new Promise((resolve, reject) => {
            let timer;

            const cleanup = () => {
                clearTimeout(timer);
                socket.off("drain", onDrain);
                socket.off("error", onError);
                socket.off("close", onClose);
            };

            const onDrain = () => {
                cleanup();
                resolve();
            };

            const onError = (err) => {
                cleanup();
                reject(err);
            };

            const onClose = () => {
                cleanup();
                reject(new Error("Socket closed"));
            };

            timer = setTimeout(() => {
                cleanup();
                reject(new Error("Socket write timeout"));
            }, timeout);

            const flushed = socket.write(data);

            if (flushed) {
                cleanup();
                resolve();
            } else {
                socket.once("drain", onDrain);
                socket.once("error", onError);
                socket.once("close", onClose);
            }
        });
    }
}

function createSocks5Proxy(options, callback) {
    const { listenPort, getCurrentProxy } = options;

    let clients = [];

    const settle = (data) => {
        callback?.(data);
        callback = undefined;
    };

    if (!getCurrentProxy || typeof getCurrentProxy != 'function') {
        throw new Error('getCurrentProxy must be a function')
    }

    try {
        const server = net.createServer((clientSocket) => {
            let stage = 0;
            let targetSocket = null;
            let connecting = false;

            clientSocket.on("data", async (data) => {
                try {
                    if (stage === 0) {
                        if (data.length < 2 || data[0] !== 0x05) {
                            clientSocket.end();
                            return;
                        }

                        clientSocket.write(Buffer.from([0x05, 0x00]));
                        stage = 1;
                        return;
                    }
                    if (stage === 1) {
                        if (data.length < 7 || data[0] !== 0x05 || data[1] !== 0x01) {
                            clientSocket.end();
                            return;
                        }

                        let addr;
                        let port;
                        let offset = 4;
                        let proxy;
                        const atyp = data[3];

                        if (atyp === 0x01) {
                            if (data.length < 10) return;
                            addr = `${data[4]}.${data[5]}.${data[6]}.${data[7]}`;
                            offset = 8;
                        } else if (atyp === 0x03) {
                            const len = data[4];
                            if (data.length < 5 + len + 2) return;
                            addr = data.slice(5, 5 + len).toString();
                            offset = 5 + len;
                        } else {
                            clientSocket.end();
                            return;
                        }

                        port = data.readUInt16BE(offset);

                        stage = 2;
                        connecting = true;

                        try {

                            proxy = await getCurrentProxy();

                            console.info(`[${proxy.country}.${proxy.asn}] connecting to ${addr}:${port}`)

                            const { socket } = await SocksClient.createConnection({
                                command: "connect",
                                destination: { host: addr, port },
                                proxy: {
                                    host: proxy.host || proxy.ipaddress,
                                    port: proxy.port,
                                    type: 5,
                                    userId: proxy.username,
                                    password: proxy.password
                                }
                            });

                            targetSocket = socket;
                            connecting = false;

                            clientSocket.write(Buffer.from([
                                0x05, 0x00, 0x00, 0x01,
                                0x00, 0x00, 0x00, 0x00,
                                0x00, 0x00
                            ]));

                            const client = new GameProcessNetClient(
                                { proxy },
                                clientSocket,
                                targetSocket
                            );

                            client.on("close", () => {
                                clients = clients.filter(e => e.pid !== client.pid);
                                console.info(`[-][${proxy.country}.${proxy.asn}] ${addr}:${port} disconnected.`);
                            });

                            targetSocket.on("error", () => {
                                clientSocket.destroy();
                            });

                            clients.push(client);

                            console.info(`[+][${proxy.country}.${proxy.asn}] ${addr}:${port} connected.`);

                        } catch (err) {
                            connecting = false;
                            clientSocket.write(Buffer.from([
                                0x05, 0x01, 0x00, 0x01,
                                0x00, 0x00, 0x00, 0x00,
                                0x00, 0x00
                            ]));
                            clientSocket.end();
                            if (proxy) console.info(`[${proxy.country}.${proxy.asn}] connecting to ${addr}:${port} failed: ${err.message}`)
                            else console.info(`[none] connecting to ${addr}:${port} failed: ${err.message}`);
                        }

                        return;
                    }
                    if (connecting) return;

                } catch (err) {
                    console.error("Client error:", err);
                    clientSocket.destroy();
                }
            });

            clientSocket.on("error", () => { });
            clientSocket.on("close", () => {
                if (targetSocket && targetSocket.destroy) {
                    targetSocket.destroy();
                }
            });
        });

        server.on("error", (err) => {
            console.error(err);
            settle(err);
        });

        server.listen(listenPort, () => {
            console.log(`[socks5] Listening on ${listenPort}`);
            settle();
        });

        return {
            server,
            getClients() {
                return clients;
            }
        };

    } catch (err) {
        console.error(err);
        settle(err);
    }
}

function createProxy(options, callback) {
    const {
        listenPort,
        targetHost,
        targetPort,
        proxy,
        gameId,
        hostname,
        isApiCall
    } = options;

    let clients = [];

    let settle = (data) => {
        callback?.(data);
        callback = undefined;
    }

    try {
        const server = net.createServer(async (clientSocket) => {
            let targetSocket;
            let pInstance = proxy;
            let pid =
                await getClientPidByRemotePort(clientSocket.remotePort, clientSocket.localPort);

            if (typeof proxy == 'function') {
                const usePid = pid || (await getClientPidByRemotePort(clientSocket.remotePort, clientSocket.localPort));
                pInstance = proxy({ pid: usePid, local: clientSocket.localPort, remote: clientSocket.remotePort });
                if (isApiCall && !pid) {
                    pid = usePid;
                }
            }
            try {
                if (!pInstance) {
                    targetSocket = net.createConnection(
                        {
                            host: targetHost,
                            port: targetPort,
                            // timeout: 6000,
                        }
                    );
                }
                else {
                    const { socket } = await SocksClient.createConnection({
                        command: "connect",
                        destination: { host: targetHost, port: targetPort },
                        // timeout: 6000,
                        proxy: {
                            host: pInstance.host || pInstance.ipaddress,
                            port: pInstance.port,
                            type: 5,
                            userId: pInstance.userId,
                            password: pInstance.password
                        }
                    });

                    targetSocket = socket;
                }
            }
            catch (error) {
                console.warn(`failed to connect...`);
                console.error(error);
                return;
            }

            const client = new GameProcessNetClient(
                { ...options, pid },
                clientSocket,
                targetSocket,
                isApiCall,
                isApiCall
            );

            if (pInstance && isApiCall) {
                // memory connection
            }

            client.on("close", () => {
                clients = clients.filter(e => e.pid !== client.pid);
            });

            clients.push(client);

            console.info(`[proxy] process ${pid} connected to: ${targetHost}:${targetPort} (${hostname})`)
        });

        server.on("error", (err) => {
            console.error(err)
            settle(err);
        });

        server.listen(listenPort, () => {
            console.log(
                `[net] Listening ${listenPort} -> ${targetHost}:${targetPort}`
            );
            settle();
        });

        return {
            server,
            getClients(pid) {
                return clients.filter(e => e.pid == pid);
            }
        };
    } catch (err) {
        console.error(err);
        settle(err);
    }
}

createProxy.createSocks5Proxy = createSocks5Proxy;
createProxy.GameProcessNetClient = GameProcessNetClient;

module.exports = Object.freeze(createProxy);