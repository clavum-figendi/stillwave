package net.stillwave.audio;

import java.util.Arrays;
import static net.stillwave.audio.Composer.*;
import static net.stillwave.audio.Wave.*;

/** Composer + voice pool + mixer + effects, owned by the audio worker only.
 * A port of Renderer in web/js/engine/synth.js; keep both in step. Every stage runs over at most BLOCK frames
 * at a time and notes still start on their exact frame. Allocation-free while rendering (a new Composer is
 * created only when the seed changes). Amplitude modulation targets 200–1000 Hz on the music bus; bass, drums
 * and ambience bypass it.
 */
public final class SignalGenerator implements Composer.Sink {
    private static final String[] TEXTURE_NAMES = {"rain", "stream", "ocean", "wind", "fire", "night", "brown", "pink"};
    private static final int BLOCK = 128, CAP = 512;
    // Smoothed controls, as indices into now/goal/slope. The first eight move at a constant rate, the rest settle
    // exponentially; the eight atmosphere levels come last.
    private static final int INTENSITY = 0, MUSIC = 1, BASS_LEVEL = 2, MELODY_LEVEL = 3, BEAT = 4, SPACE = 5, STEREO = 6, AIR = 7,
            RATE = 8, TONE = 9, TAPE = 10, VINYL = 11, DELAY = 12, SIZE = 13, TIME = 14, TEXTURES = 15;
    private static final int LINEAR = 8, CONTROLS = TEXTURES + TEXTURE_NAMES.length;
    private static final double FLOOR = 1e-18; // -360 dB: keeps idle filters and delay lines out of slow denormal arithmetic
    private final int sampleRate;
    private final double ramp, smooth;
    // Stage buffers: one bus per layer (chords and arpeggios share one), then the stereo mix and its modulators.
    private final double[] padL = new double[BLOCK], padR = new double[BLOCK], melL = new double[BLOCK], melR = new double[BLOCK];
    private final double[] bassM = new double[BLOCK], drumL = new double[BLOCK], drumR = new double[BLOCK];
    private final double[][] lefts = {padL, padL, melL, bassM, drumL}, rights = {padR, padR, melR, null, drumR};
    private final double[] pitch = new double[BLOCK], dip = new double[BLOCK], send = new double[BLOCK], wetL = new double[BLOCK], wetR = new double[BLOCK], gain = new double[BLOCK];
    private final double[] noise = new double[BLOCK], pops = new double[BLOCK], crackles = new double[BLOCK], drips = new double[BLOCK];
    private final Voice[] voices = new Voice[40];
    private final double[] evTime = new double[CAP], evDur = new double[CAP], evVel = new double[CAP], evPan = new double[CAP];
    private final int[] evMidi = new int[CAP], evInst = new int[CAP], evLayer = new int[CAP];
    private final double[] now = new double[CONTROLS], goal = new double[CONTROLS], slope = new double[CONTROLS];
    private final double[] fdnLp = new double[4], fdnGain = new double[4];
    private final float[] dL, dR, pre;
    private final float[][] fdn = new float[4][], ap = new float[4][];
    private final int[] fdnIdx = new int[4], apIdx = new int[4];
    private final Svf windF = new Svf(), streamF = new Svf();
    private final Svf pulseL = new Svf(), pulseR = new Svf(), pulseEcho = new Svf();
    private final Rng noiseRng, voiceSeed;
    private Composer composer;
    private Settings settings, pending;
    private int head, count, dWrite, preIdx;
    private final int dSize;
    private long frames, barStart, played;
    private double sinkBar, sinkSpb;
    private boolean playing, warped;
    private double envelope, volume, amPhase, wow, flutter, lp1L, lp1R, lp2L, lp2R, brown, slow, mid, fast, crackle, drip, ambL, ambR, pop, gurgle = 900, limit = 1, session = 1;

