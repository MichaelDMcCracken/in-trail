const assert = require('node:assert/strict');
const test = require('node:test');
const axios = require('axios');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'faa-scraper-test-'));
const previousTmpDir = process.env.TMPDIR;
process.env.TMPDIR = tempDir;
const { fetchCurrentReroutes, fetchNasStatus, fetchAirportOperations, fetchOpsPlan, fetchRestrictions } = require('../src/scraper');
if (previousTmpDir === undefined) delete process.env.TMPDIR;
else process.env.TMPDIR = previousTmpDir;
test.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

test('reroute failure waits for in-flight details before rejecting', async t => {
    let active = 0;
    let started = 0;
    const rows = Array.from({ length: 10 }, (_, i) =>
        `<form name="SHOW_DETAILS${i}"><input name="advzy_num" value="${i}"><table><tr><td>ATCSCC ADVZY ${i} DCC 11/28/2026 ROUTE RQD NAME: ROUTE${i}</td></tr></table></form>`
    ).join('');
    t.mock.method(axios, 'get', async url => {
        if (url.endsWith('/index')) return { data: `<p>Last updated Sat, 28 Nov 2026 18:39:03 UTC</p>${rows}` };
        started++;
        if (started === 1) throw new Error('detail failed');
        active++;
        await new Promise(resolve => setTimeout(resolve, 10));
        active--;
        return { data: '<pre>REASON: TEST</pre>' };
    });

    await assert.rejects(fetchCurrentReroutes(), /detail failed/);
    assert.equal(active, 0);
    assert.equal(started, 5);
});

test('reroute details use bounded concurrency and preserve advisory order', async t => {
    let active = 0;
    let peak = 0;
    const rows = Array.from({ length: 12 }, (_, i) =>
        `<form name="SHOW_DETAILS${i}"><input name="advzy_num" value="${i}"><table><tr><td>ATCSCC ADVZY ${i} DCC 11/28/2026 ROUTE RQD NAME: ROUTE${i}</td></tr></table></form>`
    ).join('');
    t.mock.method(axios, 'get', async (url, options) => {
        assert.equal(options.timeout, 15000);
        if (url.endsWith('/index')) return { data: `<p>Last updated Sat, 28 Nov 2026 18:39:03 UTC</p>${rows}` };
        active++;
        peak = Math.max(active, peak);
        await new Promise(resolve => setTimeout(resolve, 5));
        active--;
        return { data: '<pre>REASON: TEST</pre>' };
    });

    const { data: reroutes, sources } = await fetchCurrentReroutes();
    assert.equal(peak, 5);
    assert.deepEqual(reroutes.map(item => item.advisoryNumber), Array.from({ length: 12 }, (_, i) => String(i)));
    assert.equal(sources[0].sourceUpdatedAt, 'Sat, 28 Nov 2026 18:39:03 UTC');
    assert.equal((await fetchCurrentReroutes()).sources[0].sourceUpdatedAt, sources[0].sourceUpdatedAt);
});

test('a failed NAS request is shared and the next request can retry', async t => {
    let calls = 0;
    t.mock.method(axios, 'get', () => {
        calls++;
        throw new Error('status unavailable');
    });
    const results = await Promise.allSettled([fetchNasStatus(), fetchNasStatus()]);
    assert.deepEqual(results.map(result => result.status), ['rejected', 'rejected']);
    assert.equal(calls, 1);
    await assert.rejects(fetchNasStatus(), /status unavailable/);
    assert.equal(calls, 2);
});

test('simultaneous NAS status requests share a single HTTP request', async t => {
    let calls = 0;
    t.mock.method(axios, 'get', async (url, options) => {
        calls++;
        assert.equal(options.timeout, 15000);
        await new Promise(resolve => setTimeout(resolve, 5));
        return { data: '<AIRPORT_STATUS_INFORMATION><Update_Time>now</Update_Time></AIRPORT_STATUS_INFORMATION>' };
    });

    const [first, second] = await Promise.all([fetchNasStatus(), fetchNasStatus()]);
    assert.equal(calls, 1);
    assert.deepEqual(first, second);
    assert.equal(first.data.AIRPORT_STATUS_INFORMATION.Update_Time, 'now');
});

