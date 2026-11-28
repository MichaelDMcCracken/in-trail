const assert = require('node:assert/strict');
const test = require('node:test');
const { addListener, applyScrapedUpdate, getSnapshot, removeListener } = require('../src/swim');

test('applyScrapedUpdate keeps last-good data and broadcasts one combined update', () => {
    const messages = [];
    const listener = message => messages.push(JSON.parse(message));
    addListener(listener);

    try {
        applyScrapedUpdate({
            data: {
                restrictions: [{ id: 'restriction-1', name: 'STOP MCO' }],
                reroutes: [{ id: 'reroute-1' }],
            },
            errors: {},
        });

        const lastSuccessAt = getSnapshot().feedStatus.restrictions.lastSuccessAt;

        applyScrapedUpdate({
            data: { airportOperations: { groundStops: [] } },
            errors: { reroutes: new Error('temporary failure') },
        });

        const snapshot = getSnapshot();
        assert.equal(messages.length, 2);
        assert.equal(messages[1].event, 'update');
        assert.equal(snapshot.restrictions[0].id, 'restriction-1');
        assert.equal(snapshot.reroutes[0].id, 'reroute-1');
        assert.deepEqual(snapshot.airportOperations, { groundStops: [] });
        assert.equal(snapshot.feedStatus.reroutes.lastSuccessAt, lastSuccessAt);
        assert.equal(snapshot.feedStatus.reroutes.lastError, 'temporary failure');
    } finally {
        removeListener(listener);
    }
});

test('closure sources are retained independently and replaced on recovery', () => {
    const nas = { id: 'nas', aerodrome: 'KJFK' };
    const impact = {
        id: 'ops', airport: 'JFK', plainLanguage: 'Runway closed', status: 'CLOSED',
        kind: 'RUNWAY', detail: 'RWY 4L/4R CLOSED', startTime: null, endTime: null,
    };
    const plan = { airportImpacts: { JFK: [impact] }, sections: [] };
    applyScrapedUpdate({ data: { closures: [nas], plan }, errors: {} });
    assert.deepEqual(getSnapshot().runwayClosures.KJFK.map(item => item.id), ['nas', 'ops']);
    assert.deepEqual(getSnapshot().runwayClosures.KJFK[1].runways, ['4L', '4R']);

    applyScrapedUpdate({ data: { closures: [] }, errors: { plan: new Error('unavailable') } });
    assert.deepEqual(getSnapshot().runwayClosures.KJFK.map(item => item.id), ['ops']);
    assert.equal(getSnapshot().opsPlan, plan);
    assert.equal(getSnapshot().feedStatus.plan.lastError, 'unavailable');

    applyScrapedUpdate({ data: { plan: { airportImpacts: {}, sections: [] } }, errors: { closures: new Error('unavailable') } });
    assert.equal(getSnapshot().runwayClosures.KJFK, undefined);
    assert.equal(getSnapshot().feedStatus.plan.lastError, null);
});
