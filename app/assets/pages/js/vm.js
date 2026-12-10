try {
    document.querySelector('header').addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        window.isDragging = true;
        window.lastX = e.screenX;
        window.lastY = e.screenY;
    });

    window.addEventListener('mousemove', (e) => {
        e.preventDefault();
        e.stopPropagation();

        if (!window.isDragging) return;

        const dx = e.screenX - lastX;
        const dy = e.screenY - lastY;
        window.lastX = e.screenX;
        window.lastY = e.screenY;
        window.appContext.moveWindow(dx, dy);
    });

    window.addEventListener('mouseup', () => {
        window.isDragging = false;
    });

    const closeBtn = document.getElementById('closeBtn');
    const stopBtn = document.getElementById('stopBtn');

    closeBtn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        window.appContext && window.appContext.hideVmWindow();
    });

    const {
        renderScripts,
        saveScript,
        deleteVmScript,
        getVmContexts,
        runScript,
        stopScript,
        stopContexts,
        onVmOutput,
        offVmOutput,
        onVmContextPacket,
        onVmContextChange,
        offVmContextPacket,
        getSuggestionsFor,
        applySuggestionFor,
    } = window.appContext;

    let running = false;
    let currentScript = null;
    let contexts = [];
    let vmOutputHandler = null;
    let editorInstance = null;
    let currentVmMessages = [];
    let currentPacketFilter = "all";
    let selectedPacket = null;

    const runBtn = document.getElementById("runBtn");
    const closeContextsBtn = document.getElementById('closeContextsBtn');

    const editor = document.getElementById("editor");
    const consoleEl = document.getElementById("console");
    const saveBtn = document.getElementById("saveBtn");
    const clearBtn = document.getElementById("clearBtn");
    const fileList = document.getElementById("fileList");
    const buildBar = document.getElementById("buildBar");
    const buildText = document.getElementById("buildText");
    const progressBar = document.getElementById("progressBar");
    const modal = document.getElementById("modal");
    const scriptName = document.getElementById("scriptName");
    const cancelSave = document.getElementById("cancelSave");
    const confirmSave = document.getElementById("confirmSave");
    const deleteModal = document.getElementById('delete-modal');
    const deleteScriptName = document.getElementById('delete-scriptName');
    const cancelDelete = document.getElementById("cancelDelete");
    const confirmDelete = document.getElementById("confirmDelete");
    const contextsBody = document.getElementById("contextsBody");
    const editorTabBtn = document.getElementById("editorTabBtn");
    const consoleTabBtn = document.getElementById("consoleTabBtn");
    const editorTabPane = document.getElementById("editorTabPane");
    const consoleTabPane = document.getElementById("consoleTabPane");
    const snifferTabBtn = document.getElementById("snifferTabBtn");
    const snifferTabPane = document.getElementById("snifferTabPane");

    const snifferMessageList = document.getElementById("sniffer-messageList");
    const snifferDetails = document.getElementById("sniffer-details");
    const snifferTabs = document.querySelectorAll(".sniffer-tab");
    const clearSnifferBtn = document.getElementById('clearSnifferBtn');
    const exportSnifferBtn = document.getElementById('exportSnifferBtn');
    const toggleSnifferBtn = document.getElementById('toggleSnifferBtn');

    const contextRowEls = new Map();
    const contextCheckboxEls = new Map();
    const contextStateEls = new Map();
    const contextRuntimeState = new Map();
    const selectedContextIds = new Set();

    const CTX_PAGE_SIZE = 6;
    let ctxCurrentPage = 1;
    const ctxFilters = { server: "", name: "", script: "" };

    function onVmPacketData(_, packetData) {
        if (!packetData) {
            console.warn('received empty packet.');
            return;
        }
        const direction = packetData.from == "client" ? "out" : "in";
        addVmPacketMessage(direction, packetData)
    }

    function contextKey(ctxOrId) {
        if (ctxOrId === null || ctxOrId === undefined) return "";
        if (typeof ctxOrId === "object") {
            return String(ctxOrId.id ?? ctxOrId.pid ?? ctxOrId.hash ?? ctxOrId.vm_hash ?? "");
        }
        return String(ctxOrId);
    }

    function getContextState(ctxOrId) {
        const key = contextKey(ctxOrId);
        return contextRuntimeState.get(key) || { running: false, busy: false, scriptName: null };
    }

    function setContextState(ctxOrId, patch) {
        const key = contextKey(ctxOrId);
        const prev = getContextState(key);
        const next = { ...prev, ...patch };

        if (!next.running && !next.busy && !next.scriptName) {
            contextRuntimeState.delete(key);
        } else {
            contextRuntimeState.set(key, next);
        }

        syncAllContextButtons();
        return next;
    }

    function isContextRunning(ctxOrId) {
        const state = getContextState(ctxOrId);
        if (state.running || state.busy) return true;

        const ctx = contexts.find(c => contextKey(c) === contextKey(ctxOrId)) || (typeof ctxOrId === "object" ? ctxOrId : null);
        return !!(ctx && Array.isArray(ctx.instances) && ctx.instances.length > 0);
    }

    function isSelectableContext(ctx) {
        return !isContextRunning(ctx);
    }

    function getSelectedContexts() {
        return contexts.filter(ctx => selectedContextIds.has(contextKey(ctx)) && isSelectableContext(ctx));
    }

    function getRunningContexts() {
        return contexts.filter(ctx => isContextRunning(ctx));
    }

    function syncTopButtons() {
        const selected = getSelectedContexts();
        const selectedCount = selected.length;
        const runningCount = getRunningContexts().length;
        const hasScript = !!currentScript?.name;

        runBtn.disabled = !hasScript || selectedCount === 0;
        closeContextsBtn.disabled = selectedCount == 0;
        runBtn.innerHTML = selectedCount > 1 ? "▶ Run all" : "▶ Run";
        closeContextsBtn.innerHTML = selectedCount > 1 ? "⏻ Close all" : "⏻ Close";
        stopBtn.disabled = runningCount === 0 || !hasScript;
        stopBtn.innerHTML = "⏹ Stop";
    }

    function syncContextButtons(ctxOrId) {
        const key = contextKey(ctxOrId);
        const ctx = contexts.find(c => contextKey(c) === key) || ctxOrId;
        const row = contextRowEls.get(key);
        const checkbox = contextCheckboxEls.get(key);
        const stateEl = contextStateEls.get(key);
        const runningNow = isContextRunning(ctx);
        const selected = selectedContextIds.has(key);

        if (row) {
            row.classList.toggle("selected", selected);
            row.classList.toggle("running", runningNow);
            row.classList.toggle("selectable", !runningNow);
        }

        if (checkbox) {
            checkbox.checked = selected;
            checkbox.disabled = runningNow;
        }

        if (stateEl) {
            stateEl.textContent = runningNow ? "Running" : "Idle";
        }
    }

    function syncAllContextButtons() {
        contexts.forEach(ctx => syncContextButtons(ctx));
        syncTopButtons();
    }

    function setDisableEditor(state) {
        if (editorInstance) {
            editorInstance.setOption("readOnly", state);
        }
    }

    function setDisabled(state, editor = false) {
        runBtn.disabled = state;
        closeContextsBtn.disabled = state;
    }

    function appendConsoleLine(type, msg) {

        if (consoleEl.childElementCount > 5_000) {
            clearConsole();
            console.warn(`Console truncate due to large output.`);
        }

        const div = document.createElement("div");
        div.className = type;
        div.textContent = msg;
        consoleEl.appendChild(div);
        consoleEl.scrollTop = consoleEl.scrollHeight;
    }

    function debug(type, msg) {
        appendConsoleLine(type, msg);
    }

    function write(id, sourceId, type, msg) {
        if (sourceId != currentScript?.name) return;
        appendConsoleLine(type, msg);
    }

    function clearConsole() {
        consoleEl.innerHTML = "";
    }

    function showBuild(text = "Building & running...") {
        buildBar.classList.add("active");
        buildText.textContent = text;
        progressBar.style.width = "100%";
    }

    function hideBuild() {
        buildBar.classList.remove("active");
    }

    function detachVmOutput() {
        if (!vmOutputHandler) return;

        offVmOutput(vmOutputHandler);
        vmOutputHandler = null;
    }

    function setCurrentScript(e, fileName = null) {
        document.querySelectorAll(".file.active").forEach(el => {
            el.classList.remove("active");
        });
        const row = e.currentTarget || e.target.closest(".file");
        if (row) {
            row.classList.add("active");
        }
    }

    function buildTree(files) {
        const root = {};

        files.forEach(item => {
            const name = item.sourceId || item.name || item;
            const parts = name.split("_");

            let current = root;

            parts.forEach((part, i) => {
                if (!current[part]) {
                    current[part] = {
                        __children: {},
                        __isFile: i === parts.length - 1,
                        __fullName: name,
                        __item: item
                    };
                }
                current = current[part].__children;
            });
        });

        return root;
    }

    function renderFileList(list) {
        fileList.innerHTML = "";

        if (!Array.isArray(list)) return;

        const tree = buildTree(list);

        function createNode(name, node, depth = 0) {
            const container = document.createElement("div");

            const isFile = node.__isFile;
            const hasChildren = Object.keys(node.__children).length > 0;

            const row = document.createElement("div");
            row.className = isFile ? "file tree-file" : "file tree-folder";
            row.style.paddingLeft = (depth * 18 + 12) + "px";

            if (isFile && currentScript?.name === node.__fullName) {
                row.classList.add("active");
            }

            const label = document.createElement("div");
            label.className = "file-name";

            if (!isFile) {
                label.innerHTML = `📁 ${name}`;
            } else {
                label.innerHTML = `📄 ${name}`;
            }

            row.appendChild(label);

            if (isFile) {
                row.onclick = (e) => {
                    setCurrentScript(e, node.__fullName);
                    clearConsole();

                    const { __fullName, __item } = node;
                    const source = __item.source || __item.content || "";

                    currentScript = { name: __fullName, source };
                    editorInstance.setValue(source);
                    syncAllContextButtons();
                };
            }

            if (!isFile && hasChildren) {
                const childrenContainer = document.createElement("div");
                childrenContainer.style.display = "none";

                row.onclick = (e) => {
                    e.stopPropagation();
                    childrenContainer.style.display =
                        childrenContainer.style.display === "none" ? "block" : "none";

                    row.classList.toggle("open");
                };

                Object.entries(node.__children).forEach(([childName, childNode]) => {
                    childrenContainer.appendChild(createNode(childName, childNode, depth + 1));
                });

                container.appendChild(row);
                container.appendChild(childrenContainer);
                return container;
            }

            container.appendChild(row);
            return container;
        }

        Object.entries(tree).forEach(([name, node]) => {
            fileList.appendChild(createNode(name, node));
        });

        const addDiv = document.createElement("div");
        addDiv.className = "file";
        addDiv.innerHTML = `<div class="file-name">➕ New</div>`;

        addDiv.onclick = (e) => {
            setCurrentScript(e);
            clearConsole();
            currentScript = { name: "", source: "" };
            editorInstance.setValue(`// Example
Debug.info("Hello from bot");`);
            syncAllContextButtons();
        };

        fileList.appendChild(addDiv);
    }

    function getFilteredContexts() {
        return contexts.filter(ctx => {
            const server = (ctx.server ?? ctx.serverName ?? "").toLowerCase();
            const name = (ctx.title || ctx.name || "").toLowerCase();
            const script = (ctx.scriptName ?? getContextState(ctx).scriptName ?? "").toLowerCase();
            return (
                (!ctxFilters.server || server.includes(ctxFilters.server)) &&
                (!ctxFilters.name || name.includes(ctxFilters.name)) &&
                (!ctxFilters.script || script.includes(ctxFilters.script))
            );
        });
    }

    function renderPagination(total) {
        const pagination = document.getElementById("ctxPagination");
        const pageNums = document.getElementById("ctxPageNums");
        const info = document.getElementById("ctxPageInfo");
        const prevBtn = document.getElementById("ctxPrevBtn");
        const nextBtn = document.getElementById("ctxNextBtn");
        const totalPages = Math.max(1, Math.ceil(total / CTX_PAGE_SIZE));

        if (totalPages <= 1) {
            pagination.classList.add("hidden");
            return;
        }
        pagination.classList.remove("hidden");

        prevBtn.disabled = ctxCurrentPage <= 1;
        nextBtn.disabled = ctxCurrentPage >= totalPages;

        pageNums.innerHTML = "";
        const range = [];
        for (let i = 1; i <= totalPages; i++) {
            if (i === 1 || i === totalPages || (i >= ctxCurrentPage - 1 && i <= ctxCurrentPage + 1)) {
                range.push(i);
            } else if (range[range.length - 1] !== "…") {
                range.push("…");
            }
        }

        range.forEach(p => {
            if (p === "…") {
                const dots = document.createElement("span");
                dots.className = "ctx-page-dots";
                dots.textContent = "…";
                pageNums.appendChild(dots);
            } else {
                const btn = document.createElement("button");
                btn.className = "ctx-page-num" + (p === ctxCurrentPage ? " active" : "");
                btn.textContent = p;
                btn.onclick = () => { ctxCurrentPage = p; renderContextsTable(); };
                pageNums.appendChild(btn);
            }
        });

        const start = (ctxCurrentPage - 1) * CTX_PAGE_SIZE + 1;
        const end = Math.min(ctxCurrentPage * CTX_PAGE_SIZE, total);
        info.textContent = `${start}–${end} of ${total}`;
    }

    function renderContextRow(ctx) {
        const key = contextKey(ctx);
        const runningNow = isContextRunning(ctx);

        const tr = document.createElement("tr");
        tr.className = "context-row";
        if (!runningNow) tr.classList.add("selectable");
        if (runningNow) tr.classList.add("running");
        if (selectedContextIds.has(key)) tr.classList.add("selected");

        const tdCheck = document.createElement("td");
        tdCheck.className = "ctx-select-cell";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.className = "ctx-select";
        checkbox.disabled = runningNow;
        checkbox.checked = selectedContextIds.has(key);
        checkbox.onchange = () => {
            if (checkbox.disabled) return;
            if (checkbox.checked) {
                selectedContextIds.add(key);
            }
            else {
                selectedContextIds.delete(key);
            }
            syncContextButtons(ctx);
            syncTopButtons();
        };
        tdCheck.appendChild(checkbox);

        const tdPid = document.createElement("td");
        tdPid.textContent = ctx.pid ?? "-";

        const tdIcon = document.createElement("td");
        tdIcon.className = "ctx-icon";
        const img = document.createElement("img");
        img.src = `../images/avatar/${ctx.avatar}`;
        img.alt = "icon";
        tdIcon.appendChild(img);

        const tdTitle = document.createElement("td");
        const titleWrap = document.createElement("div");
        titleWrap.className = "ctx-title";


        const strong = document.createElement("strong");

        strong.textContent = `Context ${ctx.pid ?? key}`;

        const sub = document.createElement("div");
        sub.className = "ctx-sub";
        sub.textContent = `[${ctx.hash ?? key}] ${Array.isArray(ctx.instances) ? `scripts : ${ctx.instances.join(', ')}` : "ready"}`;
        titleWrap.appendChild(strong);
        titleWrap.appendChild(sub);
        tdTitle.appendChild(titleWrap);

        const tdState = document.createElement("td");
        const state = document.createElement("span");
        state.className = "ctx-state";
        state.textContent = runningNow ? "Running" : "Idle";
        tdState.appendChild(state);

        const tdServer = document.createElement("td");
        const serverSpan = document.createElement('span');
        serverSpan.style = "color: #3b6991;font-size: 15px;font-weight: 900;";
        serverSpan.textContent = ctx.server ?? "-";
        tdServer.appendChild(serverSpan);

        tr.appendChild(tdCheck);
        tr.appendChild(tdPid);
        tr.appendChild(tdIcon);
        tr.appendChild(tdTitle);
        tr.appendChild(tdServer);
        tr.appendChild(tdState);

        tr.addEventListener("click", (e) => {
            if (runningNow) return;
            if (e.target && e.target.tagName === "INPUT") return;
            checkbox.checked = !checkbox.checked;
            checkbox.dispatchEvent(new Event("change"));
        });

        contextRowEls.set(key, tr);
        contextCheckboxEls.set(key, checkbox);
        contextStateEls.set(key, state);

        return tr;
    }

    function renderContextsTable() {
        contextsBody.innerHTML = "";
        contextRowEls.clear();
        contextCheckboxEls.clear();
        contextStateEls.clear();

        const filtered = getFilteredContexts();

        if (!filtered.length) {
            const tr = document.createElement("tr");
            const td = document.createElement("td");
            td.colSpan = 5;
            td.className = "empty-state";
            td.textContent = contexts.length ? "No contexts match filters" : "No contexts available";
            tr.appendChild(td);
            contextsBody.appendChild(tr);
            renderPagination(0);
            syncTopButtons();
            return;
        }

        const totalPages = Math.max(1, Math.ceil(filtered.length / CTX_PAGE_SIZE));
        if (ctxCurrentPage > totalPages) ctxCurrentPage = totalPages;

        const start = (ctxCurrentPage - 1) * CTX_PAGE_SIZE;
        const page = filtered.slice(start, start + CTX_PAGE_SIZE);

        page.forEach(ctx => {
            contextsBody.appendChild(renderContextRow(ctx));
        });

        renderPagination(filtered.length);
        syncAllContextButtons();
    }

    function setupAutocomplete(inputId, listId, getOptions, onSelect) {
        const input = document.getElementById(inputId);
        const list = document.getElementById(listId);
        let focusIdx = -1;

        function showList(items) {
            list.innerHTML = "";
            focusIdx = -1;
            if (!items.length) { list.classList.remove("open"); return; }
            items.forEach((val, i) => {
                const item = document.createElement("div");
                item.className = "ctx-dropdown-item";
                item.textContent = val;
                item.onmousedown = (e) => { e.preventDefault(); select(val); };
                list.appendChild(item);
            });
            list.classList.add("open");
        }

        function select(val) {
            input.value = val;
            list.classList.remove("open");
            onSelect(val);
        }

        input.addEventListener("input", () => {
            const q = input.value.toLowerCase();
            onSelect(q);
            const opts = getOptions().filter(o => o.toLowerCase().includes(q) && o.toLowerCase() !== q);
            showList(opts.slice(0, 8));
        });

        input.addEventListener("focus", () => {
            const q = input.value.toLowerCase();
            const opts = getOptions().filter(o => o.toLowerCase().includes(q));
            showList(opts.slice(0, 8));
        });

        input.addEventListener("blur", () => {
            setTimeout(() => list.classList.remove("open"), 150);
        });

        input.addEventListener("keydown", (e) => {
            const items = list.querySelectorAll(".ctx-dropdown-item");
            if (e.key === "ArrowDown") {
                e.preventDefault();
                focusIdx = Math.min(focusIdx + 1, items.length - 1);
                items.forEach((el, i) => el.classList.toggle("focused", i === focusIdx));
            } else if (e.key === "ArrowUp") {
                e.preventDefault();
                focusIdx = Math.max(focusIdx - 1, -1);
                items.forEach((el, i) => el.classList.toggle("focused", i === focusIdx));
            } else if (e.key === "Enter" && focusIdx >= 0) {
                e.preventDefault();
                select(items[focusIdx].textContent);
            } else if (e.key === "Escape") {
                list.classList.remove("open");
            }
        });
    }

    function getUniqueValues(field) {
        return [...new Set(contexts.map(ctx => {
            if (field === "server") return ctx.server ?? ctx.serverName ?? "";
            if (field === "name") return ctx.title || ctx.name || "";
            if (field === "script") return getContextState(ctx).scriptName ?? ctx.scriptName ?? "";
            return "";
        }).filter(Boolean))].sort();
    }

    function initContextFilters() {
        setupAutocomplete("filterServer", "filterServerList",
            () => getUniqueValues("server"),
            val => { ctxFilters.server = val.toLowerCase(); ctxCurrentPage = 1; renderContextsTable(); }
        );
        setupAutocomplete("filterName", "filterNameList",
            () => getUniqueValues("name"),
            val => { ctxFilters.name = val.toLowerCase(); ctxCurrentPage = 1; renderContextsTable(); }
        );
        setupAutocomplete("filterScript", "filterScriptList",
            () => getUniqueValues("script"),
            val => { ctxFilters.script = val.toLowerCase(); ctxCurrentPage = 1; renderContextsTable(); }
        );

        document.getElementById("ctxPrevBtn").onclick = () => {
            if (ctxCurrentPage > 1) { ctxCurrentPage--; renderContextsTable(); }
        };
        document.getElementById("ctxNextBtn").onclick = () => {
            const total = getFilteredContexts().length;
            const totalPages = Math.ceil(total / CTX_PAGE_SIZE);
            if (ctxCurrentPage < totalPages) { ctxCurrentPage++; renderContextsTable(); }
        };
    }

    async function loadContexts() {
        try {
            contexts = await getVmContexts();
            console.log('got vm contexts: ' + contexts.length);
        } catch (e) {
            console.error(e);
            contexts = [];
        }

        selectedContextIds.forEach(id => {
            const exists = contexts.some(ctx => contextKey(ctx) === id && !isContextRunning(ctx));
            if (!exists) selectedContextIds.delete(id);
        });

        renderContextsTable();
        syncAllContextButtons();
    }

    async function loadScripts(rerenderScripts = false) {
        let data = [];

        try {
            data = window.scriptList = await renderScripts();
        } catch (e) {
            console.error(e);
            debug("error", "Failed to load scripts");
        }

        rerenderScripts && renderFileList(data);
    }

    function deleteScript(e, sourceId) {
        if (running) return;
        e.preventDefault();
        e.stopPropagation();
        deleteModal.classList.add("active");
        deleteScriptName.innerHTML = `Removing script '${sourceId}', will also remove all its cached data.`;
        deleteScriptName.setAttribute('delete-value', sourceId)
        deleteScriptName.focus();
    }

    saveBtn.onclick = () => {
        if (running) return;

        scriptName.value = currentScript?.name || "";
        modal.classList.add("active");
        scriptName.focus();

        Promise.all([loadScripts(), loadContexts()]);
    };

    function getSelectedContextsForAction() {
        return getSelectedContexts();
    }

    async function disconnectSelectedContexts(selectedContexts) {
        if (!Array.isArray(selectedContexts) || !selectedContexts.length) return;

        debug("info", `Closing ${selectedContexts.length} contexts`);

        closeContextsBtn.disabled = true;

        try {
            await stopContexts(selectedContexts.map(ctx => ctx.pid));
        }
        catch (error) {
            console.error(e);
            debug("error", "Closing failed: " + error.message);
        }

        closeContextsBtn.disabled = false;
        document.dispatchEvent(new CustomEvent("contexts-closed", { detail: { contexts: selectedContexts } }))
        await refreshStat();
    }

    async function runSelectedContexts(selectedContexts) {
        if (!Array.isArray(selectedContexts) || !selectedContexts.length) return;
        if (!currentScript) {
            debug("error", "No script selected");
            return;
        }

        const cleanup = () => {
            setDisabled(false);
            detachVmOutput();
            syncAllContextButtons();
        };

        clearConsole();
        setDisabled(true);
        setDisableEditor(true);
        showBuild(selectedContexts.length > 1 ? "Building & running selected contexts..." : "Building & running...");
        selectedContexts.forEach(ctx => setContextState(ctx, { busy: true, running: false, scriptName: currentScript.name }));
        syncAllContextButtons();

        try {
            debug("info", "Saving: " + currentScript?.name);

            const source = editorInstance.getValue();
            currentScript = { ...currentScript, source };

            await saveScript(currentScript.name, currentScript.source);

            debug("info", `Running: ${currentScript?.name}${selectedContexts.length > 1 ? ` on ${selectedContexts.length} contexts` : ""}`);

            const results = await Promise.all(selectedContexts.map(async (ctx) => {
                const isRunningNow = await runScript(currentScript, ctx);
                setContextState(ctx, {
                    busy: false,
                    running: !!isRunningNow,
                    scriptName: isRunningNow ? currentScript.name : null
                });
                return { ctx, isRunningNow };
            }));

            await refreshStat();

            if (results.some(r => r.isRunningNow)) {
                debug("info", "Execution started");
                syncAllContextButtons();
                return;
            }

            setDisableEditor(false);
            cleanup();
            debug("info", "Execution finished");
        } catch (e) {
            console.error(e);
            debug("error", "Execution failed");
            debug("error", e.message + " " + e.stack);
            selectedContexts.forEach(ctx => {
                setContextState(ctx, { busy: false, running: false, scriptName: null });
            });
            cleanup();
        } finally {
            hideBuild();
            syncAllContextButtons();
        }
    }

    runBtn.onclick = () => {
        if (runBtn.disabled) return;
        const selected = getSelectedContextsForAction();
        if (!selected.length || !currentScript) return;
        return runSelectedContexts(selected);
    };

    closeContextsBtn.onclick = () => {
        if (closeContextsBtn.disabled) return;
        const selected = getSelectedContextsForAction();
        if (!selected.length) return;
        return disconnectSelectedContexts(selected);
    }

    async function stopSelectedContexts(selectedContexts) {
        const runningContexts = getRunningContexts();
        if (!runningContexts.length) {
            debug("info", "No running contexts");
            return;
        }

        try {
            setDisableEditor(true);
            showBuild("Stopping contexts...");

            await Promise.allSettled(runningContexts.map(async (ctx) => {
                setContextState(ctx, { busy: true });
                await stopScript(currentScript, ctx);
                setContextState(ctx, { busy: false, running: false, scriptName: null });
            }));

            running = false;
            await refreshStat();
            setDisableEditor(false);
            debug("info", "Execution stopped");
        } catch (error) {
            debug("error", "Failed to stop script.");
            debug("error", error.message);
        } finally {
            hideBuild();
            syncAllContextButtons();
        }
    }

    stopBtn.onclick = () => {
        if (stopBtn.disabled) return;
        return stopSelectedContexts([]);
    };

    cancelDelete.onclick = () => {
        deleteModal.classList.remove("active");
    };

    cancelSave.onclick = () => {
        modal.classList.remove("active");
    };

    confirmDelete.onclick = (e) => {
        const name = deleteScriptName.getAttribute('delete-value').trim();
        if (!name) return;
        e.target.disabled = true;
        e.target.innerHTML = "Removing...";
        return deleteVmScript(name).then(() => {
            e.target.disabled = false;
            e.target.innerHTML = "Remove";
            deleteModal.classList.remove("active");
            setDisableEditor(false);
            return refreshStat();
        });
    };

    confirmSave.onclick = async () => {
        const name = scriptName.value.trim();

        if (!name) return;

        try {
            const source = editorInstance.getValue();

            await saveScript(name, source);

            currentScript = { name, source };

            modal.classList.remove("active");

            await Promise.all([loadScripts(true), loadContexts()]);

            debug("info", "Saved: " + name);
        } catch (e) {
            console.error(e);
            debug("error", "Save failed");
        }
    };

    clearBtn.onclick = (e) => {
        e.preventDefault();
        clearConsole();
    }

    async function stopCurrentScript(ctx) {
        try {
            setDisableEditor(true);
            setContextState(ctx, { busy: true });
            await stopScript(currentScript, ctx);

            setContextState(ctx, { busy: false, running: false, scriptName: null });
            running = false;
            await refreshStat();
            setDisableEditor(false);
            debug("info", "Execution stopped");
        }
        catch (error) {
            debug("error", "Failed to stop script.");
            debug("error", error.message);
            setContextState(ctx, { busy: false, running: false, scriptName: null });
            setDisableEditor(false);
        }
    }

    async function runCurrentScript(ctx) {
        if (!currentScript) {
            debug("error", "No script selected");
            return;
        }

        const cleanup = () => {
            setDisabled(false);
            detachVmOutput();
            setContextState(ctx, { busy: false });
            syncAllContextButtons();
        };

        clearConsole();

        setDisabled(true);
        setDisableEditor(true);
        setContextState(ctx, { busy: true, running: false, scriptName: currentScript.name });

        showBuild();

        try {
            debug("info", "Saving: " + currentScript?.name);

            const source = editorInstance.getValue();

            currentScript = { ...currentScript, source };

            await saveScript(currentScript.name, currentScript.source);

            debug("info", "Running: " + currentScript?.name);

            const isRunning = await runScript(currentScript, ctx);

            await refreshStat();

            if (isRunning) {
                setContextState(ctx, { busy: false, running: true, scriptName: currentScript.name });
                stopBtn.disabled = false;
                syncAllContextButtons();
                return;
            }

            setDisableEditor(false);
            setContextState(ctx, { busy: false, running: false, scriptName: null });
            cleanup();
            debug("info", "Execution finished");
        } catch (e) {
            console.error(e);
            debug("error", "Execution failed");
            setContextState(ctx, { busy: false, running: false, scriptName: null });
            cleanup();
        } finally {
            hideBuild();
            syncAllContextButtons();
        }
    }

    function autoFormat(cm) {
        if (!cm) return;

        try {
            const unformatted = cm.getValue();

            const formatted = js_beautify(unformatted, {
                indent_size: 4,
                space_in_empty_paren: true,
                end_with_newline: false,
            });

            const cursor = cm.getCursor();

            cm.setValue(formatted);

            cm.setCursor(cursor);

            return formatted;
        } catch (e) {
            console.error("Format error:", e);
        }
    }

    async function initEditor() {
        editorInstance = CodeMirror.fromTextArea(editor, {
            mode: "javascript",
            theme: "material-darker",

            lineNumbers: true,
            lineWrapping: true,

            indentUnit: 2,
            tabSize: 2,

            smartIndent: true,
            autoCloseBrackets: true,
            matchBrackets: true,

            styleActiveLine: true,

            extraKeys: {
                "Tab": function (cm) {
                    cm.replaceSelection("    ");
                },

                "Ctrl-/": "toggleComment",

                "Ctrl-S": async (cm) => {
                    let formatted = autoFormat(cm);
                    if (!formatted || !currentScript || !currentScript.name) return;
                    await saveScript(currentScript.name, formatted);
                    await loadScripts(true);
                }
            }
        });

        editorInstance.setSize("100%", "100%");
        editorInstance.refresh();
    }

    async function init() {
        await initEditor();
        await loadScripts(true);
        await loadContexts();
        initContextFilters();
        syncAllContextButtons();
    }

    function refreshStat() {
        return loadContexts().then(loadScripts);
    }

    function handleContextoutput(_, logData) {
        const { vm_hash, key, pid, id, sourceId, api, action, logType, output } = logData;
        const [, accountId] = key.split(':') || [];

        console[logType](
            `[VM#${vm_hash}][${sourceId}] ${api}.${action}`,
            output ?? ""
        );

        // TODO support parent sourceId in case of cron
        write(id, sourceId, logType, `[pid_${pid}][${api}.${action}] ${output}`);
    }

    function addVmPacketMessage(direction, packetData) {
        const { packet: payload, mappedPacket, mappedType, packetType, realm, from, raw, client } = packetData;
        const msg = {
            id: Date.now() + Math.random(),
            direction,
            time: new Date().toLocaleTimeString(),
            type: mappedType || packetType,
            packetType,
            mappedType,
            payload: mappedPacket || payload,
            mappedPayload: mappedPacket,
            rawPayload: payload,
            client,
            realm,
            from,
            raw,
            rawText: typeof payload?.raw === 'string' ? payload.raw : undefined
        };
        currentVmMessages.unshift(msg);
        rendercurrentVmMessages();
    }

    function rendercurrentVmMessages() {
        snifferMessageList.innerHTML = "";

        currentVmMessages
            .filter(m => currentPacketFilter === "all" || m.direction === currentPacketFilter)
            .forEach(msg => {
                const packetType = msg.type;

                const row = document.createElement("div");
                row.className = `sniffer-message-row ${msg.direction}`;
                row.innerHTML = `
                <div><strong>[${msg.realm}] ${msg.direction.toUpperCase()}</strong> — ${msg.time}</div>
                <div class="sniffer-message-meta">${packetType || "?"}</div>
            `;

                row.onclick = () => renderPacketDetails(msg);

                snifferMessageList.appendChild(row);
            });
    }

    function previewPacketPayload(payload) {
        if (typeof payload === "object") {
            return JSON.stringify(payload).slice(0, 60) + "...";
        }
        return String(payload);
    }

    function selectedOriginalType(msg) {
        const name = msg.originalTypeName || msg.mappedType || msg.payload?.['@mappedType'];
        return typeof name === 'string' && name && !name.startsWith('type.ankama.com/') && name !== msg.packetType ? name : null;
    }

    function editPacketSuggestion(element, msg, fieldPath = null) {
        const originalType = selectedOriginalType(msg);
        if (fieldPath && !originalType) return;
        const parent = element.parentNode;
        if (!parent) return;
        const fieldName = fieldPath ? fieldPath[fieldPath.length - 1] : undefined;
        const packet = { ...msg, fieldPath, fieldName, displayMapped: !!msg.mappedPayload };
        const editor = document.createElement('span');
        editor.className = 'packet-suggestion-editor';
        const input = document.createElement('input');
        input.className = 'ctx-filter-edit-input';
        input.placeholder = element.textContent;
        input.autocomplete = 'off';
        const list = document.createElement('div');
        list.className = 'packet-suggestion-list';
        const status = document.createElement('div');
        status.className = 'packet-suggestion-status';
        status.textContent = 'Loading suggestions…';
        editor.appendChild(input);
        editor.appendChild(list);
        editor.appendChild(status);
        parent.replaceChild(editor, element);
        input.focus();

        let choices = [];
        let visible = [];
        let focused = 0;
        let closed = false;
        let busy = false;

        function cancel() {
            if (closed || busy) return;
            closed = true;
            if (editor.parentNode) editor.parentNode.replaceChild(element, editor);
        }

        async function choose(choice) {
            if (closed || busy || !choice) return;
            busy = true;
            input.disabled = true;
            status.textContent = 'Applying…';
            try {
                const relatedPackets = currentVmMessages
                    .filter(other => other !== msg && other.realm === msg.realm && other.packetType && other.rawPayload != null)
                    .map(other => ({ id: other.id, packetType: other.packetType, rawPayload: other.rawPayload }));
                const selected = { ...packet, relatedPackets };
                const result = fieldPath
                    ? await applySuggestionFor(selected, originalType, choice)
                    : await applySuggestionFor(selected, choice);
                let refreshSelected = selectedPacket === msg;
                for (const displaced of result?.displaced || []) {
                    for (const other of currentVmMessages) {
                        if (other === msg || other.realm !== msg.realm || other.packetType !== displaced.packetType) continue;
                        other.originalTypeName = null;
                        other.mappedType = other.packetType;
                        other.type = other.packetType;
                        other.payload = other.rawPayload ?? other.payload;
                        other.mappedPayload = null;
                        other.mappingConflicts = [];
                        if (selectedPacket === other) refreshSelected = true;
                    }
                }
                for (const update of result?.updatedPackets || []) {
                    const other = currentVmMessages.find(item => item.id === update.id && item.realm === msg.realm &&
                        (!update.packetType || item.packetType === update.packetType));
                    if (!other || other === msg) continue;
                    other.originalTypeName = update.originalTypeName;
                    other.mappedType = update.mappedType;
                    other.type = update.mappedType || other.packetType;
                    other.payload = update.mappedPacket || other.rawPayload || other.payload;
                    other.mappedPayload = update.mappedPacket;
                    other.mappingConflicts = [];
                    if (selectedPacket === other) refreshSelected = true;
                }
                msg.originalTypeName = result?.originalTypeName || (fieldPath ? originalType : choice);
                msg.mappedType = result?.mappedType || msg.originalTypeName.split('.').pop();
                msg.type = msg.mappedType;
                if (result?.mappedPacket) {
                    msg.payload = result.mappedPacket;
                    msg.mappedPayload = result.mappedPacket;
                }
                msg.mappingConflicts = result?.conflicts || [];
                closed = true;
                rendercurrentVmMessages();
                if (refreshSelected && selectedPacket) renderPacketDetails(selectedPacket);
            } catch (error) {
                status.textContent = error.message || 'Could not apply suggestion.';
                input.disabled = false;
                busy = false;
                input.focus();
            }
        }

        function renderChoices() {
            const query = input.value.trim().toLowerCase();
            visible = choices.filter(choice => choice.toLowerCase().includes(query)).slice(0, 60);
            focused = Math.min(focused, Math.max(0, visible.length - 1));
            list.innerHTML = '';
            visible.forEach((choice, index) => {
                const option = document.createElement('div');
                option.className = 'packet-suggestion-option' + (index === focused ? ' focused' : '');
                option.textContent = fieldPath ? choice : choice.split('.').slice(-2).join('.');
                option.setAttribute('role', 'option');
                option.onmousedown = event => event.preventDefault();
                option.onclick = () => choose(choice);
                list.appendChild(option);
            });
            status.textContent = visible.length ? '' : 'No matching suggestions';
        }

        input.addEventListener('input', () => { focused = 0; renderChoices(); });
        input.addEventListener('keydown', event => {
            if (event.key === 'Escape') { event.preventDefault(); cancel(); }
            else if (event.key === 'ArrowDown' && visible.length) { event.preventDefault(); focused = Math.min(focused + 1, visible.length - 1); renderChoices(); }
            else if (event.key === 'ArrowUp' && visible.length) { event.preventDefault(); focused = Math.max(focused - 1, 0); renderChoices(); }
            else if (event.key === 'Enter') {
                event.preventDefault();
                const exact = choices.find(choice => choice.toLowerCase() === input.value.trim().toLowerCase());
                choose(exact || visible[focused]);
            }
        });
        input.addEventListener('blur', () => setTimeout(cancel, 0));

        Promise.resolve().then(() => fieldPath ? getSuggestionsFor(packet, fieldName) : getSuggestionsFor(packet))
            .then(result => {
                if (closed) return;
                choices = Array.isArray(result) ? result.filter(choice => typeof choice === 'string') : [];
                renderChoices();
            })
            .catch(error => { if (!closed) status.textContent = error.message || 'Could not load suggestions.'; });
    }

    function renderPacketDetails(msg) {
        selectedPacket = msg;
        snifferDetails.innerHTML = '';
        const header = document.createElement('div');
        function addLine(label, value) {
            const line = document.createElement('div');
            const strong = document.createElement('strong');
            strong.textContent = `${label}:`;
            line.appendChild(strong);
            line.appendChild(document.createTextNode(' '));
            line.appendChild(value);
            header.appendChild(line);
        }
        const direction = document.createElement('span');
        direction.textContent = msg.direction;
        addLine('Direction', direction);
        const time = document.createElement('span');
        time.textContent = msg.time;
        addLine('Time', time);
        const type = document.createElement('span');
        type.textContent = msg.type || msg.packetType || '?';
        type.title = 'Right-click to choose the original type';
        type.addEventListener('contextmenu', event => {
            event.preventDefault();
            if (gameId != 1) {
                return;
            }
            editPacketSuggestion(type, msg);
        });
        addLine('Type', type);
        if (msg.mappingConflicts?.length) {
            const note = document.createElement('div');
            note.className = 'packet-suggestion-status';
            note.textContent = `${msg.mappingConflicts.length} related mapping conflict(s) need review.`;
            note.title = msg.mappingConflicts.map(item => `${item.obfuscatedType} → ${item.originalType}: ${item.reason}`).join('\n');
            header.appendChild(note);
        }
        header.appendChild(window.PacketScript.createCopyButton(msg, document, window.navigator));
        const divider = document.createElement('hr');
        divider.style.opacity = '.1';
        header.appendChild(divider);
        snifferDetails.appendChild(header);

        const payload = msg.payload && typeof msg.payload === 'object' ? { ...msg.payload } : {};
        if (!payload['@type']) payload['@type'] = msg.packetType || msg.type;
        snifferDetails.appendChild(renderPacketPayloadTree(msg, payload));
    }

    function renderPacketPayloadTree(msg, obj, parentPath = []) {
        const container = document.createElement('div');
        Object.keys(obj).forEach(key => {
            const value = obj[key];
            const wrapper = document.createElement('div');
            wrapper.className = 'tree-node';
            const fieldPath = [...parentPath, key];
            const isField = !Array.isArray(obj) && !key.startsWith('@');
            const keyElement = document.createElement(typeof value === 'object' && value !== null ? 'div' : 'span');
            keyElement.className = typeof value === 'object' && value !== null ? 'tree-key' : 'tree-field';
            keyElement.textContent = key;
            if (isField) {
                if (selectedOriginalType(msg)) {
                    keyElement.title = 'Right-click to choose the original field';
                    keyElement.addEventListener('contextmenu', event => { event.preventDefault(); editPacketSuggestion(keyElement, msg, fieldPath); });
                } else {
                    keyElement.classList.add('packet-field-disabled');
                    keyElement.title = 'Select the original packet type first';
                }
            }
            wrapper.appendChild(keyElement);

            if (typeof value === 'object' && value !== null) {
                const children = document.createElement('div');
                children.style.display = 'none';
                children.appendChild(renderPacketPayloadTree(msg, value, fieldPath));
                keyElement.onclick = () => {
                    const expanded = keyElement.classList.toggle('expanded');
                    children.style.display = expanded ? 'block' : 'none';
                };
                wrapper.appendChild(children);
            } else {
                wrapper.appendChild(document.createTextNode(': '));
                const span = document.createElement('span');
                span.className = `tree-value ${value === null ? 'null' : typeof value}`;
                span.textContent = typeof value === 'string' ? JSON.stringify(value) : String(value);
                if (key === '@type' && !parentPath.length) {
                    span.title = 'Right-click to choose the original type';
                    span.addEventListener('contextmenu', event => { event.preventDefault(); editPacketSuggestion(span, msg); });
                }
                wrapper.appendChild(span);
            }
            container.appendChild(wrapper);
        });
        return container;
    }

    function activateTab(tabName) {
        switch (tabName) {
            case 'sniffer':
                snifferTabPane.classList.toggle("active", true);
                snifferTabBtn.classList.toggle("active", true);
                editorTabPane.classList.toggle("active", false);
                editorTabBtn.classList.toggle("active", false);
                consoleTabPane.classList.toggle("active", false);
                consoleTabBtn.classList.toggle("active", false);
                break;
            case 'console':
                consoleTabPane.classList.toggle("active", true);
                consoleTabBtn.classList.toggle("active", true);
                editorTabPane.classList.toggle("active", false);
                editorTabBtn.classList.toggle("active", false);
                snifferTabPane.classList.toggle("active", false);
                snifferTabBtn.classList.toggle("active", false);
                break;
            case 'editor':
            default:
                editorTabPane.classList.toggle("active", true);
                editorTabBtn.classList.toggle("active", true);
                consoleTabPane.classList.toggle("active", false);
                consoleTabBtn.classList.toggle("active", false);
                snifferTabPane.classList.toggle("active", false);
                snifferTabBtn.classList.toggle("active", false);
                setTimeout(() => editorInstance.refresh(), 0);
                break;
        }
    }

    editorTabBtn.onclick = () => activateTab("editor");
    consoleTabBtn.onclick = () => activateTab("console");
    snifferTabBtn.onclick = () => activateTab("sniffer");

    snifferTabs.forEach(tab => {
        tab.onclick = () => {
            snifferTabs.forEach(t => t.classList.remove("active"));
            tab.classList.add("active");
            currentPacketFilter = tab.dataset.filter;
            rendercurrentVmMessages();
        };
    });

    toggleSnifferBtn.onclick = () => {
        const state = toggleSnifferBtn.getAttribute('state');
        if (state == "on") {
            offVmContextPacket(onVmPacketData);
            toggleSnifferBtn.innerHTML = "🔴 Enable";
            toggleSnifferBtn.setAttribute('state', 'off');
            return;
        }
        onVmContextPacket(onVmPacketData);
        toggleSnifferBtn.setAttribute('state', 'on');
        toggleSnifferBtn.innerHTML = "🟢 Disable";
    }

    clearSnifferBtn.onclick = () => {
        currentVmMessages = [];
        selectedPacket = null;
        snifferDetails.innerHTML = "";
        rendercurrentVmMessages();
        return;
    }

    exportSnifferBtn.onclick = (e) => {
        if (e.target.disabled) {
            return;
        }
        e.target.disabled = true;
        return appContext.onVmExport(currentVmMessages).finally(() => {
            e.target.disabled = false;
        });
    };

    onVmContextChange(() => setTimeout(refreshStat, 1000));
    onVmOutput(handleContextoutput);

    const params = new URLSearchParams(window.location.search);
    const processName = window.processName = params.get("gameId");
    const gameId = parseInt(params.get('ngameId'));

    document.getElementById('titleGameID').innerHTML = ` ${processName}`;

    init();
}
catch (err) {
    console.error(err)
}
