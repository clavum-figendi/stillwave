package net.stillwave.audio;

import java.util.Arrays;
import static net.stillwave.audio.Composer.*;
import static net.stillwave.audio.Wave.*;

/** One synthesizer voice: a port of Voice in web/js/engine/synth.js. Preallocated; start() never allocates. */
final class Voice {
    // attack s, decay time-constant s, sustain level, release s (to -60 dB), gain
    static final double[][] ENV = {
        {1.2, 3, .8, 2.5, .5}, {1.5, 3, .8, 3, .5}, {1.8, 4, .75, 3, .32}, {1.2, 3, .7, 3, .42}, {.08, 2, .85, .6, .3},
        {.004, 1.6, 0, .4, .55}, {.003, 2.2, 0, 1.6, .62}, {.002, 4, 0, .25, 1.1}, {.003, 2.6, 0, .6, .62}, {.002, .8, 0, .35, .7},
        {1.6, 4, .8, 3, .2}, {.12, 3, .85, .6, .5}, {.02, 1.5, .6, .25, .45}, {1, 4, .9, 2, .36}, {.003, .3, .15, .15, .32},
        {.004, 1.8, 0, 1.3, .58}, {.001, .2, 0, .05, .8}, {.001, .11, 0, .05, .45}, {.001, .035, 0, .02, .16}, {.012, .05, 0, .03, .32},
        {.001, .03, 0, .02, .5}, {.03, .17, 0, .08, .3},
    };
    private final double sr;
    final Rng rng = new Rng(1);
    // Block-sized scratch buffers shared by all voices of one generator: envelope, signal and an auxiliary.
    private final double[] shape, out, aux;
    private final double[] ph = new double[6], inc = new double[6], amp = new double[6], coef = new double[6];
    private final Svf f1 = new Svf(), f2 = new Svf(), f3 = new Svf();
    private final float[] ks;
    boolean active;
    int inst, layer, stage;
    long t, length;
    double freq, gain, attack, decay, sustain, release, env, gl, gr, bright, y, delay, damp, lfo;
    private int write;

    Voice(double sampleRate, double[] shape, double[] out, double[] aux) {
        sr = sampleRate; this.shape = shape; this.out = out; this.aux = aux;
        ks = new float[(int) Math.ceil(sampleRate / 60) + 4]; // the lowest note is C2, 65 Hz
    }

    void start(int inst, int layer, int midi, double velocity, long length, double pan, long seed, double brightness) {
        double[] e = ENV[inst];
        this.inst = inst; this.layer = layer; active = true; t = 0; this.length = length;
        freq = 440 * Math.pow(2, (midi - 69) / 12.0);
        gain = velocity * e[4];
        attack = 1 / Math.max(1, e[0] * sr); decay = Math.exp(-1 / (e[1] * sr)); sustain = e[2];
        release = Math.exp(Math.log(.001) / (e[3] * sr)); env = 0; stage = 0;
        double angle = (Math.max(-1, Math.min(1, pan)) + 1) * Math.PI / 4;
        gl = Math.cos(angle); gr = Math.sin(angle);
        rng.s = (int) seed; if (rng.s == 0) rng.s = 1;
        bright = brightness; y = 0;
        for (int i = 0; i < 6; i++) { ph[i] = rng.next(); amp[i] = 0; }
        f1.reset(); f2.reset(); f3.reset();
        double f = freq;
        if (inst == WARM) f1.set(sr, f * (2 + 7 * brightness), .7);
        else if (inst == PIANO) {
            double d = .55 + f / 700;
            for (int n = 1; n <= 6; n++) {
                inc[n - 1] = f * n * Math.sqrt(1 + .00035 * n * n) / sr;
                amp[n - 1] = Math.pow(n, -1.4) * (n == 1 ? 1 : .35 + .65 * brightness) * (n > 4 ? .6 : 1);
                coef[n - 1] = Math.exp(-d * (1 + .55 * (n - 1)) / sr);
            }
        } else if (inst == PLUCK) {
            double a = .06 + (.15 + .45 * brightness) * Math.min(1, f / 600), smooth = 0;
            delay = Math.min(ks.length - 3, Math.max(2, sr / f - .5)); write = (int) Math.ceil(delay) + 1;
            for (int i = 0; i < write; i++) { smooth += a * (noise() - smooth); ks[i] = (float) smooth; }
            damp = .4985 + .0012 * brightness - Math.min(.004, f / 400000);
        } else if (inst == SNARE) f1.set(sr, 1800, .8);
        else if (inst == HAT) f1.set(sr, 7200, .7);
        else if (inst == SHAKER) f1.set(sr, 5600, 1.4);
        else if (inst == RIM) f1.set(sr, 2100, 2);
        else if (inst == BRUSH) f1.set(sr, 4200, .5);
        else if (inst == FLUTE) f1.set(sr, f * 3, .5);
        else if (inst == MALLET) f1.set(sr, 2500, .7);
        lfo = rng.next();
    }

