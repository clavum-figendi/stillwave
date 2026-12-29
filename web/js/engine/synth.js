// Block synthesizer and mixer. Mirrors android/.../audio/{SignalGenerator,Voice,Svf,Wave}.java: keep both in step.
// Every stage runs over at most BLOCK frames at a time and notes still start on their exact frame.
// Allocation-free after construction; every random value comes from seeded generators.
import {Composer, Rng, I, L} from './composer.js';

const TAU = Math.PI * 2;
const BLOCK = 128;
const AMBIENCES = ['rain', 'stream', 'ocean', 'wind', 'fire', 'night', 'brown', 'pink'];
// attack s, decay time-constant s, sustain level, release s (to -60 dB), gain
const ENV = [
  [1.2, 3, .8, 2.5, .5], [1.5, 3, .8, 3, .5], [1.8, 4, .75, 3, .32], [1.2, 3, .7, 3, .42], [.08, 2, .85, .6, .3],
  [.004, 1.6, 0, .4, .55], [.003, 2.2, 0, 1.6, .62], [.002, 4, 0, .25, 1.1], [.003, 2.6, 0, .6, .62], [.002, .8, 0, .35, .7],
  [1.6, 4, .8, 3, .2], [.12, 3, .85, .6, .5], [.02, 1.5, .6, .25, .45], [1, 4, .9, 2, .36], [.003, .3, .15, .15, .32],
  [.004, 1.8, 0, 1.3, .58], [.001, .2, 0, .05, .8], [.001, .11, 0, .05, .45], [.001, .035, 0, .02, .16], [.012, .05, 0, .03, .32],
  [.001, .03, 0, .02, .5], [.03, .17, 0, .08, .3],
];

/** sin(2πp): a minimax polynomial over one period, within 1.3e-9 (-177 dB). Several times faster than Math.sin. */
function sine(p) {
  p -= Math.floor(p + .5);
  const z = p * p;
  return p * (.25 - z) * (25.132741080068055 + z * (-64.83582257510453 + z * (67.0767586866952 + z * (-38.49841879826203 + z * (14.065504059922759 - z * 3.1933718430287272)))));
}
/** cos(2πp), within 3.2e-10. */
function cosine(p) {
  p -= Math.floor(p + .5);
  const z = p * p;
  return (.0625 - z) * (15.999999994967666 + z * (-59.82733862712544 + z * (81.79271563914715 + z * (-58.620775925289784 + z * (25.91421570098937 + z * (-7.680326859776639 + z * 1.4164130715674423))))));
}
/** tanh: a polynomial (within 5e-10) below .75, where the limiter keeps the output; the library function above. */
function soft(x) {
  const z = x * x;
  return z < .5625 ? x * (.9999999901060956 + z * (-.33333265731841794 + z * (.13331992498600148 + z * (-.05385004502673817 + z * (.0213258256395131 + z * (-.007478081260622847 + z * .0016390829723075145)))))) : Math.tanh(x);
}
/** Keeps an advancing phase in [0, 1). */
function wrap(p) { return p >= 1 ? p - Math.floor(p) : p; }
function blep(p, dt) {
  let v = 2 * p - 1;
  if (p < dt) { const t = p / dt; v -= t + t - t * t - 1; } else if (p > 1 - dt) { const t = (p - 1) / dt; v -= t * t + t + t + 1; }
  return v;
}

/** Topology-preserving state-variable filter (Simper). */
class Svf {
  constructor() { this.ic1 = 0; this.ic2 = 0; this.a1 = 0; this.a2 = 0; this.a3 = 0; this.k = 1; this.low = 0; this.band = 0; this.high = 0; }
  set(sampleRate, cutoff, q) {
    const g = Math.tan(Math.PI * Math.min(cutoff, sampleRate * .45) / sampleRate);
    this.k = 1 / q; this.a1 = 1 / (1 + g * (g + this.k)); this.a2 = g * this.a1; this.a3 = g * this.a2;
  }
  reset() { this.ic1 = 0; this.ic2 = 0; }
  run(v0) {
    const v3 = v0 - this.ic2, v1 = this.a1 * this.ic1 + this.a2 * v3, v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1; this.ic2 = 2 * v2 - this.ic2;
    this.low = v2; this.band = v1; this.high = v0 - this.k * v1 - v2;
    return v2;
  }
  /** Low-passes x[from, to) in place. */
  lowpass(x, from, to) {
    const a1 = this.a1, a2 = this.a2, a3 = this.a3;
    let ic1 = this.ic1, ic2 = this.ic2;
    for (let i = from; i < to; i++) {
      const v3 = x[i] - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2; x[i] = v2;
    }
    this.ic1 = ic1; this.ic2 = ic2;
  }
  /** Adds gain × the band-passed x[from, to) to out. */
  formant(x, out, from, to, gain) {
    const a1 = this.a1, a2 = this.a2, a3 = this.a3;
    let ic1 = this.ic1, ic2 = this.ic2;
    for (let i = from; i < to; i++) {
      const v3 = x[i] - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2; out[i] += gain * v1;
    }
    this.ic1 = ic1; this.ic2 = ic2;
  }
}

// Parallel subtractive AM. Prewarp both -3 dB edges for the bilinear transform.
// Keep the dry signal intact at zero depth and keep the filter warm while bypassed.
export class PulseBand extends Svf {
  constructor(sr) {
    super();
    const lo = Math.tan(Math.PI * 200 / sr), hi = Math.tan(Math.PI * 1000 / sr);
    const center = Math.sqrt(lo * hi);
    this.set(sr, sr * Math.atan(center) / Math.PI, center / (hi - lo));
  }
  /** Pulses the first n samples of x in place; dip holds the depth of each one. */
  process(x, dip, n) {
    const a1 = this.a1, a2 = this.a2, a3 = this.a3, k = this.k;
    let ic1 = this.ic1, ic2 = this.ic2;
    for (let i = 0; i < n; i++) {
      const v0 = x[i], v3 = v0 - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2; x[i] = v0 - dip[i] * k * v1;
    }
    this.ic1 = ic1; this.ic2 = ic2;
  }
}

