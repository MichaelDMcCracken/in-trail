import assert from 'node:assert/strict'
import test from 'node:test'
import { filterAirportOperations, filterRestrictions, matchingReroutes, searchTokens } from './dashboardSearch.js'

test('search filters airport operations and restrictions using any airport code', () => {
    const tokens = searchTokens('kmco, rdu')
    const operations = {
        groundStops: [{ airport: 'MCO', aerodrome: 'KMCO' }],
        groundDelayPrograms: [{ airport: 'ATL', aerodrome: 'KATL' }],
        departureDelays: [{ airport: 'RDU', aerodrome: 'KRDU' }],
    }
    const filtered = filterAirportOperations(operations, tokens)
    assert.deepEqual(filtered.groundStops, operations.groundStops)
    assert.deepEqual(filtered.groundDelayPrograms, [])
    assert.deepEqual(filtered.departureDelays, operations.departureDelays)
    const restrictions = [{ aerodrome: 'MCO' }, { aerodrome: 'KATL' }]
    assert.deepEqual(filterRestrictions(restrictions, tokens), [restrictions[0]])
})

test('reroute search matches endpoints, fixes and advisory information without matching excluded airports', () => {
    const reroutes = [{
        id: 'one',
        name: 'SOUTH FLOW',
        requirement: 'ROUTE RQD',
        routePlans: [{ origins: ['ZJX'], destinations: ['ATL'], originExclusions: ['MCO'], route: 'SCOOB J92' }],
    }]
    assert.equal(matchingReroutes(reroutes, searchTokens('KMCO')).length, 0)
    assert.equal(matchingReroutes(reroutes, searchTokens('RDU')).length, 0)
    assert.equal(matchingReroutes(reroutes, searchTokens('SCOOB'))[0].routes.length, 1)
    assert.equal(matchingReroutes(reroutes, searchTokens('KATL'))[0].routes.length, 1)
    assert.equal(matchingReroutes(reroutes, searchTokens('south'))[0].routes.length, 0)
})

test('reroute airport lookup works with three- and four-letter codes and multiple search terms', () => {
    const reroutes = [{ id: 'one', routePlans: [{ origins: ['ZJX'], destinations: ['ATL'], route: 'J92' }] }]
    for (const query of ['MCO', 'KMCO', 'ORD, MCO']) {
        assert.equal(matchingReroutes(reroutes, searchTokens(query))[0].routes.length, 1)
    }
    assert.equal(matchingReroutes(reroutes, [])[0].reroute.id, 'one')
})

test('ordinary text searches do not treat a leading C or K as an airport prefix', () => {
    const restrictions = [{ aerodrome: 'ATL', name: 'Los Angeles traffic' }]
    const reroutes = [{ name: 'Los Angeles flow', routePlans: [] }]
    assert.deepEqual(filterRestrictions(restrictions, searchTokens('CLOS')), [])
    assert.deepEqual(matchingReroutes(reroutes, searchTokens('CLOS')), [])
})
