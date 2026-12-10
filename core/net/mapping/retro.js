
const MAPPING_REVISION = 'retro-static-v8';

function mappingStatus(mappings) {
    const meta = mappings?._meta || {};
    const routeExists = key => {
        const route = mappings?.handlers?.[key];
        return !!(route && route.manager && route.method && route.message);
    };
    const routeTablesValid = Array.isArray(meta.protocol?.rawOutgoingRoutes) && meta.protocol.rawOutgoingRoutes.every(routeExists) &&
        Object.values(meta.protocol?.stateRoutes || {}).every(route => routeExists(`${route?.manager}.${route?.handler}`));
    const structuredMessages = meta.protocol?.structuredOutgoingMessages;
    const marketSpecsValid = meta.protocol?.marketOutgoing && typeof meta.protocol.marketOutgoing === 'object' &&
        Object.values(meta.protocol.marketOutgoing).length >= 5 && Object.values(meta.protocol.marketOutgoing).every(spec => {
            const handler = spec && mappings?.handlers?.[spec.route];
            return typeof spec?.prefix === 'string' && spec.prefix.length >= 2 &&
                handler?.message === spec.message && structuredMessages?.includes(spec.message) &&
                !!mappings.encoders?.[spec.message] && typeof mappings.parsers?.[spec.message] === 'string' &&
                resolveCore(spec.prefix, mappings.coreRoutes) === spec.route;
        });
    const bankSpecsValid = meta.protocol?.bankOutgoing && typeof meta.protocol.bankOutgoing === 'object' &&
        Object.values(meta.protocol.bankOutgoing).length >= 5 && Object.values(meta.protocol.bankOutgoing).every(spec => {
            const handler = spec && mappings?.handlers?.[spec.route];
            return typeof spec?.prefix === 'string' && spec.prefix.length >= 2 &&
                handler?.message === spec.message && structuredMessages?.includes(spec.message) &&
                !!mappings.encoders?.[spec.message] && typeof mappings.parsers?.[spec.message] === 'string' &&
                resolveCore(spec.prefix, mappings.coreRoutes) === spec.route;
        });
    const verified = meta.mappingRevision === MAPPING_REVISION && meta.clientVersionScope === 'all' &&
        meta.protocol?.movement?.requestPrefix && meta.protocol?.stateRoutes && routeTablesValid &&
        Array.isArray(structuredMessages) && marketSpecsValid && bankSpecsValid && mappings.parsers && mappings.encoders && mappings.statNames && mappings.friendStateCodes &&
        Object.values(mappings.parsers).every(id => typeof PARSER_IMPLEMENTATIONS[id] === 'function') &&
        Object.values(mappings.encoders).every(id => typeof ENCODER_IMPLEMENTATIONS[id] === 'function') &&
        Object.entries(mappings.encoders).every(([message, id]) => mappings.parsers[message] && typeof ENCODER_IMPLEMENTATIONS[id] === 'function');
    return {
        status: verified ? 'verified' : 'unverified',
        verified: !!verified,
        runtimeVersion: verified ? 'all' : null,
        mappingVersion: meta.mappingRevision || null,
        clientVersionScope: meta.clientVersionScope || null
    };
}

function resolveActiveMapping(configuredMapping, bundledMapping) {
    const configuredStatus = mappingStatus(configuredMapping);
    if (configuredStatus.verified) return { mappings: configuredMapping, status: configuredStatus, replaced: false };

    const bundledStatus = mappingStatus(bundledMapping);
    if (!bundledStatus.verified) {
        throw new Error('No compatible versioned Retro mapping is available from settings or the bundled asset.');
    }
    return { mappings: bundledMapping, status: bundledStatus, replaced: true };
}

function assertVersionedOutgoing(packet, mappings, { mode = 'raw', realm = 'world' } = {}) {
    const status = mappingStatus(mappings);
    if (!status.verified) {
        throw new Error('Outgoing Retro packet blocked: the shared versioned Retro mapping is unavailable or incompatible. Open a recording session to investigate the mapping.');
    }
    const routeKey = packet?.manager && packet?.handler ? `${packet.manager}.${packet.handler}` : null;
    const route = routeKey && mappings.handlers?.[routeKey];
    if (!route || !packet.message || route.message !== packet.message) {
        throw new Error(`Outgoing Retro packet blocked: route '${routeKey || packet?.header || 'unknown'}' is not defined by the versioned mapping. Open a recording session to investigate it.`);
    }
    const rawMovementAllowed = routeKey !== 'GameActions.onActions' ||
        (typeof packet.payload === 'string' && packet.payload.startsWith(mappings._meta.protocol.movement.requestPayloadPrefix));
    const isAuthorized = realm === 'auth' || (mode === 'structured'
        ? mappings._meta.protocol.structuredOutgoingMessages.includes(packet.message) && !!mappings.encoders[packet.message]
        : mappings._meta.protocol.rawOutgoingRoutes.includes(routeKey) && rawMovementAllowed);
    if (!isAuthorized) {
        throw new Error(`Outgoing Retro packet blocked: route '${routeKey}' is not authorized for this send mode by the versioned mapping. Open a recording session to investigate it.`);
    }
    if (mode === 'structured') {
        const marketSpec = Object.values(mappings._meta.protocol.marketOutgoing || {}).find(item => item.message === packet.message);
        if (marketSpec && (marketSpec.route !== routeKey || marketSpec.prefix !== packet._prefix)) {
            throw new Error(`Outgoing Retro packet blocked: market message '${packet.message}' does not match its exact mapped route/prefix.`);
        }
    }
    return { route: routeKey, mappingVersion: status.mappingVersion };
}