export class Voice {
  /** `work` lends three block-sized scratch buffers shared by all voices: envelope, signal and an auxiliary. */
  constructor(sampleRate, work) {
    this.sr = sampleRate; this.active = false; this.rng = new Rng(1);
    this.shape = work[0]; this.out = work[1]; this.aux = work[2];
    this.ph = new Float64Array(6); this.inc = new Float64Array(6); this.amp = new Float64Array(6); this.coef = new Float64Array(6);
    this.f1 = new Svf(); this.f2 = new Svf(); this.f3 = new Svf();
    this.ks = new Float32Array(Math.ceil(sampleRate / 60) + 4); // the lowest note is C2, 65 Hz
  }
  start(inst, layer, midi, velocity, length, pan, seed, brightness) {
    const sr = this.sr, env = ENV[inst];
    this.inst = inst; this.layer = layer; this.active = true; this.t = 0; this.length = length;
    this.freq = 440 * Math.pow(2, (midi - 69) / 12);
    this.gain = velocity * env[4];
    this.attack = 1 / Math.max(1, env[0] * sr); this.decay = Math.exp(-1 / (env[1] * sr)); this.sustain = env[2];
    this.release = Math.exp(Math.log(.001) / (env[3] * sr)); this.env = 0; this.stage = 0;
    const angle = (Math.max(-1, Math.min(1, pan)) + 1) * Math.PI / 4;
    this.gl = Math.cos(angle); this.gr = Math.sin(angle);
    this.rng.s = (seed >>> 0) || 1; this.bright = brightness; this.y = 0;
    for (let i = 0; i < 6; i++) { this.ph[i] = this.rng.next(); this.amp[i] = 0; }
    this.f1.reset(); this.f2.reset(); this.f3.reset();
    const f = this.freq;
    if (inst === I.WARM) this.f1.set(sr, f * (2 + 7 * brightness), .7);
    else if (inst === I.PIANO) {
      const decay = .55 + f / 700;
      for (let n = 1; n <= 6; n++) {
        this.inc[n - 1] = f * n * Math.sqrt(1 + .00035 * n * n) / sr;
        this.amp[n - 1] = Math.pow(n, -1.4) * (n === 1 ? 1 : .35 + .65 * brightness) * (n > 4 ? .6 : 1);
        this.coef[n - 1] = Math.exp(-decay * (1 + .55 * (n - 1)) / sr);
      }
    } else if (inst === I.PLUCK) {
      const a = .06 + (.15 + .45 * brightness) * Math.min(1, f / 600);
      let smooth = 0;
      this.delay = Math.min(this.ks.length - 3, Math.max(2, sr / f - .5)); this.write = Math.ceil(this.delay) + 1;
      for (let i = 0; i < this.write; i++) { smooth += a * (this.noise() - smooth); this.ks[i] = smooth; }
      this.damp = .4985 + .0012 * brightness - Math.min(.004, f / 400000);
    } else if (inst === I.SNARE) this.f1.set(sr, 1800, .8);
    else if (inst === I.HAT) this.f1.set(sr, 7200, .7);
    else if (inst === I.SHAKER) this.f1.set(sr, 5600, 1.4);
    else if (inst === I.RIM) this.f1.set(sr, 2100, 2);
    else if (inst === I.BRUSH) this.f1.set(sr, 4200, .5);
    else if (inst === I.FLUTE) this.f1.set(sr, f * 3, .5);
    else if (inst === I.MALLET) this.f1.set(sr, 2500, .7);
    this.lfo = this.rng.next();
  }
  noise() { return this.rng.next() * 2 - 1; }
  /** exp(-rate × seconds) after that many frames. Tones start from it and advance by the constant fade(rate, 1). */
  fade(rate, frames) { return Math.exp(-rate * frames / this.sr); }
  /** Writes the next envelope values and returns how many there are: fewer than n once the voice falls silent. */
  envelope(n) {
    const shape = this.shape;
    let env = this.env, i = 0;
    while (i < n) {
      if (this.t >= this.length) this.stage = 2;
      const from = i, end = this.stage === 2 ? n : Math.min(n, i + this.length - this.t);
      if (this.stage === 0) {
        while (i < end && env < 1) shape[i++] = env = Math.min(1, env + this.attack);
        if (env === 1) this.stage = 1;
      } else { // decay and release both shrink the distance to a floor by a constant factor
        const floor = this.stage === 2 ? 0 : this.sustain, factor = this.stage === 2 ? this.release : this.decay, least = floor === 0 && this.t > 64 ? 1e-5 : 0;
        let rest = env - floor;
        while (i < end && (rest *= factor) >= least) shape[i++] = floor + rest;
        env = floor + rest;
        if (i < end) { this.active = false; break; }
      }
      this.t += i - from;
    }
    this.env = env;
    return i;
  }
  /** Adds n frames to a stereo bus, or to `left` alone when `right` is null. pitch is the tape wow multiplier per frame. */
  render(n, pitch, left, right) {
    const start = this.t, count = this.envelope(n), out = this.out, shape = this.shape, gain = this.gain, gl = gain * this.gl, gr = gain * this.gr;
    if (!count) return;
    TONES[this.inst](this, count, start, pitch);
    if (right) for (let i = 0; i < count; i++) { const x = out[i] * shape[i]; left[i] += x * gl; right[i] += x * gr; }
    else for (let i = 0; i < count; i++) left[i] += out[i] * shape[i] * gain;
  }
}