    public SignalGenerator(int sampleRate, Settings settings) {
        if (sampleRate != 44100 && sampleRate != 48000) throw new IllegalArgumentException("Unsupported sample rate");
        this.sampleRate = sampleRate; this.settings = settings;
        double sr = sampleRate;
        // Prewarp the -3 dB edges as in PulseBand in synth.js.
        double lo = Math.tan(Math.PI * 200 / sr), hi = Math.tan(Math.PI * 1000 / sr);
        double center = Math.sqrt(lo * hi);
        for (Svf band : new Svf[] {pulseL, pulseR, pulseEcho}) band.set(sr, sr * Math.atan(center) / Math.PI, center / (hi - lo));
        composer = new Composer(settings);
        double[] shape = new double[BLOCK], out = new double[BLOCK], aux = new double[BLOCK];
        for (int i = 0; i < voices.length; i++) voices[i] = new Voice(sr, shape, out, aux);
        Arrays.fill(pitch, 1);
        barStart = Math.round(sr * .05);
        noiseRng = new Rng((int) settings.seed ^ 0x51f15e);
        voiceSeed = new Rng((int) settings.seed ^ 0x2545f491);
        volume = loudness();
        ramp = 1 / (sr * .3); smooth = 1 - Math.exp(-1 / (sr * .2));
        dSize = (int) Math.ceil(sr * 1.25); dL = new float[dSize]; dR = new float[dSize];
        aim(); System.arraycopy(goal, 0, now, 0, CONTROLS);
        windF.set(sr, 600, 2); streamF.set(sr, 900, 6);
        double[] lengths = {.0371, .0437, .0497, .0563}, diffusers = {.0047, .0036, .0127, .0093};
        for (int i = 0; i < 4; i++) { fdn[i] = new float[(int) Math.round(lengths[i] * sr * 1.9)]; ap[i] = new float[(int) Math.round(sr * diffusers[i])]; }
        pre = new float[(int) Math.round(sr * .018)];
        updateReverb();
    }

    /** The master volume asked for: exactly zero once every layer is muted. */
    private double loudness() {
        Settings s = settings;
        return s.musicVolume > 0 || s.bassVolume > 0 || s.melodyVolume > 0 || s.beatVolume > 0 || (!s.ambience.equals("none") && s.ambienceVolume > 0) ? s.volume : 0;
    }
    /** Points every control at the value the settings and the style ask for. */
    private void aim() {
        Settings s = settings;
        Style st = composer.style;
        goal[INTENSITY] = s.intensity; goal[MUSIC] = s.musicVolume; goal[BASS_LEVEL] = s.bassVolume; goal[MELODY_LEVEL] = s.melodyVolume; goal[BEAT] = s.beatVolume;
        goal[SPACE] = s.space; goal[STEREO] = s.stereo; goal[AIR] = s.ambienceVolume; goal[RATE] = s.rate;
        goal[TONE] = 1 - Math.exp(-TAU * 650 * Math.pow(2, s.brightness * 5) / sampleRate);
        goal[TAPE] = st.tape; goal[VINYL] = st.vinyl; goal[DELAY] = st.delay; goal[SIZE] = st.reverb;
        goal[TIME] = Math.min(dSize - 4, sampleRate * 60 / composer.bpm * .75);
        for (int i = 0; i < TEXTURE_NAMES.length; i++) goal[TEXTURES + i] = TEXTURE_NAMES[i].equals(s.ambience) ? 1 : 0;
    }
    /** Plans each control over the next n frames as a straight line; slope is exactly zero once it has settled. */
    private void glide(int n) {
        double reach = ramp * n, eased = 1 - Math.pow(1 - smooth, n), slowly = 1 - Math.pow(1 - smooth * .2, n);
        for (int c = 0; c < CONTROLS; c++) {
            double d = goal[c] - now[c];
            slope[c] = (c < LINEAR ? Math.max(-reach, Math.min(reach, d)) : Math.abs(d) < 1e-7 ? d : d * (c == TIME ? slowly : eased)) / n;
        }
    }
    /** Moves the controls to the end of the planned block. */
    private void settle(int n) {
        for (int c = 0; c < CONTROLS; c++) if (slope[c] != 0) { now[c] += slope[c] * n; if (Math.abs(goal[c] - now[c]) < 1e-9) now[c] = goal[c]; }
    }
    private void updateReverb() {
        double rt60 = 1.1 + 4.6 * now[SIZE] * (.35 + .65 * now[SPACE]);
        for (int i = 0; i < 4; i++) fdnGain[i] = Math.pow(10, -3 * fdn[i].length / (rt60 * sampleRate));
    }
    public void setSettings(Settings next) { pending = next; settings = next; }
    public void setPlaying(boolean playing) { this.playing = playing; }
    public long framesGenerated() { return frames; }
    public boolean isSilent() { return envelope == 0; }

