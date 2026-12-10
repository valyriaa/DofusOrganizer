// Send one chat message using fields observed on the current Unity connection.
// The caller supplies the current packet types, field names and channel.
let state = { status: 'ready' };
let expected = null;

Net.any(packet => {
    try {
        if (!expected || packet.from !== 'target' || packet.type !== expected.eventType) return;
        const data = packet.asObject(), actor = data[expected.senderField];
        if (data[expected.eventTextField] !== expected.text || data[expected.eventChannelField] !== expected.channel ||
            !actor || actor.low !== expected.actorLow || actor.high !== expected.actorHigh) return;
        state = { status: 'confirmed', channel: expected.channel, observedAt: Date.now() };
        Cache.set('chat_result', state);
    } catch (error) { Debug.warn('Chat observation: ' + String(error.message || error)); }
});

Agent.onRequest(async request => {
    if (request?.operation === 'status') return state;
    if (request?.operation !== 'send' || state.status !== 'ready' ||
        typeof request.text !== 'string' || !request.text || !Number.isInteger(request.channel) ||
        !Number.isInteger(request.actorLow) || !Number.isInteger(request.actorHigh) ||
        !['requestType', 'requestTextField', 'requestChannelField', 'eventType', 'eventTextField', 'eventChannelField', 'senderField']
            .every(key => typeof request[key] === 'string' && request[key].length > 0)) {
        throw new Error('Supply a message and currently observed chat fields');
    }
    const fields = { [request.requestTextField]: request.text, [request.requestChannelField]: request.channel };
    if (request.attachmentsField) fields[request.attachmentsField] = request.attachments || {};
    const packet = Net.unwrap({ [request.requestType]: fields }, -1);
    const data = packet.asObject();
    if (packet.type !== request.requestType || data[request.requestTextField] !== request.text ||
        data[request.requestChannelField] !== request.channel) throw new Error('Constructed chat packet did not match the request');
    expected = { eventType: request.eventType, eventTextField: request.eventTextField,
                 eventChannelField: request.eventChannelField, senderField: request.senderField,
                 text: request.text, channel: request.channel, actorLow: request.actorLow, actorHigh: request.actorHigh };
    state = { status: 'sending' }; Cache.set('chat_result', state);
    try {
        await Net.sendPacket(packet);
        if (state.status === 'sending') state = { status: 'sent' };
    } catch (error) { state = { status: 'error', message: String(error.message || error) }; }
    Cache.set('chat_result', state);
    return state;
});
