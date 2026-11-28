const assert = require('node:assert/strict');
const test = require('node:test');
const { collectFeedResults, startRefreshLoop } = require('../src/refresh');

test('collectFeedResults returns successful feeds and failures independently', async () => {
    const failure = new Error('feed unavailable');
    const result = await collectFeedResults({
        restrictions: async () => [{ id: 'restriction-1' }],
        reroutes: async () => { throw failure; },
        closures: async () => [],
    });

    assert.deepEqual(result.data, {
        restrictions: [{ id: 'restriction-1' }],
        closures: [],
    });
    assert.equal(result.errors.reroutes, failure);
});

test('collectFeedResults isolates synchronous failures too', async () => {
    const failure = new Error('synchronous failure');
    const result = await collectFeedResults({
        failed: () => { throw failure; },
        healthy: () => 'ok',
    });
    assert.equal(result.errors.failed, failure);
    assert.equal(result.data.healthy, 'ok');
});

test('refresh loop waits for completion before scheduling the next run', async () => {
    let finish;
    let runs = 0;
    const scheduled = [];
    const stop = startRefreshLoop(() => {
        runs++;
        return new Promise(resolve => { finish = resolve; });
    }, 60000, (callback, delay) => {
        scheduled.push({ callback, delay });
    });

    assert.equal(runs, 1);
    assert.equal(scheduled.length, 0);
    finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].delay, 60000);
    scheduled[0].callback();
    assert.equal(runs, 2);
    stop();
    finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(scheduled.length, 1);
});