// One tone per instrument: writes n raw samples to v.out, beginning `start` frames into the note.
// Whole-number harmonics are polynomials in the sine and cosine of the fundamental.
const TONES = [];
TONES[I.SINE] = (v, n, start, pitch) => {
  const out = v.out, step = v.freq / v.sr;
  let a = v.ph[0];
  for (let i = 0; i < n; i++) { a = wrap(a + step * pitch[i]); out[i] = sine(a) * (1 + .24 * cosine(a)); }
  v.ph[0] = a;
};
TONES[I.TRI] = (v, n, start, pitch) => {
  const out = v.out, step = v.freq / v.sr;
  let a = v.ph[0];
  for (let i = 0; i < n; i++) {
    a = wrap(a + step * pitch[i]);
    const s = sine(a), z = s * s;
    out[i] = .81 * s * (1 - 1 / 3 + 1 / 5 - 1 / 7 + z * (4 / 9 - 20 / 25 + 56 / 49 + z * (16 / 25 - 112 / 49 + z * (64 / 49))));
  }
  v.ph[0] = a;
};
TONES[I.WARM] = (v, n, start, pitch) => {
  const out = v.out, step = v.freq / v.sr;
  let a = v.ph[0], b = v.ph[1], c = v.ph[2];
  for (let i = 0; i < n; i++) {
    const dt = step * pitch[i];
    a = wrap(a + dt * 1.0025); b = wrap(b + dt * .9975); c = wrap(c + dt * .5);
    out[i] = .5 * (blep(a, dt) + blep(b, dt)) + .3 * sine(c);
  }
  v.ph[0] = a; v.ph[1] = b; v.ph[2] = c;
  v.f1.lowpass(out, 0, n);
};
TONES[I.FMPAD] = (v, n, start, pitch) => {
  const out = v.out, step = v.freq / v.sr, k = v.fade(.6, 1), depth = .7 * (.5 + v.bright);
  let a = v.ph[0], b = v.ph[1], e = v.fade(.6, start);
  for (let i = 0; i < n; i++, e *= k) {
    const dt = step * pitch[i];
    a = wrap(a + dt); b = wrap(b + dt * 2);
    out[i] = sine(a + (.45 + depth * e) / TAU * sine(b));
  }
  v.ph[0] = a; v.ph[1] = b;
};
TONES[I.ORGAN] = (v, n, start, pitch) => {
  const out = v.out, step = v.freq / v.sr, bright = v.bright;
  let a = v.ph[0];
  for (let i = 0; i < n; i++) {
    a = wrap(a + step * pitch[i]);
    const s = sine(a), c = cosine(a), z = s * s, s3 = s * (3 - 4 * z), c3 = c * (1 - 4 * z);
    out[i] = (s + s * c + .28 * s3 + bright * (.56 * s * c * (1 - 2 * z) + .14 * s3 * c3)) / 1.7;
  }
  v.ph[0] = a;
};
TONES[I.EPIANO] = (v, n, start, pitch) => {
  const out = v.out, step = v.freq / v.sr, k = v.fade(2.6, 1), tine = v.fade(22, 1), depth = 1.6 * (.4 + .6 * v.bright);
  let a = v.ph[0], b = v.ph[1], e = v.fade(2.6, start), g = v.fade(22, start);
  for (let i = 0; i < n; i++, e *= k, g *= tine) {
    const dt = step * pitch[i];
    a = wrap(a + dt); b = wrap(b + dt * 14);
    out[i] = sine(a + (depth * e + .22) / TAU * sine(a)) + .07 * g * sine(b);
  }
  v.ph[0] = a; v.ph[1] = b;
};
TONES[I.BELL] = (v, n, start, pitch) => {
  const out = v.out, step = v.freq / v.sr, k = v.fade(1.2, 1), upper = v.fade(2.5, 1);
  let a = v.ph[0], b = v.ph[1], c = v.ph[2], e = v.fade(1.2, start), g = v.fade(2.5, start);
  for (let i = 0; i < n; i++, e *= k, g *= upper) {
    const dt = step * pitch[i];
    a = wrap(a + dt); b = wrap(b + dt * 3.5); c = wrap(c + dt * 2.76);
    out[i] = sine(a + 1.5 / TAU * e * sine(b)) + .22 * g * sine(c);
  }
  v.ph[0] = a; v.ph[1] = b; v.ph[2] = c;
};
TONES[I.PLUCK] = (v, n) => { // Karplus-Strong: the read head trails the write head by a constant, fractional delay
  const out = v.out, ks = v.ks, size = ks.length, damp = v.damp;
  let write = v.write, y = v.y, read = write - v.delay;
  if (read < 0) read += size;
  let at = Math.floor(read), from = ks[at];
  const frac = read - at;
  for (let i = 0; i < n; i++) {
    if (++at === size) at = 0;
    const to = ks[at], x = from + (to - from) * frac;
    ks[write] = (x + y) * damp;
    if (++write === size) write = 0;
    y = x; from = to; out[i] = x * 1.6;
  }
  v.write = write; v.y = y;
};
TONES[I.PIANO] = (v, n, start, pitch) => {
  // Six decaying partials as damped resonators, y = 2k cos(w) y1 - k² y2, seeded from their exact phase every block.
  const out = v.out, seed = v.aux, hammer = v.sr * .006, decay = .55 + v.freq / 700;
  let wow = 0;
  for (let i = 0; i < n; i++) wow += pitch[i];
  for (let p = 0; p < 6; p++) {
    const w = v.inc[p] * wow / n, k = v.coef[p], g = v.amp[p] * v.fade(decay * (1 + .55 * p), start);
    seed[p] = g * Math.sin(TAU * v.ph[p]); seed[p + 6] = g / k * Math.sin(TAU * (v.ph[p] - w)); seed[p + 12] = 2 * k * Math.cos(TAU * w); seed[p + 18] = -k * k;
    v.ph[p] = wrap(v.ph[p] + w * n);
  }
  out.fill(0, 0, n);
  for (let p = 0; p < 6; p += 3) {
    const a = seed[p + 12], b = seed[p + 13], c = seed[p + 14], d = seed[p + 18], e = seed[p + 19], f = seed[p + 20];
    let x1 = seed[p], y1 = seed[p + 1], z1 = seed[p + 2], x2 = seed[p + 6], y2 = seed[p + 7], z2 = seed[p + 8];
    for (let i = 0; i < n; i++) {
      const x = a * x1 + d * x2, y = b * y1 + e * y2, z = c * z1 + f * z2;
      x2 = x1; x1 = x; y2 = y1; y1 = y; z2 = z1; z1 = z; out[i] += x + y + z;
    }
  }
  for (let i = 0; i < n && start + i + 1 < hammer; i++) out[i] += v.noise() * .05 * v.bright * (1 - (start + i + 1) / hammer);
};
TONES[I.MALLET] = (v, n, start, pitch) => {
  const out = v.out, step = v.freq / v.sr, k = v.fade(14, 1), hammer = v.sr * .003;
  let a = v.ph[0], b = v.ph[1], e = v.fade(14, start);
  for (let i = 0; i < n; i++, e *= k) {
    const dt = step * pitch[i];
    a = wrap(a + dt); b = wrap(b + dt * 4.07);
    out[i] = sine(a) + .35 * e * sine(b);
  }
  v.ph[0] = a; v.ph[1] = b;
  for (let i = 0; i < n && start + i + 1 < hammer; i++) out[i] += v.f1.run(v.noise()) * .25;
};
TONES[I.CHOIR] = (v, n, start, pitch) => {
  const out = v.out, source = v.aux, sr = v.sr, step = v.freq / sr;
  let a = v.ph[0], b = v.ph[1];
  for (let i = 0; i < n; i++) {
    const dt = step * pitch[i];
    a = wrap(a + dt * 1.003); b = wrap(b + dt * .997);
    source[i] = blep(a, dt) + blep(b, dt);
  }
  v.ph[0] = a; v.ph[1] = b;
  out.fill(0, 0, n);
  for (let from = 0, to; from < n; from = to) { // the vowel moves every 64 frames of the note
    const t = start + from;
    if (t % 64 === 0) { const m = .5 + .5 * sine(v.lfo + t / sr * .07); v.f1.set(sr, 800 - 350 * m, 6); v.f2.set(sr, 1150 - 350 * m, 7); v.f3.set(sr, 2900 - 120 * m, 9); }
    to = Math.min(n, from + 64 - t % 64);
    v.f1.formant(source, out, from, to, .9); v.f2.formant(source, out, from, to, .54); v.f3.formant(source, out, from, to, .225);
  }
};
TONES[I.FLUTE] = (v, n, start, pitch) => {
  const out = v.out, sr = v.sr, step = v.freq / sr, lfo = v.lfo;
  let a = v.ph[0];
  for (let i = 0; i < n; i++) {
    const t = (start + i) / sr;
    a = wrap(a + step * pitch[i] * (1 + .0045 * sine(5.2 * t + lfo) * Math.min(1, t / .7)));
    const s = sine(a);
    out[i] = s * (1.18 + .36 * cosine(a) - .24 * s * s) + .1 * v.f1.run(v.noise());
  }
  v.ph[0] = a;
};
TONES[I.BASS] = (v, n, start, pitch) => {
  const out = v.out, step = v.freq / v.sr, second = 2 * (.18 + .25 * v.bright);
  let a = v.ph[0];
  for (let i = 0; i < n; i++) { a = wrap(a + step * pitch[i]); const s = sine(a); out[i] = s * (1.18 + second * cosine(a) - .24 * s * s); }
  v.ph[0] = a;
};
TONES[I.SUB] = (v, n, start, pitch) => {
  const out = v.out, step = v.freq / v.sr;
  let a = v.ph[0];
  for (let i = 0; i < n; i++) { a = wrap(a + step * pitch[i]); out[i] = sine(a) * (1 + .12 * cosine(a)); }
  v.ph[0] = a;
};
TONES[I.SYNTH] = (v, n, start, pitch) => {
  const out = v.out, step = v.freq / v.sr;
  let a = v.ph[0], b = v.ph[1];
  for (let i = 0; i < n; i++) {
    const dt = step * pitch[i];
    a = wrap(a + dt); b = wrap(b + dt * 1.006);
    out[i] = .5 * (blep(a, dt) + blep(b, dt));
  }
  v.ph[0] = a; v.ph[1] = b;
  for (let from = 0, to; from < n; from = to) { // the filter closes in steps of 16 frames
    const t = start + from;
    if (t % 16 === 0) v.f1.set(v.sr, v.freq * (1.2 + (3 + 9 * v.bright) * v.fade(9, t)), 1.4);
    to = Math.min(n, from + 16 - t % 16);
    v.f1.lowpass(out, from, to);
  }
};
TONES[I.GLASS] = (v, n, start, pitch) => {
  const out = v.out, step = v.freq / v.sr, k = v.fade(3, 1), upper = v.fade(6, 1);
  let a = v.ph[0], b = v.ph[1], c = v.ph[2], e = v.fade(3, start), g = v.fade(6, start);
  for (let i = 0; i < n; i++, e *= k, g *= upper) {
    const dt = step * pitch[i];
    a = wrap(a + dt); b = wrap(b + dt * 2.76); c = wrap(c + dt * 5.4);
    out[i] = sine(a) + .3 * e * sine(b) + .12 * g * sine(c);
  }
  v.ph[0] = a; v.ph[1] = b; v.ph[2] = c;
};
TONES[I.KICK] = (v, n, start) => {
  const out = v.out, sr = v.sr, k = v.fade(30, 1), click = sr * .002;
  let a = v.ph[0], e = v.fade(30, start);
  for (let i = 0; i < n; i++, e *= k) { a = wrap(a + (44 + 80 * e) / sr); out[i] = sine(a); }
  v.ph[0] = a;
  for (let i = 0; i < n && start + i + 1 < click; i++) out[i] += v.noise() * .2;
};
TONES[I.SNARE] = (v, n, start) => {
  const out = v.out, k = v.fade(4, 1), body = v.fade(35, 1);
  let e = v.fade(4, start), g = v.fade(35, start);
  for (let i = 0; i < n; i++, e *= k, g *= body) out[i] = v.f1.run(v.noise()) * 1.4 * e + .4 * g * sine(190 * (start + i) / v.sr);
};
TONES[I.HAT] = (v, n) => { for (let i = 0; i < n; i++) { v.f1.run(v.noise()); v.out[i] = v.f1.high; } };
TONES[I.SHAKER] = (v, n) => { for (let i = 0; i < n; i++) { v.f1.run(v.noise()); v.out[i] = v.f1.band * 1.5; } };
TONES[I.RIM] = (v, n, start) => {
  const k = v.fade(70, 1);
  let e = v.fade(70, start);
  for (let i = 0; i < n; i++, e *= k) { v.f1.run(v.noise()); v.out[i] = .6 * sine(820 * (start + i) / v.sr) * e + v.f1.band * .8; }
};
TONES[I.BRUSH] = (v, n) => { for (let i = 0; i < n; i++) v.out[i] = v.f1.run(v.noise()); };

