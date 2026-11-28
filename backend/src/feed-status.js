const STALE_AFTER_MS = 10 * 60 * 1000;

const SOURCES = {
    restrictions: { id: 'restrictions', label: 'FAA Traffic Management Restrictions', url: 'https://www.fly.faa.gov/restrictions/restrictions?reqFac=ALL&provFac=ALL' },
    reroutes: { id: 'reroutes', label: 'FAA Current Reroutes', url: 'https://www.fly.faa.gov/current_reroutes/index' },
    nasStatus: { id: 'nasStatus', label: 'FAA NAS Status', url: 'https://nasstatus.faa.gov/api/airport-status-information' },
    airportEvents: { id: 'airportEvents', label: 'FAA Airport Events', url: 'https://nasstatus.faa.gov/api/airport-events' },
    plan: { id: 'plan', label: 'FAA ATCSCC Operations Plan', url: 'https://www.fly.faa.gov/adv/adv_list' },
};

const FEEDS = {
    restrictions: [SOURCES.restrictions],
    reroutes: [SOURCES.reroutes],
    closures: [SOURCES.nasStatus],
    airportOperations: [SOURCES.nasStatus, SOURCES.airportEvents],
    plan: [SOURCES.plan],
};

function initialFeedStatus() {
    return Object.fromEntries(Object.entries(FEEDS).map(([name, sources]) => [name, {
        sources: sources.map(source => ({ ...source, retrievedAt: null, sourceUpdatedAt: null })),
        lastSuccessAt: null,
        lastError: null,
        failedAt: null,
        staleAfterMs: STALE_AFTER_MS,
    }]));
}

function withHealth(status, now = Date.now()) {
    const times = status.sources.map(source => Date.parse(source.retrievedAt));
    const hasData = Boolean(status.lastSuccessAt) && times.every(Number.isFinite);
    const stale = hasData && (status.lastError !== null || times.some(time => now - time >= status.staleAfterMs));
    return { ...status, health: !hasData ? 'unavailable' : stale ? 'stale' : 'fresh' };
}

module.exports = { SOURCES, initialFeedStatus, withHealth };