const S = (v) => (v === undefined || v === null ? '' : String(v));
const toHex = (v) => (typeof v === 'number' ? v.toString(16) : S(v));
const b1 = (v) => (v === true || v === 1 || v === '1' ? '1' : '0');
const aksMsg = (name) => name.replace(/^on/, '') + 'Message';
const encSpell = (s) => [S(s.spellId), S(s.level), S(s.position)].join('~');
const encFriend = (f, mappings) => [f.account, mappings?.friendStateCodes?.[f.state] || '0', f.name, S(f.level), S(f.alignment), S(f.guild), S(f.sex), S(f.gfxID)].join(';');
const num = (s) => { const n = Number(s); return Number.isNaN(n) ? s : n; };
const intOr = (s, d = -1) => { const n = parseInt(s, 10); return Number.isNaN(n) ? d : n; };
const hex = (s) => { const n = parseInt(s, 16); return Number.isNaN(n) ? s : n; };
const bool1 = (s) => s === '1';
const color = (s) => (s === '-1' || s === -1 || s === undefined) ? -1 : parseInt(s, 16);


function parseItem(raw) {
    if (!raw || raw.length === 0) return null;
    const f = raw.split('~');
    return {
        uid: hex(f[0]), templateId: hex(f[1]), quantity: hex(f[2]),
        position: f[3] && f[3].length ? hex(f[3]) : -1, stats: f[4] || '',
    };
}

function parseSpell(raw) {
    const f = raw.split('~');
    return { spellId: num(f[0]), level: num(f[1]), position: f[2] };
}

function parseAccessory(tok) {
    if (tok.indexOf('~') !== -1) {
        const a = tok.split('~');
        return { gfx: parseInt(a[0], 16), n: parseInt(a[1], 10), slot: Math.max(0, parseInt(a[2], 10) - 1) };
    }
    return { gfx: parseInt(tok, 16) };
}


function CharactersList(p) {
    const seg = p.split('|');
    const out = {
        subscription: num(seg[0]), subscriber: num(seg[0]) > 0,
        characterCount: num(seg[1]), characters: [],
    };
    for (let i = 2; i < seg.length; i++) {
        const f = seg[i].split(';');
        if (!f[0]) continue;
        out.characters.push({
            id: num(f[0]), name: f[1], level: num(f[2]), gfxID: f[3],
            color1: f[4], color2: f[5], color3: f[6],
            colorsDecoded: [color(f[4]), color(f[5]), color(f[6])],
            accessories: f[7] || '', merchant: bool1(f[8]), serverID: num(f[9]),
            isDead: bool1(f[10]), deathCount: num(f[11]), lvlMax: num(f[12]),
        });
    }
    return out;
}

function ServersList(p) {
    const seg = p.split('|');
    const out = { subscription: num(seg[0]), subscriber: num(seg[0]) > 0, servers: [] };
    for (let i = 1; i < seg.length; i++) {
        const f = seg[i].split(',');
        out.servers.push({ id: num(f[0]), charactersCount: num(f[1]) });
    }
    return out;
}

function Hosts(p) {
    return {
        servers: p.split('|').filter(Boolean).map((s) => {
            const f = s.split(';');
            return {
                id: num(f[0]),
                state: num(f[1]),
                completion: num(f[2]), isSelectable: bool1(f[3])
            };
        })
    };
}

function CharacterSelected(p) {
    const f = p.split('|');
    return {
        id: num(f[0]), name: f[1], level: f[2], guild: f[3], sex: f[4],
        gfxID: f[5], color1: f[6], color2: f[7], color3: f[8],
        items: (f[9] || '').split(';').filter(Boolean).map(parseItem),
    };
}