    private double noise() { return rng.next() * 2 - 1; }
    /** exp(-rate × seconds) after that many frames. Tones start from it and advance by the constant fade(rate, 1). */
    private double fade(double rate, long frames) { return Math.exp(-rate * frames / sr); }

    /** Writes the next envelope values and returns how many there are: fewer than n once the voice falls silent. */
    private int envelope(int n) {
        double[] shape = this.shape;
        double env = this.env;
        int i = 0;
        while (i < n) {
            if (t >= length) stage = 2;
            int from = i, end = stage == 2 ? n : (int) Math.min(n, i + length - t);
            if (stage == 0) {
                while (i < end && env < 1) shape[i++] = env = Math.min(1, env + attack);
                if (env == 1) stage = 1;
            } else { // decay and release both shrink the distance to a floor by a constant factor
                double floor = stage == 2 ? 0 : sustain, factor = stage == 2 ? release : decay, least = floor == 0 && t > 64 ? 1e-5 : 0, rest = env - floor;
                while (i < end && (rest *= factor) >= least) shape[i++] = floor + rest;
                env = floor + rest;
                if (i < end) { active = false; break; }
            }
            t += i - from;
        }
        this.env = env;
        return i;
    }

    /** Adds n frames to a stereo bus, or to left alone when right is null; pitch is the tape wow multiplier per frame. */
    void render(int n, double[] pitch, double[] left, double[] right) {
        long start = t;
        int count = envelope(n);
        if (count == 0) return;
        tone(count, start, pitch);
        double[] out = this.out, shape = this.shape;
        double gain = this.gain, l = gain * gl, r = gain * gr;
        if (right != null) for (int i = 0; i < count; i++) { double x = out[i] * shape[i]; left[i] += x * l; right[i] += x * r; }
        else for (int i = 0; i < count; i++) left[i] += out[i] * shape[i] * gain;
    }