    @Override public void note(double beatOffset, double beats, int midi, double velocity, int instrument, int layer, double pan) {
        if (count >= CAP) return;
        double time = sinkBar + beatOffset * sinkSpb;
        int slot = (head + count) % CAP, moved = 0;
        while (moved < count) {
            int prev = (slot - 1 + CAP) % CAP;
            if (evTime[prev] <= time || evTime[prev] < sinkBar) break;
            evTime[slot] = evTime[prev]; evDur[slot] = evDur[prev]; evMidi[slot] = evMidi[prev]; evVel[slot] = evVel[prev];
            evInst[slot] = evInst[prev]; evLayer[slot] = evLayer[prev]; evPan[slot] = evPan[prev];
            slot = prev; moved++;
        }
        evTime[slot] = time; evDur[slot] = beats * sinkSpb; evMidi[slot] = midi; evVel[slot] = velocity;
        evInst[slot] = instrument; evLayer[slot] = layer; evPan[slot] = pan; count++;
    }

    private void composeUntil(long frame) {
        while (barStart < frame) {
            if (pending != null) {
                if (pending.seed != composer.settings.seed) { composer = new Composer(pending); voiceSeed.reseed((int) pending.seed ^ 0x2545f491); }
                else composer.configure(pending, false);
                pending = null;
            }
            double spb = sampleRate * 60 / composer.bpm;
            sinkBar = barStart; sinkSpb = spb;
            composer.bar(this);
            barStart += Math.round(spb * 4);
        }
    }

    private void trigger(int slot) {
        Voice voice = null;
        double quietest = 2;
        for (Voice v : voices) {
            if (!v.active) { voice = v; break; }
            double level = v.env * (v.stage == 2 ? .5 : 1) * (v.layer == BASS_LAYER ? 3 : 1);
            if (level < quietest) { quietest = level; voice = v; }
        }
        voice.start(evInst[slot], evLayer[slot], evMidi[slot], evVel[slot], Math.max(1, Math.round(evDur[slot])), evPan[slot], (long) Math.floor(voiceSeed.next() * 4294967295.0), settings.brightness);
    }