function AccountStats(p, mappings) {
    const seg = p.split('|');
    const xp = (seg[0] || '').split(',');
    const al = (seg[4] || '').split(',');
    let real = al[0], fake = al[0];
    if (String(al[0]).indexOf('~') !== -1) { const a = al[0].split('~'); real = a[0]; fake = a[1]; }
    const lp = (seg[5] || '').split(','), en = (seg[6] || '').split(',');
    const out = {
        xp: num(xp[0]), xpLow: num(xp[1]), xpHigh: num(xp[2]),
        kamas: num(seg[1]), statsPoints: num(seg[2]), spellPoints: num(seg[3]),
        alignment: num(real), fakeAlignment: num(fake), _alignToken: al[0], _alignFields: al.length,
        alignmentValue: num(al[1]),
        rankValue: num(al[2]), honour: num(al[3]), disgrace: num(al[4]), pvpEnabled: bool1(al[5]),
        life: num(lp[0]), lifeMax: num(lp[1]), energy: num(en[0]), energyMax: num(en[1]),
        initiative: num(seg[7]), prospecting: num(seg[8]),
        characteristics: {}, characteristicsById: {},
    };
    for (let id = 9; id <= 50 && id < seg.length; id++) {
        const c = (seg[id] || '').split(',');
        const e = { base: num(c[0]), equipment: num(c[1]), gift: num(c[2]), boost: num(c[3]) };
        out.characteristicsById[id] = e;
        const name = mappings?.statNames?.[id];
        if (name) out.characteristics[name] = e;
    }
    return out;
}

function SpellsList(p) {
    return { spells: p.split(';').filter((x) => x.length).map(parseSpell) };
}

function SpellBoost(p) {
    const f = p.split(';');
    return { spellId: num(f[0]), a: num(f[1]), b: num(f[2]) };
}

function UpgradeSpell(p) {
    return { spell: parseSpell(p) };
}

function ChangeOption(p) {
    return { canSeeAllSpells: p.charAt(0) === '+' };
}

function ItemsAdd(p) {
    const items = [];
    for (const g of p.split('*')) {
        const kind = g.charAt(0), data = g.substr(1);
        if (kind === 'O') data.split(';').forEach((d) => { const it = parseItem(d); if (it) items.push(it); });
        else if (kind === 'G') items.push({ kind: 'G', raw: data });
    }
    return { items };
}

function ItemsChange(p) {
    const items = [];
    p.split('*')
        .forEach((g) => g.split(';')
            .forEach((d) => {
                const it = parseItem(d); if (it) items.push(it);
            }));
    return { items };
}

function ItemsRemove(p) {
    return { uid: num(p) };
}

function ItemsQuantity(p) {
    const f = p.split('|');
    return { uid: num(f[0]), quantity: num(f[1]) };
}

function ItemsMovement(p) {
    const f = p.split('|');
    return { uid: num(f[0]), position: intOr(f[1], -1) };
}

function ExchangeLocalMovement(p) {
    const match = String(p || '').match(/^(?:O)?([+-])(\d+)\|(\d+)$/);
    return match ? { sign: match[1], uid: num(match[2]), quantity: num(match[3]) } : { payload: p };
}

function TextPayload(p) { return { payload: p }; }

function ItemsTool(p) {
    return { jobId: num(p) };
}

function ItemsWeight(p) {
    const reportedValues = String(p ?? '').split('|').map(value => {
        const field = String(value ?? '').trim();
        return field.length ? num(field) : null;
    });
    const current = reportedValues[0] ?? null;
    // Captured WeightMessage payloads report current load in field 0 and
    // the confirmed pod capacity in field 2. Retain the complete tuple so
    // the other fields are not discarded while their separate semantics are
    // unnecessary to the world-state weight display. Keep two-field payloads
    // compatible with older Retro captures.
    const max = reportedValues.length >= 3 ? (reportedValues[2] ?? null) : (reportedValues[1] ?? null);
    return {
        current, max,
        currentValue: current, maxValue: max,
        reportedValues
    };
}

function Accessories(p) {
    const f = p.split('|');
    return { spriteId: f[0], accessories: (f[1] || '').split(',').filter(Boolean).map(parseAccessory) };
}

function friendObj(raw) {
    const f = raw.split(';');
    let state = 'DISCONNECT';
    if (f[1] !== undefined) state = f[1] === '1' ? 'IN_SOLO' : (f[1] === '2' ? 'IN_MULTI' : 'IN_UNKNOW');
    return { account: f[0], state, name: f[2] !== undefined ? f[2] : f[0], level: f[3], alignment: num(f[4]), guild: f[5], sex: f[6], gfxID: f[7] };
}

function FriendsList(p) {
    return { friends: p.split('|').filter(Boolean).map(friendObj) };
}

function EnemiesList(p) {
    return { enemies: p.split('|').filter(Boolean).map(friendObj) };
}

function Spouse(p) {
    const f = p.split('|');
    return { name: f[0], gfx: f[1], color1: num(f[2]), color2: num(f[3]), color3: num(f[4]), mapID: num(f[5]), level: num(f[6]), isInFight: bool1(f[7]), isFollow: bool1(f[8]) };
}

function NotifyChange(p) {
    const f = p.split(';');
    return { id: f[0], online: f[1] === '1', name: f[2], level: f[3], alignment: num(f[4]), guild: f[5], sex: f[6], gfxID: f[7] };
}