test('airport events remain cached while retaining upstream scope data', async t => {
    let calls = 0;
    t.mock.method(axios, 'get', async (url, options) => {
        calls++;
        assert.match(url, /airport-events$/);
        assert.equal(options.timeout, 15000);
        return { data: [{ airportId: 'JFK', groundStop: { simpleScope: '300' } }] };
    });
    const first = await fetchAirportOperations();
    const second = await fetchAirportOperations();
    assert.equal(calls, 1);
    assert.equal(first.data.groundStops[0].scope, '300nm');
    assert.deepEqual(first.sources.map(source => source.id), ['nasStatus', 'airportEvents']);
    assert.equal(first.sources[0].sourceUpdatedAt, 'now');
    assert.deepEqual(second, first);
});

test('missing recent operations plans fail instead of fetching an old fallback', async t => {
    fs.writeFileSync(path.join(tempDir, 'faa-cache', 'ops-plan.json'), JSON.stringify({
        expires: Date.now() + 300000,
        data: { title: 'old fallback' },
    }));
    const urls = [];
    t.mock.method(axios, 'get', async (url, options) => {
        urls.push(url);
        assert.equal(options.timeout, 15000);
        return { data: '<html></html>' };
    });

    await assert.rejects(fetchOpsPlan(), /No operations plan found in the last three days/);
    assert.equal(urls.length, 3);
    assert.ok(urls.every(url => url === 'https://www.fly.faa.gov/adv/adv_list'));
});

test('an empty plan advisory fails and a later valid plan can be fetched', async t => {
    let valid = false;
    t.mock.method(axios, 'get', async url => {
        if (url.endsWith('/adv_list')) {
            return { data: '<table><tr><td>1</td><td>DCC</td><td>11/28/26</td><td>OPERATIONS PLAN <a href="/adv/adv_otherdis?id=1">Details</a></td><td>11/28/26 18:27</td></tr></table>' };
        }
        return { data: valid ? '<pre>RUNWAY/EQUIPMENT:\nJFK - RWY 4L CLOSED</pre>' : '<html></html>' };
    });

    await assert.rejects(fetchOpsPlan(), /advisory has no text/);
    valid = true;
    const { data: plan, sources } = await fetchOpsPlan();
    assert.equal(plan.airportImpacts.JFK[0].kind, 'RUNWAY');
    assert.match(plan.sourceUrl, /adv_otherdis/);
    assert.equal(sources[0].sourceUpdatedAt, '11/28/26 18:27');
    assert.equal((await fetchOpsPlan()).sources[0].sourceUpdatedAt, sources[0].sourceUpdatedAt);
});

test('retrieval time survives cache hits and legacy entries are refetched', async t => {
    let calls = 0;
    t.mock.method(axios, 'get', async () => {
        calls++;
        return { data: '<p>Last updated Sat, 28 Nov 2026 18:39:03 UTC</p><table><tr><th>Restrictions</th></tr></table>' };
    });
    const first = await fetchRestrictions();
    const cached = await fetchRestrictions();
    assert.equal(calls, 1);
    assert.equal(cached.sources[0].retrievedAt, first.sources[0].retrievedAt);
    assert.equal(cached.sources[0].sourceUpdatedAt, 'Sat, 28 Nov 2026 18:39:03 UTC');

    fs.writeFileSync(path.join(tempDir, 'faa-cache', 'restrictions.json'), JSON.stringify({
        expires: Date.now() + 300000, data: [{ id: 'legacy' }],
    }));
    const refreshed = await fetchRestrictions();
    assert.equal(calls, 2);
    assert.deepEqual(refreshed.data, []);
    assert.ok(refreshed.sources[0].retrievedAt);
});

test('composite feed retains distinct source retrieval times on mixed cache hits', async t => {
    const eventsPath = path.join(tempDir, 'faa-cache', 'airport-events.json');
    const events = JSON.parse(fs.readFileSync(eventsPath, 'utf8'));
    events.retrievedAt = new Date(Date.now() - 60000).toISOString();
    fs.writeFileSync(eventsPath, JSON.stringify(events));
    t.mock.method(axios, 'get', async () => { throw new Error('unexpected network request'); });
    const result = await fetchAirportOperations();
    assert.equal(result.sources[1].retrievedAt, events.retrievedAt);
    assert.notEqual(result.sources[0].retrievedAt, result.sources[1].retrievedAt);
});

test('malformed airport events fail instead of returning an empty feed', async t => {
    const eventsPath = path.join(tempDir, 'faa-cache', 'airport-events.json');
    fs.unlinkSync(eventsPath);
    t.mock.method(axios, 'get', async () => ({ data: { error: 'unavailable' } }));
    await assert.rejects(fetchAirportOperations(), /not an array/);
});