// Smoothed controls, as indices into now/goal/slope. The first eight move at a constant rate, the rest settle
// exponentially; the eight atmosphere levels come last.
const INTENSITY = 0, MUSIC = 1, BASS = 2, MELODY = 3, BEAT = 4, SPACE = 5, STEREO = 6, AIR = 7, RATE = 8, TONE = 9, TAPE = 10, VINYL = 11, DELAY = 12, SIZE = 13, TIME = 14, TEXTURES = 15;
const LINEAR = 8, CONTROLS = TEXTURES + AMBIENCES.length;
const FLOOR = 1e-18; // -360 dB: keeps idle filters and delay lines out of slow denormal arithmetic
const buffer = () => new Float64Array(BLOCK);

/** Composer + voice pool + mixer + effects. render() is the only entry point on the audio thread. */
export class Renderer {
  constructor(sampleRate, settings) {
    if (!(sampleRate >= 8000 && sampleRate <= 192000)) throw RangeError('Unsupported sample rate');
    const sr = sampleRate;
    this.sr = sr; this.settings = settings; this.pending = null;
    this.composer = new Composer(settings);
    // Stage buffers: one bus per layer (chords and arpeggios share one), then the stereo mix and its modulators.
    this.padL = buffer(); this.padR = buffer(); this.melL = buffer(); this.melR = buffer(); this.bassM = buffer(); this.drumL = buffer(); this.drumR = buffer();
    this.lefts = [this.padL, this.padL, this.melL, this.bassM, this.drumL]; this.rights = [this.padR, this.padR, this.melR, null, this.drumR];
    this.pitch = buffer().fill(1); this.warped = false; this.dip = buffer(); this.send = buffer(); this.wetL = buffer(); this.wetR = buffer(); this.gain = buffer();
    this.noise = buffer(); this.pops = buffer(); this.crackles = buffer(); this.drips = buffer();
    const work = [buffer(), buffer(), buffer()];
    this.voices = []; for (let i = 0; i < 40; i++) this.voices.push(new Voice(sr, work));
    const cap = 512;
    this.cap = cap; this.evTime = new Float64Array(cap); this.evDur = new Float64Array(cap); this.evMidi = new Float64Array(cap);
    this.evVel = new Float64Array(cap); this.evInst = new Int32Array(cap); this.evLayer = new Int32Array(cap); this.evPan = new Float64Array(cap);
    this.head = 0; this.count = 0; this.barStart = Math.round(sr * .05); this.frames = 0;
    // Recent note-ons for the score display: time (s), midi, layer, velocity, length (s).
    this.log = new Float64Array(64 * 5); this.logHead = 0; this.logTotal = 0;
    this.noiseRng = new Rng((settings.seed ^ 0x51f15e) >>> 0);
    this.voiceSeed = new Rng((settings.seed ^ 0x2545f491) >>> 0);
    this.playing = false; this.envelope = 0; this.played = 0; this.session = 1; this.volume = this.loudness();
    this.ramp = 1 / (sr * .3); this.smooth = 1 - Math.exp(-1 / (sr * .2));
    this.dSize = Math.ceil(sr * 1.25); this.dL = new Float32Array(this.dSize); this.dR = new Float32Array(this.dSize); this.dWrite = 0;
    this.now = new Float64Array(CONTROLS); this.goal = new Float64Array(CONTROLS); this.slope = new Float64Array(CONTROLS);
    this.aim(); this.now.set(this.goal);
    this.pulseL = new PulseBand(sr); this.pulseR = new PulseBand(sr); this.pulseEcho = new PulseBand(sr);
    this.amPhase = 0; this.wow = 0; this.flutter = 0; this.lp1L = 0; this.lp1R = 0; this.lp2L = 0; this.lp2R = 0;
    this.brown = 0; this.slow = 0; this.mid = 0; this.fast = 0; this.crackle = 0; this.drip = 0; this.ambL = 0; this.ambR = 0; this.pop = 0; this.gurgle = 900;
    this.windF = new Svf(); this.windF.set(sr, 600, 2); this.streamF = new Svf(); this.streamF.set(sr, 900, 6);
    // A 4-line feedback delay network reverb behind a pre-delay and two diffusers; two more decorrelate its outputs.
    const lengths = [.0371, .0437, .0497, .0563];
    this.fdn = []; this.fdnLen = new Int32Array(4); this.fdnIdx = new Int32Array(4); this.fdnLp = new Float64Array(4); this.fdnGain = new Float64Array(4);
    for (let i = 0; i < 4; i++) { this.fdnLen[i] = Math.round(lengths[i] * sr * 1.9); this.fdn.push(new Float32Array(this.fdnLen[i])); }
    this.ap = [.0047, .0036, .0127, .0093].map(seconds => new Float32Array(Math.round(sr * seconds))); this.apIdx = new Int32Array(4);
    this.pre = new Float32Array(Math.round(sr * .018)); this.preIdx = 0;
    this.limit = 1;
    this.updateReverb();
    this.sinkBar = 0; this.sinkSpb = 1;
    this.sink = {note: (beat, beats, midi, velocity, inst, layer, pan) => this.push(beat, beats, midi, velocity, inst, layer, pan)};
  }
  /** The master volume asked for: exactly zero once every layer is muted. */
  loudness() {
    const s = this.settings;
    return s.musicVolume > 0 || s.bassVolume > 0 || s.melodyVolume > 0 || s.beatVolume > 0 || (s.ambience !== 'none' && s.ambienceVolume > 0) ? s.volume : 0;
  }
  /** Points every control at the value the settings and the style ask for. */
  aim() {
    const s = this.settings, goal = this.goal, st = this.composer.style;
    goal[INTENSITY] = s.intensity; goal[MUSIC] = s.musicVolume; goal[BASS] = s.bassVolume; goal[MELODY] = s.melodyVolume; goal[BEAT] = s.beatVolume;
    goal[SPACE] = s.space; goal[STEREO] = s.stereo; goal[AIR] = s.ambienceVolume; goal[RATE] = s.rateHz;
    goal[TONE] = 1 - Math.exp(-TAU * 650 * Math.pow(2, s.brightness * 5) / this.sr);
    goal[TAPE] = st.tape; goal[VINYL] = st.vinyl; goal[DELAY] = st.delay; goal[SIZE] = st.reverb;
    goal[TIME] = Math.min(this.dSize - 4, this.sr * 60 / this.composer.bpm * .75);
    for (let i = 0; i < AMBIENCES.length; i++) goal[TEXTURES + i] = AMBIENCES[i] === s.ambience ? 1 : 0;
  }
  /** Plans each control over the next n frames as a straight line; slope is exactly zero once it has settled. */
  glide(n) {
    const now = this.now, goal = this.goal, slope = this.slope, reach = this.ramp * n;
    const eased = 1 - Math.pow(1 - this.smooth, n), slowly = 1 - Math.pow(1 - this.smooth * .2, n);
    for (let c = 0; c < CONTROLS; c++) {
      const d = goal[c] - now[c];
      slope[c] = (c < LINEAR ? Math.max(-reach, Math.min(reach, d)) : Math.abs(d) < 1e-7 ? d : d * (c === TIME ? slowly : eased)) / n;
    }
  }
  /** Moves the controls to the end of the planned block. */
  settle(n) {
    const now = this.now, goal = this.goal, slope = this.slope;
    for (let c = 0; c < CONTROLS; c++) if (slope[c] !== 0) { now[c] += slope[c] * n; if (Math.abs(goal[c] - now[c]) < 1e-9) now[c] = goal[c]; }
  }
  updateReverb() {
    const rt60 = 1.1 + 4.6 * this.now[SIZE] * (.35 + .65 * this.now[SPACE]);
    for (let i = 0; i < 4; i++) this.fdnGain[i] = Math.pow(10, -3 * this.fdnLen[i] / (rt60 * this.sr));
  }
  setSettings(next) { this.pending = next; this.settings = next; }
  setPlaying(playing) { this.playing = playing; }
  isSilent() { return this.envelope === 0; }
  framesGenerated() { return this.frames; }

