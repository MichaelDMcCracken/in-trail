const assert = require('node:assert/strict');
const test = require('node:test');
const { addListener, applyScrapedUpdate, getSnapshot, removeListener } = require('../src/swim');
const { SOURCES, initialFeedStatus, withHealth } = require('../src/feed-status');

function result(data, ...sources) {
    return {
        data,
        sources: sources.map(source => ({ ...source, retrievedAt: new Date().toISOString(), sourceUpdatedAt: null })),
    };
}

test('feed health starts unavailable and becomes stale at the threshold or after failure', () => {
    const status = initialFeedStatus().restrictions;
    assert.equal(withHealth(status).health, 'unavailable');
    status.lastError = 'failure before first success';
    assert.equal(withHealth(status).health, 'unavailable');
    status.lastError = null;
    status.lastSuccessAt = '2026-01-01T00:00:00.000Z';
    status.sources[0].retrievedAt = status.lastSuccessAt;
    const start = Date.parse(status.lastSuccessAt);
    assert.equal(withHealth(status, start + 599999).health, 'fresh');
    assert.equal(withHealth(status, start + 600000).health, 'stale');
    status.lastError = 'failure';
    assert.equal(withHealth(status, start + 1).health, 'stale');
});

test('applyScrapedUpdate keeps last-good data and broadcasts one combined update', () => {
    const messages = [];
    const listener = message => messages.push(JSON.parse(message));
    addListener(listener);

    try {
        applyScrapedUpdate({
            data: {
                restrictions: result([{ id: 'restriction-1', name: 'STOP MCO' }], SOURCES.restrictions),
                reroutes: result([{ id: 'reroute-1' }], SOURCES.reroutes),
            },
            errors: {},
        });

        const lastSuccessAt = getSnapshot().feedStatus.reroutes.lastSuccessAt;

        applyScrapedUpdate({
            data: { airportOperations: result({ groundStops: [] }, SOURCES.nasStatus, SOURCES.airportEvents) },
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
        assert.equal(snapshot.feedStatus.reroutes.health, 'stale');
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
    applyScrapedUpdate({ data: { closures: result([nas], SOURCES.nasStatus), plan: result(plan, SOURCES.plan) }, errors: {} });
    assert.deepEqual(getSnapshot().runwayClosures.KJFK.map(item => item.id), ['nas', 'ops']);
    assert.deepEqual(getSnapshot().runwayClosures.KJFK[1].runways, ['4L', '4R']);

    applyScrapedUpdate({ data: { closures: result([], SOURCES.nasStatus) }, errors: { plan: new Error('unavailable') } });
    assert.deepEqual(getSnapshot().runwayClosures.KJFK.map(item => item.id), ['ops']);
    assert.equal(getSnapshot().opsPlan, plan);
    assert.equal(getSnapshot().feedStatus.plan.lastError, 'unavailable');

    const recovered = result({ airportImpacts: {}, sections: [] }, SOURCES.plan);
    recovered.sources[0].retrievedAt = new Date(Date.now() + 1000).toISOString();
    applyScrapedUpdate({ data: { plan: recovered }, errors: { closures: new Error('unavailable') } });
    assert.equal(getSnapshot().runwayClosures.KJFK, undefined);
    assert.equal(getSnapshot().feedStatus.plan.lastError, null);
});

test('cache-only refresh after a failure does not falsely signal recovery', () => {
    const original = result([{ id: 'cached' }], SOURCES.reroutes);
    original.sources[0].retrievedAt = new Date(Date.now() - 1000).toISOString();
    applyScrapedUpdate({ data: { reroutes: original }, errors: {} });
    applyScrapedUpdate({ data: {}, errors: { reroutes: new Error('offline') } });
    const failed = getSnapshot().feedStatus.reroutes;
    applyScrapedUpdate({ data: { reroutes: original }, errors: {} });
    const cached = getSnapshot().feedStatus.reroutes;
    assert.equal(cached.lastSuccessAt, failed.lastSuccessAt);
    assert.equal(cached.health, 'stale');
    assert.equal(cached.lastError, 'offline');

    const recovered = result([{ id: 'new' }], SOURCES.reroutes);
    recovered.sources[0].retrievedAt = new Date(Date.now() + 1000).toISOString();
    applyScrapedUpdate({ data: { reroutes: recovered }, errors: {} });
    assert.equal(getSnapshot().feedStatus.reroutes.health, 'fresh');
    assert.equal(getSnapshot().reroutes[0].id, 'new');
});

test('composite recovery waits for every source to be retrieved after failure', () => {
    const original = result({ groundStops: [] }, SOURCES.nasStatus, SOURCES.airportEvents);
    original.sources.forEach(source => { source.retrievedAt = new Date(Date.now() - 1000).toISOString(); });
    applyScrapedUpdate({ data: { airportOperations: original }, errors: {} });
    applyScrapedUpdate({ data: {}, errors: { airportOperations: new Error('NAS failed') } });

    const partial = structuredClone(original);
    partial.sources[0].retrievedAt = new Date(Date.now() + 1000).toISOString();
    applyScrapedUpdate({ data: { airportOperations: partial }, errors: {} });
    assert.equal(getSnapshot().feedStatus.airportOperations.health, 'stale');
    assert.equal(getSnapshot().feedStatus.airportOperations.lastSuccessAt, original.sources[1].retrievedAt);

    partial.sources[1].retrievedAt = new Date(Date.now() + 1000).toISOString();
    applyScrapedUpdate({ data: { airportOperations: partial }, errors: {} });
    assert.equal(getSnapshot().feedStatus.airportOperations.health, 'fresh');
});
