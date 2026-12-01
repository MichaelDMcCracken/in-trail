import assert from 'node:assert/strict'
import test from 'node:test'
import { airportName, CONTROL_FACILITY_NAMES } from './facilityNames.js'

test('Monterrey Center resolves as a control facility', () => {
    assert.equal(CONTROL_FACILITY_NAMES.ZMO, 'Monterrey Center')
})

test('airport names resolve Canadian IATA and ICAO codes', () => {
    assert.equal(airportName('YYZ'), 'Toronto Pearson International Airport')
    assert.equal(airportName('CYYZ'), 'Toronto Pearson International Airport')
    assert.equal(airportName('CYEG'), 'Edmonton International Airport')
    assert.equal(airportName('YVR'), 'Vancouver International Airport')
})

test('airport names retain existing US lookup and reject invalid codes', () => {
    assert.equal(airportName('KATL'), 'Atlanta')
    assert.equal(airportName('YY'), null)
})