function Skills(p) {
    return {
        jobs: p.split('|').filter(Boolean).map((j) => {
            const f = j.split(';');
            const skills = (f[1] || '').split(',').filter(Boolean).map((s) => { const k = s.split('~'); return { id: num(k[0]), a: num(k[1]), b: num(k[2]), c: num(k[3]), d: num(k[4]) }; });
            return { jobId: num(f[0]), skills };
        })
    };
}

function JobXP(p) {
    return {
        jobs: p.split('|').filter(Boolean).map((e) => {
            const f = e.split(';');
            return { jobId: num(f[0]), level: num(f[1]), xp: num(f[2]), xpMin: num(f[3]), xpMax: num(f[4]) };
        })
    };
}

function JobLevel(p) {
    const f = p.split('|');
    return { jobId: num(f[0]), level: num(f[1]) };
}

function JobRemove(p) {
    return { jobId: num(p) };
}

function JobOptions(p) {
    const f = p.split('|');
    return { jobId: num(f[0]), a: num(f[1]), b: num(f[2]) };
}

function InfosMessage(p) {
    const flag = p.charAt(0);
    return {
        mode: flag === '+' ? 'add' : 'set', messages: p.substr(1).split('|').map((r) => {
            const f = r.split(';'); return { id: num(f[0]), args: (f[1] || '').split('~') };
        })
    };
}

function InfosQuantity(p) {
    const f = p.split('|');
    return { id: f[0], quantity: f[1] };
}

function InfosObject(p) {
    const f = p.split('|');
    return { id: f[0], add: (f[1] || '').charAt(0) === '+', data: (f[1] || '').substr(1) };
}

function InfoCompass(p) {
    const f = p.split('|');
    return { x: num(f[0]), y: num(f[1]) };
}

function LifeTimer(p) {
    return { value: num(p) };
}

function EmotesUse(p) {
    const f = p.split('|');
    return { spriteId: f[0], emote: num(f[1]), timer: num(f[2]) };
}

function EmotesList(p) {
    const f = p.split('|');
    return { a: num(f[0]), b: num(f[1]) };
}

function EmotesAddRemove(p) {
    const f = p.split('|');
    return { id: num(f[0]), disabled: f[1] === '0' };
}

function EmotesDirection(p) {
    const f = p.split('|');
    return { spriteId: f[0], direction: num(f[1]) };
}

function ChatMsg(p) {
    const channel = p.charAt(0);
    const body = p.charAt(0) !== '|' ? p.substr(2) : p.substr(1);
    const f = body.split('|');
    return { channel, senderName: f[0], senderId: f[1], message: f[2], extra: f[3], fields: f };
}
function Smiley(p) {
    const f = p.split('|');
    return { spriteId: f[0], smileyId: num(f[1]) };
}

function Generic(p) {
    return { payload: p, segments: p === '' ? [] : p.split('|').map((s) => (s.indexOf(';') !== -1 ? s.split(';') : s)) };
}

function BigStoreTypeItemsRequest(p) {
    return { typeId: num(p) };
}

function BigStoreTypeItemsList(p) {
    const [typeId, rawTemplateIds = ''] = String(p || '').split('|');
    return { typeId: num(typeId), templateIds: rawTemplateIds.split(';').filter(Boolean).map(num) };
}

function BigStoreItemsList(p) {
    const [templateId, ...rows] = String(p || '').split('|');
    const offers = rows.filter(Boolean).map(row => {
        const fields = row.split(';');
        const priceTiers = fields.slice(2, -1).map(value => {
            const pair = value.split(',');
            return { price: num(pair[0]), auxiliaryValue: num(pair[1]) };
        });
        return {
            listingUid: num(fields[0]), stats: fields[1] || '',
            priceTiers, templateId: num(fields[fields.length - 1])
        };
    }).filter(offer => Number.isSafeInteger(offer.listingUid) && Number.isSafeInteger(offer.templateId));
    return { templateId: num(templateId), offers };
}

function BigStoreAveragePrice(p) {
    const [templateId, averagePrice] = String(p || '').split('|');
    return { templateId: num(templateId), averagePrice: num(averagePrice) };
}

function BigStoreBuy(p) {
    const [listingUid, quantity, price] = String(p || '').split('|');
    return { listingUid: num(listingUid), quantity: num(quantity), price: num(price) };
}

function BigStoreItemsMovement(p) {
    const [movement = '', templateId, stats = '', ...priceValues] = String(p || '').split('|');
    const sign = movement.charAt(0);
    const listingUid = num(movement.slice(1));
    const priceTiers = priceValues.map(value => {
        const pair = value.split(',');
        return { price: num(pair[0]), auxiliaryValue: num(pair[1]) };
    });
    return {
        sign: ['+', '-'].includes(sign) ? sign : null, listingUid, templateId: num(templateId), stats,
        priceTiers
    };
}

function BigStoreOpenRequest(p) {
    const value = String(p || '').replace(/\r?\n$/, '');
    const [requestType, targetId] = value.split('|');
    return { requestType: num(requestType), targetId: num(targetId) };
}

