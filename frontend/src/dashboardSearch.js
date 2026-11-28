const AIRPORT_ARTCCS = {
    KADW: ['ZDC'], KATL: ['ZTL'], KBOS: ['ZBW'], KBWI: ['ZDC'], KCAE: ['ZJX'],
    KCHO: ['ZDC'], KCHS: ['ZJX'], KDCA: ['ZDC'], KDTW: ['ZOB'], KEWR: ['ZNY'],
    KFLL: ['ZMA'], KFLO: ['ZJX'], KGAI: ['ZDC'], KGSO: ['ZTL'], KGRR: ['ZOB'],
    KHEF: ['ZDC'], KHXD: ['ZJX'], KHPN: ['ZNY'], KIAD: ['ZDC'], KILM: ['ZJX'],
    KJFK: ['ZNY'], KJZI: ['ZJX'], KLAS: ['ZLA'], KLGA: ['ZNY'], KMCO: ['ZJX'],
    KMMU: ['ZNY'], KMYR: ['ZJX'], KORD: ['ZAU'], KORF: ['ZDC'], KRDU: ['ZDC'],
    KRIC: ['ZDC'], KROA: ['ZDC'], KRSW: ['ZMA'], KSAV: ['ZJX'], KTEB: ['ZNY'],
}

export function searchTokens(query) {
    return query.toUpperCase().split(/[\s,]+/).filter(Boolean)
}

function codeVariants(token) {
    if (/^[KC][A-Z]{3}$/.test(token)) return [token, token.slice(1)]
    if (/^[A-Z]{3}$/.test(token)) return [token, `K${token}`]
    return [token]
}

function containsToken(value, token) {
    return value != null && String(value).toUpperCase().includes(token)
}

function containsAirportCode(value, token) {
    return codeVariants(token).some(part => containsToken(value, part))
}

function routeContainsToken(route, token) {
    const endpoints = [...(route.origins || []), ...(route.destinations || [])]
    const exclusions = [...(route.originExclusions || []), ...(route.destinationExclusions || [])]
    if (exclusions.some(code => containsAirportCode(code, token))) return false
    if (endpoints.some(code => containsAirportCode(code, token)) || containsToken(route.route, token)) return true
    const airport = token.length === 3 ? `K${token}` : token
    return AIRPORT_ARTCCS[airport]?.some(center => route.origins?.includes(center)) || false
}

export function filterRestrictions(restrictions, tokens) {
    if (!tokens.length) return restrictions
    return restrictions.filter(tmi => tokens.some(token =>
        containsAirportCode(tmi.aerodrome, token) ||
        [tmi.controlledElement, tmi.nasElement, tmi.name, tmi.providingFacility]
            .some(value => containsToken(value, token))
    ))
}

export function filterAirportOperations(operations, tokens) {
    if (!operations) return null
    const matches = item => !tokens.length || tokens.some(token =>
        [item.airport, item.aerodrome].some(value => containsAirportCode(value, token))
    )
    return {
        ...operations,
        groundStops: operations.groundStops.filter(matches),
        groundDelayPrograms: operations.groundDelayPrograms.filter(matches),
        departureDelays: operations.departureDelays.filter(matches),
    }
}

export function matchingReroutes(reroutes, tokens) {
    return reroutes.flatMap(reroute => {
        const routes = tokens.length
            ? (reroute.routePlans || []).filter(route => tokens.some(token => routeContainsToken(route, token)))
            : []
        const metadataMatches = tokens.some(token =>
            [reroute.name, reroute.requirement, reroute.constrainedArea].some(value => containsToken(value, token))
        )
        return !tokens.length || routes.length || metadataMatches ? [{ reroute, routes }] : []
    })
}