    /** Writes n raw samples to out, beginning start frames into the note. One small method per instrument keeps the JITs happy. */
    private void tone(int n, long start, double[] pitch) {
        switch (inst) {
            case SINE: sineTone(n, pitch, .24); break;
            case TRI: triangle(n, pitch); break;
            case WARM: warm(n, pitch); break;
            case FMPAD: fmPad(n, start, pitch); break;
            case ORGAN: organ(n, pitch); break;
            case EPIANO: ePiano(n, start, pitch); break;
            case BELL: bell(n, start, pitch); break;
            case PLUCK: pluck(n); break;
            case PIANO: piano(n, start, pitch); break;
            case MALLET: mallet(n, start, pitch); break;
            case CHOIR: choir(n, start, pitch); break;
            case FLUTE: flute(n, start, pitch); break;
            case BASS: bass(n, pitch); break;
            case SUB: sineTone(n, pitch, .12); break;
            case SYNTH: synth(n, start, pitch); break;
            case GLASS: glass(n, start, pitch); break;
            case KICK: kick(n, start); break;
            case SNARE: snare(n, start); break;
            case HAT: for (int i = 0; i < n; i++) { f1.run(noise()); out[i] = f1.high; } break;
            case SHAKER: for (int i = 0; i < n; i++) { f1.run(noise()); out[i] = f1.band * 1.5; } break;
            case RIM: rim(n, start); break;
            case BRUSH: for (int i = 0; i < n; i++) out[i] = f1.run(noise()); break;
            default: Arrays.fill(out, 0, n, 0);
        }
    }
    // Whole-number harmonics are polynomials in the sine and cosine of the fundamental.
    private void sineTone(int n, double[] pitch, double second) {
        double[] out = this.out;
        double step = freq / sr, a = ph[0];
        for (int i = 0; i < n; i++) { a = wrap(a + step * pitch[i]); out[i] = sine(a) * (1 + second * cosine(a)); }
        ph[0] = a;
    }
    private void triangle(int n, double[] pitch) {
        double[] out = this.out;
        double step = freq / sr, a = ph[0];
        for (int i = 0; i < n; i++) {
            a = wrap(a + step * pitch[i]);
            double s = sine(a), z = s * s;
            out[i] = .81 * s * (1 - 1 / 3.0 + 1 / 5.0 - 1 / 7.0 + z * (4 / 9.0 - 20 / 25.0 + 56 / 49.0 + z * (16 / 25.0 - 112 / 49.0 + z * (64 / 49.0))));
        }
        ph[0] = a;
    }
    private void warm(int n, double[] pitch) {
        double[] out = this.out;
        double step = freq / sr, a = ph[0], b = ph[1], c = ph[2];
        for (int i = 0; i < n; i++) {
            double dt = step * pitch[i];
            a = wrap(a + dt * 1.0025); b = wrap(b + dt * .9975); c = wrap(c + dt * .5);
            out[i] = .5 * (blep(a, dt) + blep(b, dt)) + .3 * sine(c);
        }
        ph[0] = a; ph[1] = b; ph[2] = c;
        f1.lowpass(out, 0, n);
    }
    private void fmPad(int n, long start, double[] pitch) {
        double[] out = this.out;
        double step = freq / sr, k = fade(.6, 1), depth = .7 * (.5 + bright), a = ph[0], b = ph[1], e = fade(.6, start);
        for (int i = 0; i < n; i++, e *= k) {
            double dt = step * pitch[i];
            a = wrap(a + dt); b = wrap(b + dt * 2);
            out[i] = sine(a + (.45 + depth * e) / TAU * sine(b));
        }
        ph[0] = a; ph[1] = b;
    }
    private void organ(int n, double[] pitch) {
        double[] out = this.out;
        double step = freq / sr, bright = this.bright, a = ph[0];
        for (int i = 0; i < n; i++) {
            a = wrap(a + step * pitch[i]);
            double s = sine(a), c = cosine(a), z = s * s, s3 = s * (3 - 4 * z), c3 = c * (1 - 4 * z);
            out[i] = (s + s * c + .28 * s3 + bright * (.56 * s * c * (1 - 2 * z) + .14 * s3 * c3)) / 1.7;
        }
        ph[0] = a;
    }
    private void ePiano(int n, long start, double[] pitch) {
        double[] out = this.out;
        double step = freq / sr, k = fade(2.6, 1), tine = fade(22, 1), depth = 1.6 * (.4 + .6 * bright), a = ph[0], b = ph[1], e = fade(2.6, start), g = fade(22, start);
        for (int i = 0; i < n; i++, e *= k, g *= tine) {
            double dt = step * pitch[i];
            a = wrap(a + dt); b = wrap(b + dt * 14);
            out[i] = sine(a + (depth * e + .22) / TAU * sine(a)) + .07 * g * sine(b);
        }
        ph[0] = a; ph[1] = b;
    }
    private void bell(int n, long start, double[] pitch) {
        double[] out = this.out;
        double step = freq / sr, k = fade(1.2, 1), upper = fade(2.5, 1), a = ph[0], b = ph[1], c = ph[2], e = fade(1.2, start), g = fade(2.5, start);
        for (int i = 0; i < n; i++, e *= k, g *= upper) {
            double dt = step * pitch[i];
            a = wrap(a + dt); b = wrap(b + dt * 3.5); c = wrap(c + dt * 2.76);
            out[i] = sine(a + 1.5 / TAU * e * sine(b)) + .22 * g * sine(c);
        }
        ph[0] = a; ph[1] = b; ph[2] = c;
    }
    /** Karplus-Strong: the read head trails the write head by a constant, fractional delay. */
    private void pluck(int n) {
        double[] out = this.out;
        float[] ks = this.ks;
        int size = ks.length, write = this.write;
        double damp = this.damp, y = this.y, read = write - delay;
        if (read < 0) read += size;
        int at = (int) Math.floor(read);
        double frac = read - at, from = ks[at];
        for (int i = 0; i < n; i++) {
            if (++at == size) at = 0;
            double to = ks[at], x = from + (to - from) * frac;
            ks[write] = (float) ((x + y) * damp);
            if (++write == size) write = 0;
            y = x; from = to; out[i] = x * 1.6;
        }
        this.write = write; this.y = y;
    }
    /** Six decaying partials as damped resonators, y = 2k cos(w) y1 - k² y2, seeded from their exact phase every block. */
    private void piano(int n, long start, double[] pitch) {
        double[] out = this.out, seed = aux;
        double hammer = sr * .006, decay = .55 + freq / 700, wow = 0;
        for (int i = 0; i < n; i++) wow += pitch[i];
        for (int p = 0; p < 6; p++) {
            double w = inc[p] * wow / n, k = coef[p], g = amp[p] * fade(decay * (1 + .55 * p), start);
            seed[p] = g * Math.sin(TAU * ph[p]); seed[p + 6] = g / k * Math.sin(TAU * (ph[p] - w)); seed[p + 12] = 2 * k * Math.cos(TAU * w); seed[p + 18] = -k * k;
            ph[p] = wrap(ph[p] + w * n);
        }
        Arrays.fill(out, 0, n, 0);
        for (int p = 0; p < 6; p += 3) {
            double a = seed[p + 12], b = seed[p + 13], c = seed[p + 14], d = seed[p + 18], e = seed[p + 19], f = seed[p + 20];
            double x1 = seed[p], y1 = seed[p + 1], z1 = seed[p + 2], x2 = seed[p + 6], y2 = seed[p + 7], z2 = seed[p + 8];
            for (int i = 0; i < n; i++) {
                double x = a * x1 + d * x2, y = b * y1 + e * y2, z = c * z1 + f * z2;
                x2 = x1; x1 = x; y2 = y1; y1 = y; z2 = z1; z1 = z; out[i] += x + y + z;
            }
        }
        for (int i = 0; i < n && start + i + 1 < hammer; i++) out[i] += noise() * .05 * bright * (1 - (start + i + 1) / hammer);
    }
    private void mallet(int n, long start, double[] pitch) {
        double[] out = this.out;
        double step = freq / sr, k = fade(14, 1), hammer = sr * .003, a = ph[0], b = ph[1], e = fade(14, start);
        for (int i = 0; i < n; i++, e *= k) {
            double dt = step * pitch[i];
            a = wrap(a + dt); b = wrap(b + dt * 4.07);
            out[i] = sine(a) + .35 * e * sine(b);
        }
        ph[0] = a; ph[1] = b;
        for (int i = 0; i < n && start + i + 1 < hammer; i++) out[i] += f1.run(noise()) * .25;
    }
    private void choir(int n, long start, double[] pitch) {
        double[] out = this.out, source = aux;
        double step = freq / sr, a = ph[0], b = ph[1];
        for (int i = 0; i < n; i++) {
            double dt = step * pitch[i];
            a = wrap(a + dt * 1.003); b = wrap(b + dt * .997);
            source[i] = blep(a, dt) + blep(b, dt);
        }
        ph[0] = a; ph[1] = b;
        Arrays.fill(out, 0, n, 0);
        for (int from = 0, to; from < n; from = to) { // the vowel moves every 64 frames of the note
            long at = start + from;
            if (at % 64 == 0) { double m = .5 + .5 * sine(lfo + at / sr * .07); f1.set(sr, 800 - 350 * m, 6); f2.set(sr, 1150 - 350 * m, 7); f3.set(sr, 2900 - 120 * m, 9); }
            to = Math.min(n, from + 64 - (int) (at % 64));
            f1.formant(source, out, from, to, .9); f2.formant(source, out, from, to, .54); f3.formant(source, out, from, to, .225);
        }
    }
    private void flute(int n, long start, double[] pitch) {
        double[] out = this.out;
        double step = freq / sr, a = ph[0];
        for (int i = 0; i < n; i++) {
            double time = (start + i) / sr;
            a = wrap(a + step * pitch[i] * (1 + .0045 * sine(5.2 * time + lfo) * Math.min(1, time / .7)));
            double s = sine(a);
            out[i] = s * (1.18 + .36 * cosine(a) - .24 * s * s) + .1 * f1.run(noise());
        }
        ph[0] = a;
    }
    private void bass(int n, double[] pitch) {
        double[] out = this.out;
        double step = freq / sr, second = 2 * (.18 + .25 * bright), a = ph[0];
        for (int i = 0; i < n; i++) { a = wrap(a + step * pitch[i]); double s = sine(a); out[i] = s * (1.18 + second * cosine(a) - .24 * s * s); }
        ph[0] = a;
    }
    private void synth(int n, long start, double[] pitch) {
        double[] out = this.out;
        double step = freq / sr, a = ph[0], b = ph[1];
        for (int i = 0; i < n; i++) {
            double dt = step * pitch[i];
            a = wrap(a + dt); b = wrap(b + dt * 1.006);
            out[i] = .5 * (blep(a, dt) + blep(b, dt));
        }
        ph[0] = a; ph[1] = b;
        for (int from = 0, to; from < n; from = to) { // the filter closes in steps of 16 frames
            long at = start + from;
            if (at % 16 == 0) f1.set(sr, freq * (1.2 + (3 + 9 * bright) * fade(9, at)), 1.4);
            to = Math.min(n, from + 16 - (int) (at % 16));
            f1.lowpass(out, from, to);
        }
    }
    private void glass(int n, long start, double[] pitch) {
        double[] out = this.out;
        double step = freq / sr, k = fade(3, 1), upper = fade(6, 1), a = ph[0], b = ph[1], c = ph[2], e = fade(3, start), g = fade(6, start);
        for (int i = 0; i < n; i++, e *= k, g *= upper) {
            double dt = step * pitch[i];
            a = wrap(a + dt); b = wrap(b + dt * 2.76); c = wrap(c + dt * 5.4);
            out[i] = sine(a) + .3 * e * sine(b) + .12 * g * sine(c);
        }
        ph[0] = a; ph[1] = b; ph[2] = c;
    }
    private void kick(int n, long start) {
        double[] out = this.out;
        double k = fade(30, 1), click = sr * .002, a = ph[0], e = fade(30, start);
        for (int i = 0; i < n; i++, e *= k) { a = wrap(a + (44 + 80 * e) / sr); out[i] = sine(a); }
        ph[0] = a;
        for (int i = 0; i < n && start + i + 1 < click; i++) out[i] += noise() * .2;
    }
    private void snare(int n, long start) {
        double[] out = this.out;
        double k = fade(4, 1), body = fade(35, 1), e = fade(4, start), g = fade(35, start);
        for (int i = 0; i < n; i++, e *= k, g *= body) out[i] = f1.run(noise()) * 1.4 * e + .4 * g * sine(190 * (start + i) / sr);
    }
    private void rim(int n, long start) {
        double[] out = this.out;
        double k = fade(70, 1), e = fade(70, start);
        for (int i = 0; i < n; i++, e *= k) { f1.run(noise()); out[i] = .6 * sine(820 * (start + i) / sr) * e + f1.band * .8; }
    }
}