function Actions(p) {
    const match = String(p || '').replace(/\r?\n$/, '').match(/^500(\d+);(\d+)$/);
    if (!match) return Generic(p);
    return {
        actionCode: 500,
        interactiveElementId: num(match[1]),
        skillId: num(match[2])
    };
}

function resolveCore(packet, CORE) {
    const t = packet.charAt(0), a = packet.charAt(1);
    let node = CORE[t];
    if (!node) return null;
    if (node['*'] && !node[a]) node = { '*': node['*'] };
    let rule = node[a] !== undefined ? node[a] : node['*'];
    while (rule && typeof rule === 'object' && rule.sub) {
        const k = packet.charAt(rule.subIndex);
        rule = rule.sub[k] !== undefined ? rule.sub[k] : rule.sub['*'];
    }
    return rule || null;
}

function requireMaps(mappings) {
    if (!mappings || !mappings.coreRoutes || !mappings.handlers || !mappings.types) {
        throw new Error('UnpackPacket/PackPacket: a valid mappings object (packet-map.json) must be passed in');
    }
    return { CORE: mappings.coreRoutes, HANDLERS: mappings.handlers, TYPES: mappings.types };
}

function UnpackPacket(packetStr, mappings) {
    const { CORE, HANDLERS, TYPES } = requireMaps(mappings);
    
    if (typeof packetStr !== 'string' || packetStr.length < 1) {
        return { ok: false, message: 'UnknownMessage', error: true, reason: 'empty', raw: packetStr };
    }
    const type = packetStr.charAt(0), action = packetStr.charAt(1), header = packetStr.slice(0, 2);

    let handlerKey = null, aksLevel = null;
    const rule = resolveCore(packetStr, CORE);
    if (typeof rule === 'string') handlerKey = rule;
    else if (rule && rule.aks) aksLevel = rule;

    if (aksLevel) {
        const start = aksLevel.payloadStart || 0;
        return {
            ok: true, error: false, header, type, action, manager: 'aks', handler: aksLevel.aks,
            message: aksLevel.aks.replace(/^on/, '') + 'Message',
            _prefix: packetStr.slice(0, start || (action ? 2 : 1)),
            payload: start ? packetStr.slice(start) : '',
            raw: packetStr
        };
    }

    const h = handlerKey ? HANDLERS[handlerKey] : null;
    if (!h) {
        const manager = TYPES[type];
        if (!manager) return { ok: false, message: 'UnknownMessage', header, type, action, raw: packetStr };
        const payload = packetStr.slice(2);
        const result = { ok: true, error: false, header, type, action, manager, handler: null, message: 'Unknown' + manager + 'Message', _prefix: packetStr.slice(0, 2), payload };
        Object.assign(result, Generic(payload));
        return result;
    }

    const error = h.errorFlag ? packetStr.charAt(2) === 'E' : false;
    const start = h.payloadStart != null ? h.payloadStart : 2;
    const payload = h.payloadStart != null ? packetStr.slice(h.payloadStart) : '';
    const result = { ok: !error, error, header, type, action, manager: h.manager, handler: h.method, message: h.message, _prefix: packetStr.slice(0, start), payload };
    const parserId = mappings.parsers?.[h.message];
    const parser = parserId && PARSER_IMPLEMENTATIONS[parserId];
    if (parserId && !parser) throw new Error(`Missing Retro parser implementation '${parserId}' in the versioned mapping runtime.`);
    Object.assign(result, parser ? parser(payload, mappings) : Generic(payload));
    return result;
}

function encItem(it) {
    if (!it) return '';
    const pos = (it.position === -1 || it.position === undefined) ? '' : toHex(it.position);
    return [toHex(it.uid), toHex(it.templateId), toHex(it.quantity), pos, S(it.stats)].join('~');
}

function encAccessory(a) {
    if (a.slot !== undefined || a.n !== undefined) return [a.gfx.toString(16), S(a.n), S((a.slot || 0) + 1)].join('~');
    return a.gfx.toString(16);
}

function getReverse(CORE, HANDLERS) {
    if (_reverseCache.has(CORE))
        return _reverseCache.get(CORE);

    const rev = {};

    const record = (msg, chars, payloadStart, errorFlag) => {
        if (!(msg in rev)) rev[msg] = { chars, payloadStart, errorFlag };
    };

    function walkSub(node, chars) {
        for (const sk of Object.keys(node.sub)) {
            const v = node.sub[sk];
            const cc = sk === '*' ? chars.slice() : chars.concat([{ index: node.subIndex, char: sk }]);
            if (typeof v === 'string') {
                const h = HANDLERS[v];
                if (h) record(h.message, cc, h.payloadStart != null ? h.payloadStart : 2, h.errorFlag);
            } else if (v && v.aks) {
                record(aksMsg(v.aks), cc, v.payloadStart || 0, false);
            } else if (v && v.sub) {
                walkSub(v, cc);
            }
        }
    }
    for (const t of Object.keys(CORE)) {
        const top = CORE[t];
        const baseT = [{ index: 0, char: t }];
        for (const a of Object.keys(top)) {
            const v = top[a];
            const chars = a === '*' ? baseT.slice() : baseT.concat([{ index: 1, char: a }]);
            if (typeof v === 'string') {
                const h = HANDLERS[v];
                if (h) record(h.message, chars, h.payloadStart != null ? h.payloadStart : 2, h.errorFlag);
            } else if (v && v.aks) {
                record(aksMsg(v.aks), chars, v.payloadStart || 0, false);
            } else if (v && v.sub) {
                walkSub(v, chars);
            }
        }
    }
    _reverseCache.set(CORE, rev);
    return rev;
}

