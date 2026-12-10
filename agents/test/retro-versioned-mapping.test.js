'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const path = require('node:path');
const sourceMappings = require('../../app/assets/retroMappings.json');
const RetroPacket = require('../../core/net/mapping/retro');

class FakeNet extends EventEmitter {
    constructor() {
        super();
        this.options = { hostname: 'dofusretro-ga-test.ankama-games.com' };
        this.connected = true;
        this.sent = [];
    }
    async sendToTarget(packet) { this.sent.push(packet); }
}

function createRetroClientClass() {
    const originalLoad = Module._load;
    try {
        Module._load = function (request, parent, isMain) {
            if (request === '../../proxy' && parent.filename.endsWith(`${path.sep}retro.js`)) return { GameProcessNetClient: FakeNet };
            return originalLoad.apply(this, arguments);
        };
        return require('../../core/net/games/retro');
    } finally { Module._load = originalLoad; }
}

test('Retro mapping file declares its shared static revision and parses mapped routes', () => {
    const mappings = JSON.parse(JSON.stringify(sourceMappings));
    assert.equal(mappings._meta.mappingRevision, RetroPacket.MAPPING_REVISION);
    assert.equal(mappings._meta.clientVersionScope, 'all');
    assert.equal(RetroPacket.mappingStatus(mappings).verified, true);
    const resolved = RetroPacket.resolveActiveMapping({
        types: mappings.types, coreRoutes: mappings.coreRoutes, handlers: mappings.handlers
    }, mappings);
    assert.equal(resolved.replaced, true);
    assert.equal(resolved.status.verified, true);
    assert.equal(resolved.mappings._meta.mappingRevision, 'retro-static-v8');
    assert.throws(() => RetroPacket.resolveActiveMapping({}, {}), /No compatible versioned Retro mapping/);
    const packet = RetroPacket.UnpackPacket('GA001abb', mappings);
    assert.equal(RetroPacket.assertVersionedOutgoing(packet, mappings).route, 'GameActions.onActions');
    const openRequest = RetroPacket.UnpackPacket('GA500356;164\n', mappings);
    assert.equal(openRequest.actionCode, 500);
    assert.equal(openRequest.interactiveElementId, 356);
    assert.equal(openRequest.skillId, 164);
    assert.equal(RetroPacket.assertVersionedOutgoing(openRequest, mappings, { mode: 'structured' }).route, 'GameActions.onActions');
    assert.equal(RetroPacket.PackPacket({
        message: 'ActionsMessage', _prefix: 'GA', actionCode: 500, interactiveElementId: 356, skillId: 164
    }, mappings), 'GA500356;164');
    const genericOpenRequest = RetroPacket.UnpackPacket('GA500356;163\n', mappings);
    assert.equal(genericOpenRequest.actionCode, 500);
    assert.equal(genericOpenRequest.interactiveElementId, 356);
    assert.equal(genericOpenRequest.skillId, 163);
    assert.equal(RetroPacket.PackPacket({
        message: 'ActionsMessage', _prefix: 'GA', actionCode: 500, interactiveElementId: 356, skillId: 163
    }, mappings), 'GA500356;163');
    const weight = RetroPacket.UnpackPacket('Ow8550|650|12561|6100', mappings);
    assert.equal(weight.manager, 'Items');
    assert.equal(weight.handler, 'onWeight');
    assert.equal(weight.current, 8550);
    assert.equal(weight.max, 12561);
    assert.equal(weight.currentValue, 8550);
    assert.equal(weight.maxValue, 12561);
    assert.deepEqual(weight.reportedValues, [8550, 650, 12561, 6100]);
    assert.equal(RetroPacket.PackPacket(weight, mappings), 'Ow8550|650|12561|6100');
    assert.deepEqual(mappings._meta.protocol.stateFieldMappings.inventoryWeight.fieldIndexes, {
        currentValue: 0, maxValue: 2
    });
    assert.equal(mappings._meta.protocol.stateFieldMappings.inventoryWeight.updatePolicy, 'replace_on_every_server_message');
    const legacyWeight = RetroPacket.UnpackPacket('Ow8550|12561', mappings);
    assert.deepEqual([legacyWeight.current, legacyWeight.max], [8550, 12561]);
    const incompleteWeight = RetroPacket.UnpackPacket('Ow8550|650||6100', mappings);
    assert.equal(incompleteWeight.current, 8550);
    assert.equal(incompleteWeight.max, null);
    assert.deepEqual(incompleteWeight.reportedValues, [8550, 650, null, 6100]);
    assert.equal(RetroPacket.PackPacket(incompleteWeight, mappings), 'Ow8550|650||6100');
    assert.deepEqual(mappings._meta.protocol.smithmagicOutgoing.open_item.fields, {
        interactiveElementId: 'interactiveElementId', skillId: 'skillId'
    });
    const putPacket = RetroPacket.UnpackPacket('EMO+250432938|1', mappings);
    assert.equal(putPacket.sign, '+');
    assert.equal(putPacket.uid, 250432938);
    assert.equal(putPacket.quantity, 1);
    assert.equal(RetroPacket.assertVersionedOutgoing(putPacket, mappings, { mode: 'structured' }).route, 'Exchange.onLocalMovement');
    assert.equal(RetroPacket.PackPacket({
        message: 'LocalMovementMessage', _prefix: 'EMO', sign: '+', uid: 250432938, quantity: 1
    }, mappings), 'EMO+250432938|1');
    const bankWithdraw = RetroPacket.UnpackPacket('EMO-41535668|10', mappings);
    assert.equal(bankWithdraw.sign, '-');
    assert.equal(bankWithdraw.uid, 41535668);
    assert.equal(bankWithdraw.quantity, 10);
    assert.equal(RetroPacket.assertVersionedOutgoing(bankWithdraw, mappings, { mode: 'structured' }).route, 'Exchange.onLocalMovement');
    assert.equal(RetroPacket.PackPacket({
        message: 'LocalMovementMessage', _prefix: 'EMO', sign: '-', uid: 41535668, quantity: 10
    }, mappings), 'EMO-41535668|10');
    const zaapiUse = RetroPacket.UnpackPacket('Wu4308', mappings);
    assert.equal(zaapiUse.manager, 'Subway');
    assert.equal(RetroPacket.assertVersionedOutgoing(zaapiUse, mappings, { mode: 'structured' }).route, 'Subway.onUseError');
    assert.equal(RetroPacket.PackPacket({ message: 'SubwayUseErrorMessage', _prefix: 'Wu', mapId: 4308 }, mappings), 'Wu4308');
    const bankDialogOpen = RetroPacket.UnpackPacket('DC-6', mappings);
    assert.equal(bankDialogOpen.manager, 'Dialog');
    assert.equal(RetroPacket.assertVersionedOutgoing(bankDialogOpen, mappings, { mode: 'structured' }).route, 'Dialog.onCreate');
    assert.equal(RetroPacket.PackPacket({ message: 'DialogCreateMessage', _prefix: 'DC', dialogId: -6 }, mappings), 'DC-6');
    const bankDialogReply = RetroPacket.UnpackPacket('DR318|259', mappings);
    assert.equal(RetroPacket.assertVersionedOutgoing(bankDialogReply, mappings, { mode: 'structured' }).route, 'Dialog.onReply');
    assert.equal(RetroPacket.PackPacket({ message: 'DialogReplyMessage', _prefix: 'DR', questionId: 318, replyId: 259 }, mappings), 'DR318|259');
    const fusePacket = RetroPacket.UnpackPacket('EK', mappings);
    assert.equal(RetroPacket.assertVersionedOutgoing(fusePacket, mappings, { mode: 'structured' }).route, 'Exchange.onReady');
    assert.equal(RetroPacket.PackPacket({ message: 'ExchangeReadyMessage' }, mappings), 'EK');

    const marketOpen = RetroPacket.UnpackPacket('ER11|-1', mappings);
    assert.equal(marketOpen.requestType, 1);
    assert.equal(marketOpen.targetId, -1);
    assert.equal(RetroPacket.assertVersionedOutgoing(marketOpen, mappings, { mode: 'structured' }).route, 'Exchange.onRequest');
    assert.equal(RetroPacket.PackPacket({ message: 'RequestMessage', _prefix: 'ER1', requestType: 1, targetId: -1 }, mappings), 'ER11|-1');
    const typeList = RetroPacket.UnpackPacket('EHT78', mappings);
    assert.equal(typeList.typeId, 78);
    assert.equal(RetroPacket.assertVersionedOutgoing(typeList, mappings, { mode: 'structured' }).route, 'Exchange.onBigStoreTypeItemsRequest');
    assert.equal(RetroPacket.PackPacket({ message: 'BigStoreTypeItemsRequestMessage', _prefix: 'EHT', typeId: 78 }, mappings), 'EHT78');
    const runeTypes = RetroPacket.UnpackPacket('EHL78|1557;1549;7436', mappings);
    assert.equal(runeTypes.typeId, 78);
    assert.deepEqual(runeTypes.templateIds, [1557, 1549, 7436]);
    const itemsList = RetroPacket.UnpackPacket('EHl1557', mappings);
    assert.equal(itemsList.templateId, 1557);
    assert.equal(RetroPacket.PackPacket({ message: 'BigStoreItemsListMessage', _prefix: 'EHl', templateId: 1557 }, mappings), 'EHl1557');
    const offers = RetroPacket.UnpackPacket('EHl1557|21813224;6f#1##;389999,0;3878885,0;39999999,0;1557', mappings);
    assert.deepEqual(offers.offers[0], {
        listingUid: 21813224, stats: '6f#1##',
        priceTiers: [{ price: 389999, auxiliaryValue: 0 }, { price: 3878885, auxiliaryValue: 0 }, { price: 39999999, auxiliaryValue: 0 }],
        templateId: 1557
    });
    const averagePrice = RetroPacket.UnpackPacket('EHP1557|391227', mappings);
    assert.equal(averagePrice.averagePrice, 391227);
    assert.equal(RetroPacket.PackPacket({ message: 'ItemMiddlePriceInBigStoreMessage', _prefix: 'EHP', templateId: 1557 }, mappings), 'EHP1557');
    const buy = RetroPacket.UnpackPacket('EHB21813224|1|389999', mappings);
    assert.deepEqual([buy.listingUid, buy.quantity, buy.price], [21813224, 1, 389999]);
    assert.equal(RetroPacket.assertVersionedOutgoing(buy, mappings, { mode: 'structured' }).route, 'Exchange.onBigStoreBuy');
    assert.equal(RetroPacket.PackPacket({ message: 'BigStoreBuyMessage', _prefix: 'EHB', listingUid: 21813224, quantity: 1, price: 389999 }, mappings), 'EHB21813224|1|389999');
    assert.equal(RetroPacket.PackPacket({ message: 'BigStoreBuyMessage', _prefix: 'EHB', listingUid: 21706, quantity: 2, price: 4817 }, mappings), 'EHB21706|2|4817');
    assert.equal(RetroPacket.PackPacket({ message: 'BigStoreBuyMessage', _prefix: 'EHB', listingUid: 11103, quantity: 3, price: 75848 }, mappings), 'EHB11103|3|75848');
    assert.deepEqual(RetroPacket.UnpackPacket('EHm+21813224|1557|6f#1##|389999,0', mappings), {
        ok: true, error: false, header: 'EH', type: 'E', action: 'H', manager: 'Exchange',
        handler: 'onBigStoreItemsMovement', message: 'BigStoreItemsMovementMessage', _prefix: 'EHm',
        payload: '+21813224|1557|6f#1##|389999,0', sign: '+', listingUid: 21813224, templateId: 1557,
        stats: '6f#1##', priceTiers: [{ price: 389999, auxiliaryValue: 0 }]
    });
    assert.throws(() => RetroPacket.PackPacket({ message: 'BigStoreBuyMessage', _prefix: 'EHl', listingUid: 21813224, quantity: 1, price: 389999 }, mappings), /exact authorized outgoing prefix/);
    assert.throws(() => RetroPacket.PackPacket({ message: 'BigStoreBuyMessage', _prefix: 'EHB', listingUid: 21813224, quantity: 4, price: 779998 }, mappings), /tier selector/);
});

