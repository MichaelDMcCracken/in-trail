export const FEED_LABELS = {
    restrictions: 'Traffic restrictions',
    reroutes: 'Current reroutes',
    closures: 'NAS airport closures',
    airportOperations: 'Airport operations',
    plan: 'Operations plan',
}

export function feedHealth(feed, now = Date.now()) {
    if (!feed?.lastSuccessAt || !feed.sources?.length || !Number.isFinite(feed.staleAfterMs)) return 'unavailable'
    const times = feed.sources.map(source => Date.parse(source.retrievedAt))
    if (times.some(time => !Number.isFinite(time))) return 'unavailable'
    if (feed.lastError != null || times.some(time => now - time >= feed.staleAfterMs)) return 'stale'
    return 'fresh'
}

export function dashboardStatus(socketConnected, socketHasSnapshot, swimConnected, feedsNeedingAttention) {
    if (!socketConnected) return { label: 'Dashboard offline', level: 'offline' }
    if (!socketHasSnapshot) return { label: 'Loading feeds', level: 'waiting' }
    if (feedsNeedingAttention) return { label: 'Sources need attention', level: 'attention' }
    if (!swimConnected) return { label: 'SWIM unavailable', level: 'attention' }
    return { label: 'Feeds current', level: 'current' }
}

export function compactRetrievalTime(iso, now = Date.now()) {
    const date = new Date(iso)
    if (!iso || !Number.isFinite(date.getTime())) return 'Not yet retrieved'
    const current = new Date(now)
    const time = date.toISOString().slice(11, 16) + 'Z'
    if (date.toISOString().slice(0, 10) === current.toISOString().slice(0, 10)) return time
    const options = { timeZone: 'UTC', month: 'short', day: 'numeric' }
    if (date.getUTCFullYear() !== current.getUTCFullYear()) options.year = 'numeric'
    return `${date.toLocaleDateString('en-US', options)} · ${time}`
}
