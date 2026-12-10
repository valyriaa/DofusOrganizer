

module.exports = (gameId) => `
const mod = Module.load(IN_PROCESS_DLL_PATH);

const StartInitPtr = mod.getExportByName("Init");
const IsReadyPtr = mod.getExportByName("IsReady");
const GetFramePtr = mod.getExportByName("GetFrame");
const FreeFrameBufferPtr = mod.getExportByName("FreeFrameBuffer");
const HideWindowPtr = mod.getExportByName("HideTargetWindow");
const ShowWindowPtr = mod.getExportByName("ShowTargetWindow");
const ClickWindowAtPtr = mod.getExportByName("ClickWindowAt");
const ClickRawWindowAtPtr = mod.getExportByName("ClickRawWindowAt");
const TypeWindowPtr = mod.getExportByName("TypeWindow");
const ResizeWindowPtr = mod.getExportByName("ResizeWindow");
const CloseWindowPtr = mod.getExportByName("CloseTargetWindow");
const InitIl2cppPtr = mod.getExportByName("il2cpp_create_methods_hook");
const HookProtoBuffParserPtr = mod.getExportByName("il2cpp_hook_protobuff_parser");
const ExportProtoBuffPtr = mod.getExportByName("il2cpp_export_protobuff_messages");
const LocateAuthMessagePtr = mod.getExportByName("il2cpp_locate_auth_packet");
const LocateWrapperMessagePtr = mod.getExportByName("il2cpp_locate_wrapper_packet");

const Init = new NativeFunction(StartInitPtr, 'int', ["int", "pointer", "pointer", "pointer", "pointer", "pointer"]);
const IsReady = new NativeFunction(IsReadyPtr, 'bool', []);
const FreeFrameBuffer = new NativeFunction(FreeFrameBufferPtr, 'void', ["pointer"]);
const ShowWindow = new NativeFunction(ShowWindowPtr, 'void', []);
const ClickWindowAt = new NativeFunction(ClickWindowAtPtr, 'void', ['int', 'int']);
const ClickRawWindowAt = new NativeFunction(ClickRawWindowAtPtr, 'void', ['int', 'int', 'int']);
const TypeWindow = new NativeFunction(TypeWindowPtr, 'void', ['pointer']);
const HideWindow = new NativeFunction(HideWindowPtr, 'void', []);
const GetFrame = new NativeFunction(GetFramePtr, 'bool', ['pointer', 'pointer', 'pointer', 'pointer', 'pointer']);
const ResizeWindow = new NativeFunction(ResizeWindowPtr, 'void', ['int', 'int']);
const CloseWindow = new NativeFunction(CloseWindowPtr, 'void', []);
const InitIl2cpp = new NativeFunction(InitIl2cppPtr, 'int', ['pointer', 'pointer', 'pointer']);
const HookProtoBuffParser = new NativeFunction(HookProtoBuffParserPtr, 'int', []);
const ExportProtoBuff = new NativeFunction(ExportProtoBuffPtr, 'int', ['pointer', 'pointer']);
const LocateAuthMessage = new NativeFunction(LocateAuthMessagePtr, 'int', ['pointer']);
const LocateWrapperMessage = new NativeFunction(LocateWrapperMessagePtr, 'int', ['pointer']);

// Keep older native DLLs usable for the existing hook when the bridge is absent.
const bridgeVersionPtr = mod.findExportByName('organizer_il2cpp_bridge_version');
const bridgeQueryPtr = mod.findExportByName('organizer_il2cpp_query');
const bridgeFreePtr = mod.findExportByName('organizer_il2cpp_free');
const bridgeVersion = bridgeVersionPtr && new NativeFunction(bridgeVersionPtr, 'uint', []);
const bridgeQuery = bridgeQueryPtr && new NativeFunction(bridgeQueryPtr, 'int', ['pointer', 'pointer', 'pointer', 'pointer', 'pointer', 'uint', 'uint', 'pointer', 'pointer']);
const bridgeFree = bridgeFreePtr && new NativeFunction(bridgeFreePtr, 'void', ['pointer']);

function queryIl2cpp(request) {
    if (!bridgeVersion || !bridgeQuery || !bridgeFree || bridgeVersion() !== 1) {
        return { error: { code: 'IL2CPP_BRIDGE_UNAVAILABLE', message: 'The native IL2CPP bridge is unavailable or incompatible; rebuild in-process.dll.' } };
    }
    const string = value => value == null ? ptr(0) : Memory.allocUtf8String(value);
    const output = Memory.alloc(Process.pointerSize);
    const size = Memory.alloc(Process.pointerSize);
    output.writePointer(ptr(0));
    const status = bridgeQuery(string(request.operation), string(request.assembly), string(request.namespace), string(request.name), string(request.filter), request.offset, request.limit, output, size);
    const data = output.readPointer();
    if (data.isNull()) return { error: { code: 'IL2CPP_BRIDGE_FAILED', message: 'The native IL2CPP bridge could not allocate a response.' } };
    try {
        const parsed = JSON.parse(data.readUtf8String());
        return status === 0 ? { data: parsed } : { error: parsed };
    } finally {
        bridgeFree(data);
    }
}

const sizePtr = Memory.alloc(4);
const wPtr = Memory.alloc(4);
const hPtr = Memory.alloc(4);
const pPtr = Memory.alloc(4);
const pBuffer = Memory.alloc(Process.pointerSize);
const events = [];

function getFrameScreenshot() {
    try {
        const ok = GetFrame(pBuffer, sizePtr, wPtr, hPtr, pPtr);

        if (!ok) {
            return { error: new Error("failed to get frame.") };
        }

        const realBufferPtr = pBuffer.readPointer();
        const size = sizePtr.readU32();
        const w = wPtr.readU32();
        const h = hPtr.readU32();
        const p = pPtr.readU32();

        const jsBuffer = realBufferPtr.readByteArray(size);

        FreeFrameBuffer(realBufferPtr);

        return {
            type: "frame",
            width: w,
            height: h,
            pitch: p,
            size: size,
            jsBuffer
        };
    }
    catch (error) {
        return { error };
    }
}

function parseEventMessage(type, msg, wParam, lParam) {
    if (type == "mouse") {
        let x = lParam & 0xFFFF;
        let y = (lParam >> 16) & 0xFFFF;

        // const ptPtr = Memory.alloc(8);
        // ptPtr.add(0).writeS32(x);
        // ptPtr.add(4).writeS32(y);
        // NativeClientToScreen(ptPtr);
        // x = ptPtr.add(0).readS32();
        // y = ptPtr.add(4).readS32();

        switch (msg) {
            case 0x201:
                return { type: "mousedown", button: "left", x, y };
            case 0x202:
                return { type: "mouseup", button: "left", x, y };
            case 0x200:
                return { type: "mousemove", x, y };
            case 0x204:
                return { type: "mousedown", button: "right", x, y };
            case 0x205:
                return { type: "mouseup", button: "right", x, y };
            default:
                return null;
        }
    }
    else if (type == "keyboard") {
        const vk = wParam;
        switch (msg) {
            // case 0x100:
            //     return { type: "keydown", keyCode: vk, char: String.fromCharCode(vk) };
            case 0x101:
                return { type: "keyup", keyCode: vk, char: String.fromCharCode(vk) };
            case 0x102:
                return { type: "char", char: String.fromCharCode(vk) };
            default:
                return null;
        }
    }
    return null;
}

function parseEnvBlock(ptr, size) {
    const buf = ptr.readByteArray(size);
    const data = new Uint16Array(buf);

    let current = "";
    const env = {};

    for (let i = 0; i < data.length; i++) {
        const ch = data[i];

        if (ch === 0) {
            if (current.length === 0)
                break

            const eq = current.indexOf('=');
            if (eq > 0) {
                const key = current.slice(0, eq);
                const val = current.slice(eq + 1);
                env[key] = val;
            }
            current = "";
        } else {
            current += String.fromCharCode(ch);
        }
    }

    return env;
}

const onReady = new NativeCallback(
    (envPtr, size) => {
        if (!isReady) {
            isReady = true;
            env = parseEnvBlock(envPtr, size);
            send({ type: "ready", env });
        }
    },
    'void',
    ['pointer', 'uint64']
);

const onVisibility = new NativeCallback(
    (isVisible) => send({ type: "visibility", isVisible }),
    'void',
    ['int']
);

function normalizeHost(h) {
  return h.trim().toLowerCase().replace('::ffff:', '');
}

const onResolve = new NativeCallback(
  (hostPtr, outHost, outSize) => {
    const host = normalizeHost(hostPtr.readCString());
    try {
      if (DNS_OVERRIDE_LIST[host] !== undefined) {

        const newHost = DNS_OVERRIDE_LIST[host];

        const finalHost =
          newHost.length >= outSize
            ? newHost.substring(0, outSize - 1)
            : newHost;

        outHost.writeUtf8String(finalHost);
        
        send({
          type: "dns",
          data: {
            from: host,
            to: finalHost,
            newHost,
            outSize
          }
        });

        return 0;
      }

    } catch (err) {
      console.log("DNS override error:", err);
    }
    return 1; 
  },
  'bool',
  ['pointer', 'pointer', 'int']
);


const onConnect = new NativeCallback(
  (hostPtr, port, outHost, outSize, outPort) => {

    const host = normalizeHost(hostPtr.readCString());

    try {
      const key = host + ":" + port;
      if (NET_OVERRIDE_LIST[key] !== undefined) {
          const newHost = "127.0.0.1";
          const newPort = NET_OVERRIDE_LIST[key].port;

          outHost.writeUtf8String(newHost);
          outPort.writeInt(newPort);

          send ( { type: "connect", data: { host: newHost, port: newPort } } )

          return 1;
      }
    } 
    catch(err) {
      console.log("error overriding host: " + host + ", port: " + port);
      console.log(err)
    }

    send ( { type: "connect", data: { host: "extern-" + host, port } } )

    return 0;
  },
  'bool',
  ['pointer', 'int', 'pointer', 'int', 'pointer']
);


const onInput = new NativeCallback(
    (msg, wParam, lParam) => {
        try {
          let event = parseEventMessage('mouse', msg, wParam, lParam);
          if (!event) {
              event = parseEventMessage('keyboard', msg, wParam, lParam);
              if(!event) return;
              currentText += event.char || '';
              typingTmx && clearTimeout(typingTmx);
              typingTmx = setTimeout(() => {
                  let newEv = { ...event, type: "type", text: currentText };
                  send({ type: "input_event", event: newEv });
                  currentText = "";
                  typingTmx = undefined;
              }, 1000);
              return;
           }
           send({ type: "input_event", event });
        }
        catch(error) {
          console.log(error);
        }
    },
    'void',
    ['int', 'int', 'int']
);

function sendNewFrame() {
    if (!isReady) return;
    const { error, jsBuffer, width, height } = getFrameScreenshot();
    if (error) {
        return;
    }
    return send({ type: "frame", width, height }, jsBuffer);
}

function processMessage(msg) {
    const { id, action, params } = msg.payload || {};
    let result = { id };
    try {
        switch (action) {
            case "frame_enable":
                if (!params[0]) {
                    frameRecordInterv && clearInterval(frameRecordInterv);
                    return; 
                }
                frameRecordInterv = setInterval(sendNewFrame, 1500);
                break;
            case "show_window":
                ShowWindow();
                break
            case "hide_window":
                HideWindow();
                break;
            case "is_ready":
                result.data = IsReady();
                break;
            case "click_window":
                ClickWindowAt(...params);
                break;
            case "raw_click_window":
                ClickRawWindowAt(...params);
                break;
            case "type_window":
                const textPtr = Memory.allocUtf16String(params[0]);
                TypeWindow(textPtr);
                break;
            case "resize":
                ResizeWindow(...params);
                break;
            case "frame_screen":
                const { error, jsBuffer, ...metadata } = getFrameScreenshot();
                result.ok = !error;
                result.error = error;
                result.buffer = jsBuffer;
                result.data = metadata;
                break;

            case "enableFrame":
                if (!params[0]) {
                    frameRecordInterv && clearInterval(frameRecordInterv);
                }
                else {
                    frameRecordInterv = setInterval(sendNewFrame, params[1] || (1500));
                }
                break;

            case "close_window":
                CloseWindow();
                break;

            case "export_proto":
                debugMessage("running protobuff export : " + params[0])
                initil2cppProtoBuffExport(...params);
                break;
            case "il2cpp_query": {
                const response = queryIl2cpp(params[0]);
                if (response.error) {
                    result.ok = false;
                    result.error = response.error;
                } else result.data = response.data;
                break;
            }
            default:
                break;
        }

        if (result.ok == undefined) {
            result.ok = true;
        }
    }
    catch (error) {
        result.ok = false;
        result.error = error.message;
        console.log(error)
    }
    let buffer = result.buffer;
    delete result.buffer;
    send(result, buffer);
    recv('request', processMessage);
}

let typingTmx,
    isReady = false,
    env,
    currentText = '',
    frameRecordInterv;

function debugMessage(msg) {
    send({ type: "log",msg });
}

function getModuleExportByName(name, nameId) {
    const mods = Process.enumerateModules();
    const target = mods.filter(e => e.name == name)[0];
    if (!target) {
        return;
    }
    return target.findExportByName(nameId);
}

function initil2cppHooks(namespace, className, methodName) {
    const interval = setInterval(() => {
       if (getModuleExportByName("GameAssembly.dll", "il2cpp_domain_get")) {
          clearInterval(interval);
          debugMessage('GameAssembly loaded.');
          setTimeout(() => {
            try {
                const prefix = Memory.allocUtf8String(namespace);
                const targetClassName = Memory.allocUtf8String(className);
                const targetMethodName = Memory.allocUtf8String(methodName);

                InitIl2cpp(prefix, targetClassName, targetMethodName);
            }
            catch (err) {
               debugMessage('Error calling initil2cppHooks: ' + err.message + " " + err.stack);
            }
            debugMessage('Il2cpp initialized...');
           }, 1.5 * 1000);
          return;
        }
    },50);
}

function initil2cppParserHook() {
    const interval = setInterval(() => {
       if (getModuleExportByName("GameAssembly.dll", "il2cpp_domain_get")) {
          clearInterval(interval);
          debugMessage('GameAssembly loaded.');
          setTimeout(() => {
            try {
                const status = HookProtoBuffParser();
                debugMessage('Il2cpp HookProtoBuffParser status : ' + status);
            }
            catch (err) {
               debugMessage('Error calling initil2cppHooks: ' + err.message + " " + err.stack);
            }
            debugMessage('Il2cpp initialized...');
           }, 1.5 * 1000);
          return;
        }
    },50);
}

function initil2cppProtoBuffExport(assembly_prefix = "Ankama.Dofus.Protocol") {
    const interval = setInterval(() => {
       if (getModuleExportByName("GameAssembly.dll", "il2cpp_domain_get")) {
          clearInterval(interval);
          debugMessage('GameAssembly loaded.');
          setTimeout(() => {
            try {
                const outJson = Memory.alloc(5 * 1024 * 1024);
                const packetName = Memory.alloc(5 * 512);
                const wrapperName = Memory.alloc(5 * 512);

                let packet_status, wrapper_status, status = ExportProtoBuff(Memory.allocUtf8String(assembly_prefix), outJson);

                var json = null, auth_wrapper, world_wrapper;

                if (status == 0) {
                    json = outJson.readUtf8String();
                    packet_status = LocateAuthMessage(packetName);
                    wrapper_status = LocateWrapperMessage(wrapperName);

                    if (packet_status == 0) {
                        auth_wrapper = packetName.readUtf8String()
                    }
                    if (wrapper_status == 0) {
                        world_wrapper = wrapperName.readUtf8String()
                    }
                }

                send({ type: "export_proto", status, packet_status, json, auth_wrapper, wrapper_status, world_wrapper })
            }
            catch (err) {
               debugMessage('Error calling initil2cppHooks: ' + err.message + " " + err.stack);
            }
            debugMessage('Il2cpp initialized...');
           }, 5 * 1000);
          return;
        }
    },50);
}

try {
   Init(
       ${gameId},
       ptr(onReady),
       ptr(onInput),
       ptr(onVisibility),
       ptr(onConnect),
       ptr(onResolve)
    );
    recv('request', processMessage);
} 
catch(error) {
   console.error(error);
}
`;