    public void render(float[] output, int frameCount) {
        if (frameCount < 0 || frameCount > output.length / 2) throw new IllegalArgumentException("Insufficient stereo buffer");
        composeUntil(frames + frameCount + Math.round(sampleRate * .1));
        aim();
        for (int at = 0; at < frameCount;) {
            while (count > 0 && evTime[head] <= frames) { trigger(head); head = (head + 1) % CAP; count--; }
            // Up to the next note, and on a fixed grid so that the host's buffer size does not matter.
            int n = Math.min(frameCount - at, BLOCK - (int) (frames % BLOCK));
            if (count > 0) n = (int) Math.min(n, (long) Math.ceil(evTime[head]) - frames);
            glide(n);
            if (frames % 1024 == 0) updateReverb();
            boolean worn = now[TAPE] > .001 || now[VINYL] > .001, airy = now[AIR] + slope[AIR] > 0 && textured();
            if (worn || airy) drawNoise(n, worn, airy);
            mixVoices(n); mixMusic(n, worn); mixSpace(n);
            if (airy) mixAir(n);
            level(n); master(n, output, at);
            settle(n);
            at += n; frames += n;
        }
    }
    private boolean textured() { for (int c = TEXTURES; c < CONTROLS; c++) if (now[c] > 1e-5 || goal[c] > 0) return true; return false; }
    /** The shared noise source and its random events, drawn in a fixed order for the stages that use them. */
    private void drawNoise(int n, boolean worn, boolean airy) {
        Rng rng = noiseRng;
        double odds = .00012 * now[VINYL], pop = this.pop, crackle = this.crackle, drip = this.drip;
        for (int i = 0; i < n; i++) {
            noise[i] = rng.next() * 2 - 1;
            if (worn) { pop = pop > 1e-9 ? pop * .9 : 0; if (rng.next() < odds) pop = rng.next() * .5; pops[i] = pop; }
            if (airy) {
                crackle *= .985; if (rng.next() < .0007) crackle = .3 + rng.next() * .7; crackles[i] = crackle;
                drip *= .993; if (rng.next() < .0009) drip = rng.next(); drips[i] = drip;
                if ((frames + i) % 256 == 0) gurgle = 600 + rng.next() * 1400;
            }
        }
        this.pop = pop; this.crackle = crackle; this.drip = drip;
    }
    /** Tape wow and flutter, then every sounding voice into the bus of its layer. */
    private void mixVoices(int n) {
        double step = 1.0 / sampleRate, bend = slope[TAPE], tape = now[TAPE];
        if (tape != 0 || bend != 0) {
            for (int i = 0; i < n; i++) {
                tape += bend; wow = wrap(wow + .45 * step); flutter = wrap(flutter + 6.1 * step);
                pitch[i] = 1 + tape * (.0028 * sine(wow) + .0007 * sine(flutter));
            }
            warped = true;
        } else {
            wow = wrap(wow + n * .45 * step); flutter = wrap(flutter + n * 6.1 * step);
            if (warped) { Arrays.fill(pitch, 1); warped = false; }
        }
        Arrays.fill(padL, 0); Arrays.fill(padR, 0); Arrays.fill(melL, 0); Arrays.fill(melR, 0); Arrays.fill(bassM, 0); Arrays.fill(drumL, 0); Arrays.fill(drumR, 0);
        for (Voice v : voices) if (v.active) v.render(n, pitch, lefts[v.layer], rights[v.layer]);
    }
    /** Chords, arpeggios and melody: levels, rhythmic pulse, tape wear and tone. The mix stays in padL/padR, the echo's share in send. */
    private void mixMusic(int n, boolean worn) {
        double[] padL = this.padL, padR = this.padR;
        double step = 1.0 / sampleRate, dMusic = slope[MUSIC], dMelody = slope[MELODY_LEVEL], dDepth = slope[INTENSITY], dRate = slope[RATE], dTone = slope[TONE];
        double music = now[MUSIC], melody = now[MELODY_LEVEL], depth = now[INTENSITY], rate = now[RATE], phase = amPhase;
        for (int i = 0; i < n; i++) {
            music += dMusic; melody += dMelody; depth += dDepth; rate += dRate;
            double chords = padL[i] * music, tune = melL[i] * melody;
            send[i] = tune + chords * .3 + FLOOR; padL[i] = chords + tune + FLOOR; padR[i] = padR[i] * music + melR[i] * melody + FLOOR;
            phase = wrap(phase + rate * step); dip[i] = depth * .5 * (1 - sine(phase));
        }
        amPhase = phase;
        // Pulse the low mids of chords, arpeggios and melody; bass, drums and atmosphere bypass it.
        pulseL.pulse(padL, dip, n); pulseR.pulse(padR, dip, n); pulseEcho.pulse(send, dip, n);
        if (worn) {
            double dTape = slope[TAPE], dVinyl = slope[VINYL], tape = now[TAPE], vinyl = now[VINYL];
            music = now[MUSIC];
            for (int i = 0; i < n; i++) {
                tape += dTape; vinyl += dVinyl; music += dMusic;
                double grain = (noise[i] * .006 * tape + pops[i] * .08 * vinyl) * music, drive = 1 + tape * .8, undo = 1 / drive;
                padL[i] = soft((padL[i] + grain) * drive) * undo; padR[i] = soft((padR[i] + grain) * drive) * undo;
            }
        }
        double tone = now[TONE], lp1L = this.lp1L, lp2L = this.lp2L, lp1R = this.lp1R, lp2R = this.lp2R;
        for (int i = 0; i < n; i++) {
            tone += dTone;
            lp1L += tone * (padL[i] - lp1L); lp2L += tone * (lp1L - lp2L); padL[i] = lp2L;
            lp1R += tone * (padR[i] - lp1R); lp2R += tone * (lp1R - lp2R); padR[i] = lp2R;
        }
        this.lp1L = lp1L; this.lp2L = lp2L; this.lp1R = lp1R; this.lp2R = lp2R;
    }
    /** Bass and drum levels, the tempo-synced ping-pong delay and the reverb. */
    private void mixSpace(int n) {
        double[] padL = this.padL, padR = this.padR, bassM = this.bassM, drumL = this.drumL, drumR = this.drumR, wetL = this.wetL, wetR = this.wetR;
        float[] dL = this.dL, dR = this.dR;
        double dBass = slope[BASS_LEVEL], dBeat = slope[BEAT], dSpace = slope[SPACE], dMix = slope[DELAY], dTime = slope[TIME];
        double bass = now[BASS_LEVEL], beat = now[BEAT], space = now[SPACE], mix = now[DELAY], time = now[TIME];
        int write = dWrite;
        for (int i = 0; i < n; i++) {
            bass += dBass; beat += dBeat; space += dSpace; mix += dMix; time += dTime;
            bassM[i] *= bass; drumL[i] *= beat; drumR[i] *= beat;
            double read = write - time; if (read < 0) read += dSize;
            int at = (int) Math.floor(read), next = at + 1 == dSize ? 0 : at + 1;
            double frac = read - at, feedback = .28 + .32 * space;
            double echoL = dL[at] + (dL[next] - dL[at]) * frac, echoR = dR[at] + (dR[next] - dR[at]) * frac;
            dL[write] = (float) (send[i] * mix * (.35 + .65 * space) + echoR * feedback); dR[write] = (float) (echoL * feedback);
            if (++write == dSize) write = 0;
            wetL[i] = (padL[i] + padR[i]) * .5 + bassM[i] * .2 + (drumL[i] + drumR[i]) * .1 + (echoL + echoR) * .3;
        }
        dWrite = write;
        // Reverb: pre-delay → 2 diffusers → 4-line Householder FDN with damping → a decorrelating diffuser per side.
        float[] pre = this.pre;
        int p = preIdx;
        for (int i = 0; i < n; i++) { double held = pre[p]; pre[p] = (float) wetL[i]; wetL[i] = held; if (++p == pre.length) p = 0; }
        preIdx = p;
        diffuse(0, wetL, .6, n); diffuse(1, wetL, .6, n);
        float[] f0 = fdn[0], f1 = fdn[1], f2 = fdn[2], f3 = fdn[3];
        int i0 = fdnIdx[0], i1 = fdnIdx[1], i2 = fdnIdx[2], i3 = fdnIdx[3];
        double g0 = fdnGain[0], g1 = fdnGain[1], g2 = fdnGain[2], g3 = fdnGain[3], l0 = fdnLp[0], l1 = fdnLp[1], l2 = fdnLp[2], l3 = fdnLp[3], keep = .65 + .25 * settings.brightness;
        for (int i = 0; i < n; i++) {
            double x = wetL[i], o0 = f0[i0], o1 = f1[i1], o2 = f2[i2], o3 = f3[i3], sum = (o0 + o1 + o2 + o3) * .5;
            l0 += keep * ((o0 - sum) * g0 - l0); f0[i0] = (float) (x + l0); if (++i0 == f0.length) i0 = 0;
            l1 += keep * ((o1 - sum) * g1 - l1); f1[i1] = (float) (x + l1); if (++i1 == f1.length) i1 = 0;
            l2 += keep * ((o2 - sum) * g2 - l2); f2[i2] = (float) (x + l2); if (++i2 == f2.length) i2 = 0;
            l3 += keep * ((o3 - sum) * g3 - l3); f3[i3] = (float) (x + l3); if (++i3 == f3.length) i3 = 0;
            wetL[i] = o0 + o2 * .6; wetR[i] = o1 + o3 * .6;
        }
        fdnIdx[0] = i0; fdnIdx[1] = i1; fdnIdx[2] = i2; fdnIdx[3] = i3; fdnLp[0] = l0; fdnLp[1] = l1; fdnLp[2] = l2; fdnLp[3] = l3;
        diffuse(2, wetL, .5, n); diffuse(3, wetR, .5, n);
    }
    /** Runs x through all-pass number k in place. */
    private void diffuse(int k, double[] x, double gain, int n) {
        float[] ring = ap[k];
        int at = apIdx[k];
        for (int i = 0; i < n; i++) { double held = ring[at], v = x[i] + held * gain; ring[at] = (float) v; x[i] = held - v * gain; if (++at == ring.length) at = 0; }
        apIdx[k] = at;
    }
    private boolean heard(int k) { return now[TEXTURES + k] > 0 || goal[TEXTURES + k] > 0; }
    private double share(int k, int i) { return now[TEXTURES + k] + slope[TEXTURES + k] * (i + 1); }
    /** Generated atmosphere. It joins the drum bus after the reverb has taken its share, so it stays dry. */
    private void mixAir(int n) {
        double sr = sampleRate, dAir = slope[AIR], volume = now[AIR];
        boolean rain = heard(0), stream = heard(1), ocean = heard(2), wind = heard(3), fire = heard(4), night = heard(5), browns = heard(6), pinks = heard(7);
        if (frames % 256 == 0) { double t = frames / sr / TAU; windF.set(sr, 400 + 500 * (.5 + .5 * sine(t * .37) * sine(t * .11)), 1.6); streamF.set(sr, gurgle, 7); }
        double brown = this.brown, slow = this.slow, mid = this.mid, fast = this.fast, ambL = this.ambL, ambR = this.ambR;
        for (int i = 0; i < n; i++) {
            double x = noise[i], t = (frames + i) / sr;
            volume += dAir;
            brown = .997 * brown + .035 * x; slow = .98 * slow + .02 * x; mid = .85 * mid + .15 * x; fast = .5 * fast + .5 * x;
            double pink = slow * 2.5 + mid * .8 + fast * .3 + x * .08, value = 0;
            if (rain) value += share(0, i) * (x * .35 + fast * .2 + drips[i] * x * .55);
            if (stream) value += share(1, i) * (streamF.run(x) * 1.8 + mid * .3);
            if (ocean) { double swell = sine(t / 18); value += share(2, i) * pink * (.2 + .8 * swell * swell); }
            if (wind) { double gust = sine(t / 10); value += share(3, i) * windF.run(x) * (1 + gust * gust); }
            if (fire) value += share(4, i) * (brown * .5 + x * crackles[i]);
            if (night) {
                double cycle = t * 1.1 - Math.floor(t * 1.1), chirp = cycle < .3 ? sine(4300 * t) * Math.max(0, sine(cycle * 23)) * (.5 + .5 * sine(t * .23 / TAU)) : 0;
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
    private double toward(double from, double to) { return Math.abs(to - from) <= ramp ? to : from + (to > from ? ramp : -ramp); }
    /** Master volume, the play/pause envelope and the end of a timed session, exact for every frame. */
    private void level(int n) {
        Settings s = settings;
        double sr = sampleRate, rise = 1 / (sr * .4), fall = 1 / (sr * .18);
        // A timed session fades out over its last fadeOut seconds, counted in frames actually played (pauses excluded).
        // The last 20 ms are always ramped: the session ends on the audio clock even if the host timer is throttled and Fade is off.
        double target = loudness(), end = s.duration * 60 * sr, fade = Math.min(end, s.fadeOut * sr), click = sr * .02;
        if (volume == target && envelope == (playing ? 1 : 0) && session == 1 && (end == 0 || end - played - n > Math.max(fade, click))) {
            Arrays.fill(gain, 0, n, volume * envelope * .9);
            if (playing) played += n;
            return;
        }
        for (int i = 0; i < n; i++) {
            volume = toward(volume, target);
            envelope = playing ? Math.min(1, envelope + rise) : Math.max(0, envelope - fall);
            if (playing) played++;
            double remaining = end - played, ending = fade > 0 && remaining > 0 ? remaining / fade : 0;
            session = toward(session, fade > 0 && remaining < fade ? ending * ending : 1);
            if (end > 0 && remaining < click) session = Math.min(session, Math.max(0, remaining / click));
            gain[i] = volume * envelope * session * .9;
        }
    }
    /** Sums the buses, sets the stereo width and limits into the interleaved output from frame at. */
    private void master(int n, float[] output, int at) {
        double dSpace = slope[SPACE], dWidth = slope[SIZE], dStereo = slope[STEREO], space = now[SPACE], size = now[SIZE], stereo = now[STEREO], limit = this.limit;
        for (int i = 0; i < n; i++) {
            space += dSpace; size += dWidth; stereo += dStereo;
            double wet = space * (.35 + .45 * size), l = padL[i] + bassM[i] + drumL[i] + wetL[i] * wet, r = padR[i] + bassM[i] + drumR[i] + wetR[i] * wet;
            double middle = (l + r) * .5, side = (l - r) * .5 * stereo, left = middle + side, right = middle - side, peak = Math.max(Math.abs(left), Math.abs(right));
            limit = peak * limit > .7 ? .7 / peak : Math.min(1, limit + .00002);
            double g = gain[i];
            output[(at + i) * 2] = g == 0 ? 0 : (float) (soft(left * limit) * g);
            output[(at + i) * 2 + 1] = g == 0 ? 0 : (float) (soft(right * limit) * g);
        }
        this.limit = limit;
    }
}
