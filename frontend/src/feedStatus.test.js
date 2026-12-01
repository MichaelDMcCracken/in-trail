import assert from 'node:assert/strict'
import test from 'node:test'
import { compactRetrievalTime, dashboardStatus, feedHealth } from './feedStatus.js'

test('feed status ages without a new snapshot and uses the oldest source', () => {
    const now = Date.parse('2026-01-01T00:10:00Z')
    const feed = {
        lastSuccessAt: '2026-01-01T00:00:01Z',
        staleAfterMs: 600000,
        sources: [{ retrievedAt: '2026-01-01T00:00:01Z' }, { retrievedAt: '2026-01-01T00:09:00Z' }],
    }
    assert.equal(feedHealth(feed, now), 'fresh')
    assert.equal(feedHealth(feed, now + 1000), 'stale')
    assert.equal(feedHealth({ ...feed, lastError: 'failed' }, now), 'stale')
    assert.equal(feedHealth({ ...feed, lastSuccessAt: null }, now), 'unavailable')
})

test('header distinguishes disconnected dashboard, loading, feed failures and SWIM failures', () => {
    assert.deepEqual(dashboardStatus(false, false, false, 5), { label: 'OFFLINE', level: 'offline' })
    assert.deepEqual(dashboardStatus(true, false, false, 5), { label: 'LOADING', level: 'waiting' })
    assert.deepEqual(dashboardStatus(true, true, true, 1), { label: 'ATTENTION', level: 'attention' })
    assert.deepEqual(dashboardStatus(true, true, false, 0), { label: 'ATTENTION', level: 'attention' })
    assert.deepEqual(dashboardStatus(true, true, true, 0), { label: 'DATA CURRENT', level: 'current' })
})

test('retrieval times stay compact without hiding an older date', () => {
    const now = Date.parse('2026-01-01T10:00:00Z')
    assert.equal(compactRetrievalTime('2026-01-01T09:05:00Z', now), '09:05Z')
    assert.equal(compactRetrievalTime('2025-12-31T23:59:00Z', now), 'Dec 31, 2025 · 23:59Z')
    assert.equal(compactRetrievalTime('2026-01-02T00:01:00Z', now), 'Jan 2 · 00:01Z')
    assert.equal(compactRetrievalTime(null, now), 'Not yet retrieved')
})