function buildPrefix(route, error) {
    const len = route.payloadStart || 0;
    const arr = new Array(len).fill(null);
    for (const c of route.chars) if (c.index < len) arr[c.index] = c.char;
    for (let i = 0; i < len; i++) if (arr[i] === null) arr[i] = error ? 'E' : 'K';
    return arr.join('');
}

function PackPacket(obj, mappings) {
    const { CORE, HANDLERS } = requireMaps(mappings);
    if (!obj || typeof obj !== 'object' || !obj.message) throw new Error('Unmapped message type');
    const REVERSE = getReverse(CORE, HANDLERS);
    const route = REVERSE[obj.message];
    if (!route) throw new Error('Unmapped message type');

    let payload;
    const encoderId = mappings.encoders?.[obj.message];
    const enc = encoderId && ENCODER_IMPLEMENTATIONS[encoderId];
    if (encoderId && !enc) throw new Error(`Missing Retro encoder implementation '${encoderId}' in the versioned mapping runtime.`);
    if (enc) payload = enc(obj);
    else if (typeof obj.payload === 'string') payload = obj.payload;
    else throw new Error('Unmapped message type');

    const prefix = (typeof obj._prefix === 'string' && obj._prefix.length >= 1)
        ? obj._prefix
        : buildPrefix(route, !!obj.error);

    const outgoingSpecs = [
        ...Object.values(mappings._meta?.protocol?.smithmagicOutgoing || {}),
        ...Object.values(mappings._meta?.protocol?.marketOutgoing || {})
    ].filter(spec => spec?.message === obj.message);
    if (outgoingSpecs.length && !outgoingSpecs.some(spec => spec.prefix === prefix &&
        resolveCore(spec.prefix, CORE) === spec.route)) {
        throw new Error(`Mapped message '${obj.message}' requires its exact authorized outgoing prefix.`);
    }

    return prefix + payload;
}


const PARSER_IMPLEMENTATIONS = {
    charactersList: CharactersList,
    serversList: ServersList,
    hosts: Hosts,
    characterSelected: CharacterSelected,
    accountStats: AccountStats,
    spellsList: SpellsList,
    spellBoost: SpellBoost,
    upgradeSpell: UpgradeSpell,
    changeOption: ChangeOption,
    itemsAdd: ItemsAdd,
    itemsChange: ItemsChange,
    itemsRemove: ItemsRemove,
    itemsQuantity: ItemsQuantity,
    itemsMovement: ItemsMovement,
    localMovement: ExchangeLocalMovement,
    textPayload: TextPayload,
    itemsTool: ItemsTool,
    itemsWeight: ItemsWeight,
    accessories: Accessories,
    friendsList: FriendsList,
    enemiesList: EnemiesList,
    spouse: Spouse,
    notifyChange: NotifyChange,
    skills: Skills,
    jobXP: JobXP,
    jobLevel: JobLevel,
    jobRemove: JobRemove,
    jobOptions: JobOptions,
    infosMessage: InfosMessage,
    infosQuantity: InfosQuantity,
    infosObject: InfosObject,
    infoCompass: InfoCompass,
    lifeTimer: LifeTimer,
    emotesUse: EmotesUse,
    emotesList: EmotesList,
    emotesAddRemove: EmotesAddRemove,
    emotesDirection: EmotesDirection,
    chatMessage: ChatMsg,
    smiley: Smiley,
    actions: Actions,
    bigStoreOpenRequest: BigStoreOpenRequest,
    bigStoreTypeItemsRequest: BigStoreTypeItemsRequest,
    bigStoreTypeItemsList: BigStoreTypeItemsList,
    bigStoreItemsList: BigStoreItemsList,
    bigStoreAveragePrice: BigStoreAveragePrice,
    bigStoreBuy: BigStoreBuy,
    bigStoreItemsMovement: BigStoreItemsMovement,
};

