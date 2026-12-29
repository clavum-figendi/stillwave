package net.stillwave.audio;

/** Oscillator arithmetic shared by voices and effects, as at the top of web/js/engine/synth.js. */
final class Wave {
    static final double TAU = Math.PI * 2;
    private Wave() { }

    /** sin(2πp): a minimax polynomial over one period, within 1.3e-9 (-177 dB). Several times faster than Math.sin. */
    static double sine(double p) {
        p -= Math.floor(p + .5);
        double z = p * p;
        return p * (.25 - z) * (25.132741080068055 + z * (-64.83582257510453 + z * (67.0767586866952 + z * (-38.49841879826203 + z * (14.065504059922759 - z * 3.1933718430287272)))));
    }
    /** cos(2πp), within 3.2e-10. */
    static double cosine(double p) {
        p -= Math.floor(p + .5);
        double z = p * p;
        return (.0625 - z) * (15.999999994967666 + z * (-59.82733862712544 + z * (81.79271563914715 + z * (-58.620775925289784 + z * (25.91421570098937 + z * (-7.680326859776639 + z * 1.4164130715674423))))));
    }
    /** tanh: a polynomial (within 5e-10) below .75, where the limiter keeps the output; the library function above. */
    static double soft(double x) {
        double z = x * x;
        return z < .5625 ? x * (.9999999901060956 + z * (-.33333265731841794 + z * (.13331992498600148 + z * (-.05385004502673817 + z * (.0213258256395131 + z * (-.007478081260622847 + z * .0016390829723075145)))))) : Math.tanh(x);
    }
    /** Keeps an advancing phase in [0, 1). */
    static double wrap(double p) { return p >= 1 ? p - Math.floor(p) : p; }
    static double blep(double p, double dt) {
        double v = 2 * p - 1;
        if (p < dt) { double t = p / dt; v -= t + t - t * t - 1; } else if (p > 1 - dt) { double t = (p - 1) / dt; v -= t * t + t + t + 1; }
        return v;
    }
}
