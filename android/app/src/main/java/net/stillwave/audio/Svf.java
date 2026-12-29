package net.stillwave.audio;

/** Topology-preserving state-variable filter (Simper), as in web/js/engine/synth.js. */
final class Svf {
    double ic1, ic2, a1, a2, a3, k = 1, low, band, high;
    void set(double sampleRate, double cutoff, double q) {
        double g = Math.tan(Math.PI * Math.min(cutoff, sampleRate * .45) / sampleRate);
        k = 1 / q; a1 = 1 / (1 + g * (g + k)); a2 = g * a1; a3 = g * a2;
    }
    void reset() { ic1 = 0; ic2 = 0; }
    double run(double v0) {
        double v3 = v0 - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
        ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
        low = v2; band = v1; high = v0 - k * v1 - v2;
        return v2;
    }
    /** Low-passes x[from, to) in place. */
    void lowpass(double[] x, int from, int to) {
        double a1 = this.a1, a2 = this.a2, a3 = this.a3, ic1 = this.ic1, ic2 = this.ic2;
        for (int i = from; i < to; i++) {
            double v3 = x[i] - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
            ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2; x[i] = v2;
        }
        this.ic1 = ic1; this.ic2 = ic2;
    }
    /** Adds gain × the band-passed x[from, to) to out. */
    void formant(double[] x, double[] out, int from, int to, double gain) {
        double a1 = this.a1, a2 = this.a2, a3 = this.a3, ic1 = this.ic1, ic2 = this.ic2;
        for (int i = from; i < to; i++) {
            double v3 = x[i] - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
            ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2; out[i] += gain * v1;
        }
        this.ic1 = ic1; this.ic2 = ic2;
    }
    /** The rhythmic pulse: dips the band out of the first n samples of x by the depth given for each (PulseBand.process). */
    void pulse(double[] x, double[] dip, int n) {
        double a1 = this.a1, a2 = this.a2, a3 = this.a3, k = this.k, ic1 = this.ic1, ic2 = this.ic2;
        for (int i = 0; i < n; i++) {
            double v0 = x[i], v3 = v0 - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
            ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2; x[i] = v0 - dip[i] * k * v1;
        }
        this.ic1 = ic1; this.ic2 = ic2;
    }
}