const ENCODER_IMPLEMENTATIONS = {
    charactersList: (o) => {
        const head = [S(o.subscription), S(o.characterCount)];
        const chars = (o.characters || []).map((c) => [
            S(c.id), S(c.name), S(c.level), S(c.gfxID),
            S(c.color1), S(c.color2), S(c.color3),
            S(c.accessories), b1(c.merchant), S(c.serverID), b1(c.isDead), S(c.deathCount), S(c.lvlMax),
        ].join(';'));
        return head.concat(chars).join('|');
    },
    serversList: (o) => [S(o.subscription)].concat((o.servers || []).map((s) => `${S(s.id)},${S(s.charactersCount)}`)).join('|'),
    hosts: (o) => (o.servers || []).map((s) => [S(s.id), S(s.state), S(s.completion), b1(s.isSelectable)].join(';')).join('|'),
    characterSelected: (o) => [
        S(o.id), S(o.name), S(o.level), S(o.guild), S(o.sex), S(o.gfxID), S(o.color1), S(o.color2), S(o.color3),
        (o.items || []).map(encItem).join(';'),
    ].join('|'),
    accountStats: (o) => {
        const align = (o._alignToken !== undefined) ? o._alignToken
            : ((o.fakeAlignment !== undefined && o.fakeAlignment !== o.alignment) ? `${S(o.alignment)}~${S(o.fakeAlignment)}` : S(o.alignment));
        const alignFields = [align, S(o.alignmentValue), S(o.rankValue), S(o.honour), S(o.disgrace), b1(o.pvpEnabled)];
        const alignSeg = (o._alignFields ? alignFields.slice(0, o._alignFields) : alignFields).join(',');
        const seg = [
            [S(o.xp), S(o.xpLow), S(o.xpHigh)].join(','),
            S(o.kamas), S(o.statsPoints), S(o.spellPoints),
            alignSeg,
            [S(o.life), S(o.lifeMax)].join(','),
            [S(o.energy), S(o.energyMax)].join(','),
            S(o.initiative), S(o.prospecting),
        ];
        for (let id = 9; id <= 50; id++) {
            const c = (o.characteristicsById && o.characteristicsById[id]) || { base: 0, equipment: 0, gift: 0, boost: 0 };
            seg.push([S(c.base), S(c.equipment), S(c.gift), S(c.boost)].join(','));
        }
        return seg.join('|');
    },
    spellsList: (o) => (o.spells || []).map(encSpell).join(';'),
    spellBoost: (o) => [S(o.spellId), S(o.a), S(o.b)].join(';'),
    upgradeSpell: (o) => encSpell(o.spell),
    changeOption: (o) => (o.canSeeAllSpells ? '+' : '-'),
    itemsAdd: (o) => '*O' + (o.items || []).filter((i) => i && i.kind !== 'G').map(encItem).join(';'),
    itemsChange: (o) => (o.items || []).map(encItem).join(';'),
    itemsRemove: (o) => S(o.uid),
    itemsQuantity: (o) => `${S(o.uid)}|${S(o.quantity)}`,
    itemsMovement: (o) => `${S(o.uid)}|${o.position === -1 ? '' : S(o.position)}`,
    localMovement: (o) => {
        const sign = S(o.sign), uid = Number(o.uid), quantity = Number(o.quantity);
        if (!['+', '-'].includes(sign) || !Number.isSafeInteger(uid) || uid < 0 || !Number.isSafeInteger(quantity) || quantity < 1) {
            throw new Error('LocalMovementMessage requires sign, current UID, and positive quantity fields.');
        }
        return `${sign}${uid}|${quantity}`;
    },
    subwayUse: (o) => {
        const mapId = Number(o.mapId);
        if (!Number.isSafeInteger(mapId) || mapId < 0) throw new Error('SubwayUseErrorMessage requires an observed non-negative destination map ID.');
        return S(mapId);
    },
    dialogCreate: (o) => {
        const dialogId = Number(o.dialogId);
        if (dialogId !== -6) throw new Error('DialogCreateMessage is authorized here only for the recorded bank dialog ID -6.');
        return S(dialogId);
    },
    dialogReply: (o) => {
        const questionId = Number(o.questionId), replyId = Number(o.replyId);
        if (!Number.isSafeInteger(questionId) || questionId < 0 || !Number.isSafeInteger(replyId) || replyId < 0) {
            throw new Error('DialogReplyMessage requires a live question ID and listed reply ID.');
        }
        return `${S(questionId)}|${S(replyId)}`;
    },
    emptyText: () => '',
    itemsTool: (o) => S(o.jobId),
    itemsWeight: (o) => Array.isArray(o.reportedValues)
        ? o.reportedValues.map(S).join('|')
        : `${S(o.currentValue ?? o.current)}|${S(o.maxValue ?? o.max)}`,
    accessories: (o) => `${S(o.spriteId)}|` + (o.accessories || []).map(encAccessory).join(','),
    friendsList: (o, mappings) => (o.friends || []).map(friend => encFriend(friend, mappings)).join('|'),
    enemiesList: (o, mappings) => (o.enemies || []).map(friend => encFriend(friend, mappings)).join('|'),
    spouse: (o) => [S(o.name), S(o.gfx), S(o.color1), S(o.color2), S(o.color3), S(o.mapID), S(o.level), b1(o.isInFight), b1(o.isFollow)].join('|'),
    notifyChange: (o) => [S(o.id), o.online ? '1' : '0', S(o.name), S(o.level), S(o.alignment), S(o.guild), S(o.sex), S(o.gfxID)].join(';'),
    skills: (o) => (o.jobs || []).map((j) => `${S(j.jobId)};` + (j.skills || []).map((s) => [S(s.id), S(s.a), S(s.b), S(s.c), S(s.d)].join('~')).join(',')).join('|'),
    jobXP: (o) => (o.jobs || []).map((j) => [S(j.jobId), S(j.level), S(j.xp), S(j.xpMin), S(j.xpMax)].join(';')).join('|'),
    jobLevel: (o) => `${S(o.jobId)}|${S(o.level)}`,
    jobRemove: (o) => S(o.jobId),
    jobOptions: (o) => [S(o.jobId), S(o.a), S(o.b)].join('|'),
    infosMessage: (o) => (o.mode === 'add' ? '+' : '-') + (o.messages || []).map((m) => `${S(m.id)};` + (m.args || []).join('~')).join('|'),
    infosQuantity: (o) => `${S(o.id)}|${S(o.quantity)}`,
    infosObject: (o) => `${S(o.id)}|${o.add ? '+' : '-'}${S(o.data)}`,
    infoCompass: (o) => `${S(o.x)}|${S(o.y)}`,
    lifeTimer: (o) => S(o.value),
    emotesUse: (o) => [S(o.spriteId), S(o.emote), S(o.timer)].join('|'),
    emotesList: (o) => `${S(o.a)}|${S(o.b)}`,
    emotesAddRemove: (o) => `${S(o.id)}|${o.disabled ? '0' : '1'}`,
    emotesDirection: (o) => `${S(o.spriteId)}|${S(o.direction)}`,
    actions: (o) => {
        const actionCode = Number(o.actionCode);
        const interactiveElementId = Number(o.interactiveElementId);
        const skillId = Number(o.skillId);
        if (actionCode !== 500 || !Number.isSafeInteger(interactiveElementId) || interactiveElementId < 0 ||
            !Number.isSafeInteger(skillId) || skillId < 1) {
            throw new Error('ActionsMessage currently supports only the observed smithmagic action 500 with an interactive element ID and skill ID.');
        }
        return `500${interactiveElementId};${skillId}`;
    },
    chatMessage: (o) => {
        const body = [S(o.senderName), S(o.senderId), S(o.message), S(o.extra)].filter((x, i) => !(i === 3 && x === '')).join('|');
        return o.channel + (o.channel !== '|' ? '|' : '') + body;
    },
    smiley: (o) => `${S(o.spriteId)}|${S(o.smileyId)}`,
    bigStoreOpenRequest: (o) => {
        if (Number(o.requestType) !== 1 || Number(o.targetId) !== -1) {
            throw new Error('RequestMessage is authorized here only for observed Big Store request type 1 and target -1.');
        }
        return `${S(o.requestType)}|${S(o.targetId)}`;
    },
    bigStoreTypeItemsRequest: (o) => {
        if (Number(o.typeId) !== 78) throw new Error('BigStoreTypeItemsRequestMessage is mapped only for observed rune item type 78.');
        return S(o.typeId);
    },
    bigStoreItemsList: (o) => {
        const templateId = Number(o.templateId);
        if (!Number.isSafeInteger(templateId) || templateId < 0) throw new Error('BigStoreItemsListMessage requires a templateId.');
        return S(templateId);
    },
    bigStoreAveragePrice: (o) => {
        const templateId = Number(o.templateId);
        if (!Number.isSafeInteger(templateId) || templateId < 0) throw new Error('ItemMiddlePriceInBigStoreMessage requires a templateId.');
        return S(templateId);
    },
    bigStoreBuy: (o) => {
        const listingUid = Number(o.listingUid), quantity = Number(o.quantity), price = Number(o.price);
        // ECK11 advertises 1/10/100-unit purchase tiers; EHB quantity selects
        // the tier (1/2/3), rather than carrying the number of runes directly.
        if (!Number.isSafeInteger(listingUid) || listingUid < 0 || ![1, 2, 3].includes(quantity) ||
            !Number.isSafeInteger(price) || price < 1) {
            throw new Error('BigStoreBuyMessage requires a current listing UID, observed 1/10/100 tier selector (1–3), and positive total price.');
        }
        return [S(listingUid), S(quantity), S(price)].join('|');
    },
};

const _reverseCache = new WeakMap();

module.exports = {
    UnpackPacket, PackPacket, resolveCore, getReverse,
    CharactersList, ServersList, Hosts, CharacterSelected, AccountStats,
    SpellsList, ItemsAdd, FriendsList, Skills, parseItem, parseSpell, resolveActiveMapping,
    MAPPING_REVISION, mappingStatus, assertVersionedOutgoing,
    PARSER_IMPLEMENTATIONS, ENCODER_IMPLEMENTATIONS,
};