test('Retro network client blocks sends without the versioned mapping or a mapped route', async () => {
    const DofusRetroClient = createRetroClientClass();
    const mapping = JSON.parse(JSON.stringify(sourceMappings));
    const status = RetroPacket.mappingStatus(mapping);
    const network = new FakeNet();
    const client = new DofusRetroClient({}, network, { mappings: mapping, protocolStatus: status });
    assert.equal(client.mappings, mapping);
    assert.equal(client.mappingStatus.verified, true);

    await assert.rejects(client.sendRaw(Buffer.from('ZZunknown')), /versioned mapping/);
    assert.equal(network.sent.length, 0);
    await assert.rejects(client.sendRaw(Buffer.from('GA500356;164')), /not authorized/);
    assert.equal(network.sent.length, 0);
    await assert.rejects(client.sendRaw(Buffer.from('EHB21813224|1|389999')), /not authorized/);
    assert.equal(network.sent.length, 0);
    await client.sendRaw(Buffer.from('GA001abb'));
    assert.equal(network.sent.length, 1);
    await assert.rejects(client.send({ message: 'ChatMessageMessage', channel: '*', senderName: '', senderId: '0', message: 'hello' }), /Unmapped message type/);
    assert.equal(network.sent.length, 1);

    const preparedNetwork = new FakeNet();
    const preparedClient = new DofusRetroClient({
        electronChannel: { evaluate: async (_fn, text) => Buffer.from(text, 'utf8').toString('hex') }
    }, preparedNetwork, { mappings: mapping, protocolStatus: status });
    await preparedClient.sendMappedRaw('GA001abb', status.mappingVersion);
    assert.deepEqual(preparedNetwork.sent[0], Buffer.from('GA001abb\n\0', 'utf8'));
    await preparedClient.send('ActionsMessage', {
        message: 'ActionsMessage', _prefix: 'GA', actionCode: 500, interactiveElementId: 356, skillId: 164
    });
    assert.deepEqual(preparedNetwork.sent[1], Buffer.from('GA500356;164\n\0', 'utf8'));
    await preparedClient.send('LocalMovementMessage', {
        message: 'LocalMovementMessage', _prefix: 'EMO', sign: '+', uid: 250432938, quantity: 1
    });
    assert.deepEqual(preparedNetwork.sent[2], Buffer.from('EMO+250432938|1\n\0', 'utf8'));
    await preparedClient.send('ExchangeReadyMessage', { message: 'ExchangeReadyMessage' });
    assert.deepEqual(preparedNetwork.sent[3], Buffer.from('EK\n\0', 'utf8'));
    await preparedClient.send('BigStoreBuyMessage', {
        message: 'BigStoreBuyMessage', _prefix: 'EHB', listingUid: 21813224, quantity: 1, price: 389999
    });
    assert.deepEqual(preparedNetwork.sent[4], Buffer.from('EHB21813224|1|389999\n\0', 'utf8'));
    await preparedClient.send('RequestMessage', { message: 'RequestMessage', _prefix: 'ER1', requestType: 1, targetId: -1 });
    assert.deepEqual(preparedNetwork.sent[5], Buffer.from('ER11|-1\n\0', 'utf8'));
    await preparedClient.send('BigStoreTypeItemsRequestMessage', { message: 'BigStoreTypeItemsRequestMessage', _prefix: 'EHT', typeId: 78 });
    assert.deepEqual(preparedNetwork.sent[6], Buffer.from('EHT78\n\0', 'utf8'));
    await preparedClient.send('BigStoreItemsListMessage', { message: 'BigStoreItemsListMessage', _prefix: 'EHl', templateId: 1557 });
    assert.deepEqual(preparedNetwork.sent[7], Buffer.from('EHl1557\n\0', 'utf8'));
    await preparedClient.send('ItemMiddlePriceInBigStoreMessage', { message: 'ItemMiddlePriceInBigStoreMessage', _prefix: 'EHP', templateId: 1557 });
    assert.deepEqual(preparedNetwork.sent[8], Buffer.from('EHP1557\n\0', 'utf8'));
    await preparedClient.send('RequestMessage', { message: 'RequestMessage', _prefix: 'ER1', requestType: 1, targetId: -1 });
    assert.deepEqual(preparedNetwork.sent[5], Buffer.from('ER11|-1\n\0', 'utf8'));
    await preparedClient.send('BigStoreTypeItemsRequestMessage', {
        message: 'BigStoreTypeItemsRequestMessage', _prefix: 'EHT', typeId: 78
    });
    assert.deepEqual(preparedNetwork.sent[6], Buffer.from('EHT78\n\0', 'utf8'));
    await preparedClient.send('BigStoreItemsListMessage', { message: 'BigStoreItemsListMessage', _prefix: 'EHl', templateId: 1557 });
    assert.deepEqual(preparedNetwork.sent[7], Buffer.from('EHl1557\n\0', 'utf8'));
    await preparedClient.send('ItemMiddlePriceInBigStoreMessage', { message: 'ItemMiddlePriceInBigStoreMessage', _prefix: 'EHP', templateId: 1557 });
    assert.deepEqual(preparedNetwork.sent[8], Buffer.from('EHP1557\n\0', 'utf8'));
    await assert.rejects(preparedClient.sendMappedRaw('GA001abb', 'stale-revision'), /mapping revision is stale/);

    const unversioned = JSON.parse(JSON.stringify(mapping));
    delete unversioned._meta.mappingRevision;
    const blockedNetwork = new FakeNet();
    const blockedClient = new DofusRetroClient({}, blockedNetwork, {
        mappings: unversioned, protocolStatus: RetroPacket.mappingStatus(unversioned)
    });
    await assert.rejects(blockedClient.sendRaw(Buffer.from('GA001abb')), /versioned Retro mapping is unavailable/);
    assert.equal(blockedNetwork.sent.length, 0);
});
