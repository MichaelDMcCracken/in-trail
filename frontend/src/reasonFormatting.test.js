import assert from 'node:assert/strict'
import test from 'node:test'
import { summarizeDelayReason, summarizeTmiReason } from './reasonFormatting.js'

test('compacted demand omits the volume prefix in delay and restriction reasons', () => {
    assert.equal(summarizeDelayReason('VOL: COMPACTED DEMAND'), 'Due to compacted demand')
    assert.equal(summarizeDelayReason('vol:  compacted demand'), 'Due to compacted demand')
    assert.equal(summarizeTmiReason('VOL: COMPACTED DEMAND'), 'Due to compacted demand')
    assert.equal(summarizeTmiReason('VOL COMPACTED DEMAND'), 'Due to compacted demand')
})

test('other volume reasons retain their existing wording', () => {
    assert.equal(summarizeDelayReason('VOL: VOLUME'), 'Due to volume')
    assert.equal(summarizeDelayReason('VOL: OTHER'), 'Due to vol: other')
    assert.equal(summarizeTmiReason('VOL: OTHER'), 'Due to volume: other')
})