  push(beat, beats, midi, velocity, inst, layer, pan) {
    if (this.count >= this.cap) return;
    const time = this.sinkBar + beat * this.sinkSpb;
    let slot = (this.head + this.count) % this.cap;
    // Insertion within the current bar keeps the ring sorted by start time.
    let moved = 0;
    while (moved < this.count) {
      const prev = (slot - 1 + this.cap) % this.cap;
      if (this.evTime[prev] <= time || this.evTime[prev] < this.sinkBar) break;
      this.copy(prev, slot); slot = prev; moved++;
    }
    this.evTime[slot] = time; this.evDur[slot] = beats * this.sinkSpb; this.evMidi[slot] = midi; this.evVel[slot] = velocity;
    this.evInst[slot] = inst; this.evLayer[slot] = layer; this.evPan[slot] = pan; this.count++;
  }
  copy(from, to) {
    this.evTime[to] = this.evTime[from]; this.evDur[to] = this.evDur[from]; this.evMidi[to] = this.evMidi[from]; this.evVel[to] = this.evVel[from];
    this.evInst[to] = this.evInst[from]; this.evLayer[to] = this.evLayer[from]; this.evPan[to] = this.evPan[from];
  }
  composeUntil(frame) {
    while (this.barStart < frame) {
      if (this.pending) {
        if (this.pending.seed !== this.composer.settings.seed) { this.composer = new Composer(this.pending); this.voiceSeed = new Rng((this.pending.seed ^ 0x2545f491) >>> 0); }
        else this.composer.configure(this.pending, false);
        this.pending = null;
      }
      const spb = this.sr * 60 / this.composer.bpm;
      this.sinkBar = this.barStart; this.sinkSpb = spb;
      this.composer.bar(this.sink);
      this.barStart += Math.round(spb * 4);
    }
  }
  trigger(slot) {
    let voice = null, quietest = 2;
    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i];
      if (!v.active) { voice = v; break; }
      const level = v.env * (v.stage === 2 ? .5 : 1) * (v.layer === L.BASS ? 3 : 1);
      if (level < quietest) { quietest = level; voice = v; }
    }
    const midi = this.evMidi[slot], layer = this.evLayer[slot], inst = this.evInst[slot];
    voice.start(inst, layer, midi, this.evVel[slot], Math.max(1, Math.round(this.evDur[slot])), this.evPan[slot], Math.floor(this.voiceSeed.next() * 4294967295), this.settings.brightness);
    const at = this.logHead * 5;
    this.log[at] = this.evTime[slot] / this.sr; this.log[at + 1] = midi; this.log[at + 2] = layer; this.log[at + 3] = this.evVel[slot]; this.log[at + 4] = this.evDur[slot] / this.sr;
    this.logHead = (this.logHead + 1) % 64; this.logTotal++;
  }

  /** Renders stereo frames into left/right (or interleaved when right is null) starting at offset 0. */
  render(left, right, frameCount) {
    this.composeUntil(this.frames + frameCount + Math.round(this.sr * .1));
    this.aim();
    const now = this.now;
    for (let at = 0; at < frameCount;) {
      while (this.count > 0 && this.evTime[this.head] <= this.frames) { this.trigger(this.head); this.head = (this.head + 1) % this.cap; this.count--; }
      // Up to the next note, and on a fixed grid so that the host's buffer size does not matter.
      let n = Math.min(frameCount - at, BLOCK - this.frames % BLOCK);
      if (this.count > 0) n = Math.min(n, Math.ceil(this.evTime[this.head]) - this.frames);
      this.glide(n);
      if (this.frames % 1024 === 0) this.updateReverb();
      const worn = now[TAPE] > .001 || now[VINYL] > .001, airy = now[AIR] + this.slope[AIR] > 0 && this.textured();
      if (worn || airy) this.drawNoise(n, worn, airy);
      this.mixVoices(n); this.mixMusic(n, worn); this.mixSpace(n);
      if (airy) this.mixAir(n);
      this.level(n); this.master(n, left, right, at);
      this.settle(n);
      at += n; this.frames += n;
    }
  }
  textured() { for (let c = TEXTURES; c < CONTROLS; c++) if (this.now[c] > 1e-5 || this.goal[c] > 0) return true; return false; }
  /** The shared noise source and its random events, drawn in a fixed order for the stages that use them. */
  drawNoise(n, worn, airy) {
    const rng = this.noiseRng, noise = this.noise, pops = this.pops, crackles = this.crackles, drips = this.drips, odds = .00012 * this.now[VINYL];
    let pop = this.pop, crackle = this.crackle, drip = this.drip;
    for (let i = 0; i < n; i++) {
      noise[i] = rng.next() * 2 - 1;
      if (worn) { pop = pop > 1e-9 ? pop * .9 : 0; if (rng.next() < odds) pop = rng.next() * .5; pops[i] = pop; }
      if (airy) {
        crackle *= .985; if (rng.next() < .0007) crackle = .3 + rng.next() * .7; crackles[i] = crackle;
        drip *= .993; if (rng.next() < .0009) drip = rng.next(); drips[i] = drip;
        if ((this.frames + i) % 256 === 0) this.gurgle = 600 + rng.next() * 1400;
      }
    }
    this.pop = pop; this.crackle = crackle; this.drip = drip;
  }
  /** Tape wow and flutter, then every sounding voice into the bus of its layer. */
  mixVoices(n) {
    const pitch = this.pitch, step = 1 / this.sr, slope = this.slope[TAPE];
    let tape = this.now[TAPE], wow = this.wow, flutter = this.flutter;
    if (tape !== 0 || slope !== 0) {
      for (let i = 0; i < n; i++) {
        tape += slope; wow = wrap(wow + .45 * step); flutter = wrap(flutter + 6.1 * step);
        pitch[i] = 1 + tape * (.0028 * sine(wow) + .0007 * sine(flutter));
      }
      this.warped = true;
    } else {
      wow = wrap(wow + n * .45 * step); flutter = wrap(flutter + n * 6.1 * step);
      if (this.warped) { pitch.fill(1); this.warped = false; }
    }
    this.wow = wow; this.flutter = flutter;
    this.padL.fill(0); this.padR.fill(0); this.melL.fill(0); this.melR.fill(0); this.bassM.fill(0); this.drumL.fill(0); this.drumR.fill(0);
    for (let i = 0; i < this.voices.length; i++) { const v = this.voices[i]; if (v.active) v.render(n, pitch, this.lefts[v.layer], this.rights[v.layer]); }
  }
  /** Chords, arpeggios and melody: levels, rhythmic pulse, tape wear and tone. The mix stays in padL/padR, the echo's share in send. */
  mixMusic(n, worn) {
    const {now, slope, padL, padR, melL, melR, send, dip} = this, step = 1 / this.sr;
    const dMusic = slope[MUSIC], dMelody = slope[MELODY], dDepth = slope[INTENSITY], dRate = slope[RATE], dTone = slope[TONE];
    let music = now[MUSIC], melody = now[MELODY], depth = now[INTENSITY], rate = now[RATE], phase = this.amPhase;
    for (let i = 0; i < n; i++) {
      music += dMusic; melody += dMelody; depth += dDepth; rate += dRate;
      const chords = padL[i] * music, tune = melL[i] * melody;
      send[i] = tune + chords * .3 + FLOOR; padL[i] = chords + tune + FLOOR; padR[i] = padR[i] * music + melR[i] * melody + FLOOR;
      phase = wrap(phase + rate * step); dip[i] = depth * .5 * (1 - sine(phase));
    }
    this.amPhase = phase;
    // Pulse the low mids of chords, arpeggios and melody; bass, drums and atmosphere bypass it.
    this.pulseL.process(padL, dip, n); this.pulseR.process(padR, dip, n); this.pulseEcho.process(send, dip, n);
    if (worn) {
      const {noise, pops} = this, dTape = slope[TAPE], dVinyl = slope[VINYL];
      let tape = now[TAPE], vinyl = now[VINYL];
      music = now[MUSIC];
      for (let i = 0; i < n; i++) {
        tape += dTape; vinyl += dVinyl; music += dMusic;
        const grain = (noise[i] * .006 * tape + pops[i] * .08 * vinyl) * music, drive = 1 + tape * .8, undo = 1 / drive;
        padL[i] = soft((padL[i] + grain) * drive) * undo; padR[i] = soft((padR[i] + grain) * drive) * undo;
      }
    }
    let tone = now[TONE], lp1L = this.lp1L, lp2L = this.lp2L, lp1R = this.lp1R, lp2R = this.lp2R;
    for (let i = 0; i < n; i++) {
      tone += dTone;
      lp1L += tone * (padL[i] - lp1L); lp2L += tone * (lp1L - lp2L); padL[i] = lp2L;
      lp1R += tone * (padR[i] - lp1R); lp2R += tone * (lp1R - lp2R); padR[i] = lp2R;
    }
    this.lp1L = lp1L; this.lp2L = lp2L; this.lp1R = lp1R; this.lp2R = lp2R;
  }
  /** Bass and drum levels, the tempo-synced ping-pong delay and the reverb. */
  mixSpace(n) {
    const {now, slope, padL, padR, bassM, drumL, drumR, send, dL, dR, dSize, wetL, wetR} = this;
    const dBass = slope[BASS], dBeat = slope[BEAT], dSpace = slope[SPACE], dMix = slope[DELAY], dTime = slope[TIME];
    let bass = now[BASS], beat = now[BEAT], space = now[SPACE], mix = now[DELAY], time = now[TIME], write = this.dWrite;
    for (let i = 0; i < n; i++) {
      bass += dBass; beat += dBeat; space += dSpace; mix += dMix; time += dTime;
      bassM[i] *= bass; drumL[i] *= beat; drumR[i] *= beat;
      let read = write - time; if (read < 0) read += dSize;
      const at = Math.floor(read), next = at + 1 === dSize ? 0 : at + 1, frac = read - at, feedback = .28 + .32 * space;
      const echoL = dL[at] + (dL[next] - dL[at]) * frac, echoR = dR[at] + (dR[next] - dR[at]) * frac;
      dL[write] = send[i] * mix * (.35 + .65 * space) + echoR * feedback; dR[write] = echoL * feedback;
      if (++write === dSize) write = 0;
      wetL[i] = (padL[i] + padR[i]) * .5 + bassM[i] * .2 + (drumL[i] + drumR[i]) * .1 + (echoL + echoR) * .3;
    }
    this.dWrite = write;
    // Reverb: pre-delay → 2 diffusers → 4-line Householder FDN with damping → a decorrelating diffuser per side.
    const pre = this.pre;
    let p = this.preIdx;
    for (let i = 0; i < n; i++) { const held = pre[p]; pre[p] = wetL[i]; wetL[i] = held; if (++p === pre.length) p = 0; }
    this.preIdx = p;
    this.diffuse(0, wetL, .6, n); this.diffuse(1, wetL, .6, n);
    const [f0, f1, f2, f3] = this.fdn, idx = this.fdnIdx, lp = this.fdnLp, [g0, g1, g2, g3] = this.fdnGain, keep = .65 + .25 * this.settings.brightness;
    let [i0, i1, i2, i3] = idx, [l0, l1, l2, l3] = lp;
    for (let i = 0; i < n; i++) {
      const x = wetL[i], o0 = f0[i0], o1 = f1[i1], o2 = f2[i2], o3 = f3[i3], sum = (o0 + o1 + o2 + o3) * .5;
      l0 += keep * ((o0 - sum) * g0 - l0); f0[i0] = x + l0; if (++i0 === f0.length) i0 = 0;
      l1 += keep * ((o1 - sum) * g1 - l1); f1[i1] = x + l1; if (++i1 === f1.length) i1 = 0;
      l2 += keep * ((o2 - sum) * g2 - l2); f2[i2] = x + l2; if (++i2 === f2.length) i2 = 0;
      l3 += keep * ((o3 - sum) * g3 - l3); f3[i3] = x + l3; if (++i3 === f3.length) i3 = 0;
      wetL[i] = o0 + o2 * .6; wetR[i] = o1 + o3 * .6;
    }
    idx[0] = i0; idx[1] = i1; idx[2] = i2; idx[3] = i3; lp[0] = l0; lp[1] = l1; lp[2] = l2; lp[3] = l3;
    this.diffuse(2, wetL, .5, n); this.diffuse(3, wetR, .5, n);
  }
  /** Runs x through all-pass number k in place. */
  diffuse(k, x, gain, n) {
    const ring = this.ap[k];
    let at = this.apIdx[k];
    for (let i = 0; i < n; i++) { const held = ring[at], v = x[i] + held * gain; ring[at] = v; x[i] = held - v * gain; if (++at === ring.length) at = 0; }
    this.apIdx[k] = at;
  }
  /** Generated atmosphere. It joins the drum bus after the reverb has taken its share, so it stays dry. */
  mixAir(n) {
    const {now, slope, goal, noise, crackles, drips, drumL, drumR, windF, streamF, sr} = this, dAir = slope[AIR];
    const heard = k => now[TEXTURES + k] > 0 || goal[TEXTURES + k] > 0, share = (k, i) => now[TEXTURES + k] + slope[TEXTURES + k] * (i + 1);
    const rain = heard(0), stream = heard(1), ocean = heard(2), wind = heard(3), fire = heard(4), night = heard(5), browns = heard(6), pinks = heard(7);
    if (this.frames % 256 === 0) { const t = this.frames / sr / TAU; windF.set(sr, 400 + 500 * (.5 + .5 * sine(t * .37) * sine(t * .11)), 1.6); streamF.set(sr, this.gurgle, 7); }
    let {brown, slow, mid, fast, ambL, ambR} = this, volume = now[AIR];
    for (let i = 0; i < n; i++) {
      const x = noise[i], t = (this.frames + i) / sr;
      volume += dAir;
      brown = .997 * brown + .035 * x; slow = .98 * slow + .02 * x; mid = .85 * mid + .15 * x; fast = .5 * fast + .5 * x;
      const pink = slow * 2.5 + mid * .8 + fast * .3 + x * .08;
      let value = 0;
      if (rain) value += share(0, i) * (x * .35 + fast * .2 + drips[i] * x * .55);
      if (stream) value += share(1, i) * (streamF.run(x) * 1.8 + mid * .3);
      if (ocean) { const swell = sine(t / 18); value += share(2, i) * pink * (.2 + .8 * swell * swell); }
      if (wind) { const gust = sine(t / 10); value += share(3, i) * windF.run(x) * (1 + gust * gust); }
      if (fire) value += share(4, i) * (brown * .5 + x * crackles[i]);
      if (night) {
        const cycle = t * 1.1 - Math.floor(t * 1.1), chirp = cycle < .3 ? sine(4300 * t) * Math.max(0, sine(cycle * 23)) * (.5 + .5 * sine(t * .23 / TAU)) : 0;
        value += share(5, i) * (chirp * .18 + slow * .6);
      }
      if (browns) value += share(6, i) * brown * 2.5;
      if (pinks) value += share(7, i) * pink;
      ambL += .35 * (soft(value) * volume * .28 - ambL);
      ambR += .35 * (soft(value * (1 - .3 * share(2, i)) + mid * .2 * (share(0, i) + share(3, i))) * volume * .28 - ambR);
      drumL[i] += ambL; drumR[i] += ambR;
    }
    this.brown = brown; this.slow = slow; this.mid = mid; this.fast = fast; this.ambL = ambL; this.ambR = ambR;
  }
  /** Master volume, the play/pause envelope and the end of a timed session, exact for every frame. */
  level(n) {
    const s = this.settings, sr = this.sr, gain = this.gain, ramp = this.ramp, rise = 1 / (sr * .4), fall = 1 / (sr * .18);
    // A timed session fades out over its last fadeOut seconds, counted in frames actually played (pauses excluded).
    // The last 20 ms are always ramped: the session ends on the audio clock even if the host timer is throttled and Fade is off.
    const target = this.loudness(), limit = s.duration * 60 * sr, fade = Math.min(limit, s.fadeOut * sr), click = sr * .02;
    let volume = this.volume, envelope = this.envelope, session = this.session, played = this.played;
    if (volume === target && envelope === (this.playing ? 1 : 0) && session === 1 && (!limit || limit - played - n > Math.max(fade, click))) {
      gain.fill(volume * envelope * .9, 0, n);
      if (this.playing) this.played += n;
      return;
    }
    const toward = (from, to) => Math.abs(to - from) <= ramp ? to : from + (to > from ? ramp : -ramp);
    for (let i = 0; i < n; i++) {
      volume = toward(volume, target);
      envelope = this.playing ? Math.min(1, envelope + rise) : Math.max(0, envelope - fall);
      if (this.playing) played++;
      const remaining = limit - played, ending = fade > 0 && remaining > 0 ? remaining / fade : 0;
      session = toward(session, fade > 0 && remaining < fade ? ending * ending : 1);
      if (limit && remaining < click) session = Math.min(session, Math.max(0, remaining / click));
      gain[i] = volume * envelope * session * .9;
    }
    this.volume = volume; this.envelope = envelope; this.session = session; this.played = played;
  }
  /** Sums the buses, sets the stereo width and limits into the host's buffers from frame `at`. */
  master(n, left, right, at) {
    const {now, slope, padL, padR, bassM, drumL, drumR, wetL, wetR, gain} = this, dSpace = slope[SPACE], dSize = slope[SIZE], dStereo = slope[STEREO];
    let space = now[SPACE], size = now[SIZE], stereo = now[STEREO], limit = this.limit;
    for (let i = 0; i < n; i++) {
      space += dSpace; size += dSize; stereo += dStereo;
      const wet = space * (.35 + .45 * size), l = padL[i] + bassM[i] + drumL[i] + wetL[i] * wet, r = padR[i] + bassM[i] + drumR[i] + wetR[i] * wet;
      const mid = (l + r) * .5, side = (l - r) * .5 * stereo, L0 = mid + side, R0 = mid - side, peak = Math.max(Math.abs(L0), Math.abs(R0));
      limit = peak * limit > .7 ? .7 / peak : Math.min(1, limit + .00002);
      const g = gain[i], outL = g === 0 ? 0 : soft(L0 * limit) * g, outR = g === 0 ? 0 : soft(R0 * limit) * g;
      if (right) { left[at + i] = outL; right[at + i] = outR; } else { left[(at + i) * 2] = outL; left[(at + i) * 2 + 1] = outR; }
    }
    this.limit = limit;
  }

  /** Note-ons since `since` (a running total), oldest first: [time, midi, layer, velocity, length]×n. */
  recentNotes(since) {
    const available = Math.min(64, this.logTotal - since), out = [];
    for (let k = available; k > 0; k--) { const at = ((this.logHead - k + 64) % 64) * 5; out.push(this.log[at], this.log[at + 1], this.log[at + 2], this.log[at + 3], this.log[at + 4]); }
    return out;
  }
}
