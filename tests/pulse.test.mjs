import test from 'node:test';
import assert from 'node:assert/strict';
import {PulseBand} from '../web/js/engine/synth.js';

// Measure a single sideband relative to the dry carrier. Integer frequencies
// and a one-second window avoid spectral leakage after the filter settles.
function sideband(sr, carrier, rate) {
  const band = new PulseBand(sr), step = 2 * Math.PI / sr;
  let re = 0, im = 0;
  for (let i = -sr / 10; i < sr; i++) {
    const t = i * step, dry = Math.sin(carrier * t);
    const wet = band.process(dry, .3 * (1 - Math.sin(rate * t)));
    if (i < 0) continue;
    re += wet * Math.cos((carrier + rate) * t);
    im += wet * Math.sin((carrier + rate) * t);
  }
  return 2 * Math.hypot(re, im) / sr;
}

test('pulse targets low mids at every quick rate, with -3 dB edges at 200 and 1000 Hz', () => {
  for (const sr of [8000, 44100, 48000, 96000]) {
    for (const rate of [8, 16, 32]) {
      const center = sideband(sr, 450, rate);
      assert.ok(Math.abs(center - .15) < .001);
      for (const edge of [200, 1000]) {
        assert.ok(Math.abs(sideband(sr, edge, rate) - .15 * Math.SQRT1_2) < .0001);
      }
      for (const outside of [50, 3000]) assert.ok(sideband(sr, outside, rate) < center * .3);
    }
  }
});

test('turning pulse depth to zero leaves the dry samples intact even with filter history', () => {
  const band = new PulseBand(48000);
  band.process(.5, .4);
  for (const sample of [.3, -.1, 0, 1]) assert.equal(band.process(sample, 0), sample);
});
