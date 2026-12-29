import {Renderer} from './engine/synth.js';
import {renderWav} from './wav.js';

// One script for both threads that render sound: the AudioWorklet that plays it and the Worker that exports it.
if (typeof AudioWorkletProcessor === 'undefined') {
  self.onmessage = ({data}) => self.postMessage({blob: renderWav(data.settings, data.seconds, progress => self.postMessage({progress}))});
} else {
  // Runs the shared engine on the audio thread; posts note-ons for the score display while someone is watching.
  registerProcessor('stillwave', class extends AudioWorkletProcessor {
    constructor(options) {
      super();
      this.renderer = new Renderer(sampleRate, options.processorOptions.settings);
      this.since = 0; this.blocks = 0; this.watched = true;
      this.port.onmessage = ({data}) => {
        if (data.type === 'settings') this.renderer.setSettings(data.value);
        else if (data.type === 'playing') this.renderer.setPlaying(data.value);
        else if (data.type === 'watched') this.watched = data.value;
      };
    }
    process(inputs, outputs) {
      const out = outputs[0];
      this.renderer.render(out[0], out[1], out[0].length);
      if (++this.blocks % 8 === 0 && this.watched && this.renderer.logTotal > this.since) {
        const notes = this.renderer.recentNotes(this.since);
        this.since = this.renderer.logTotal;
        this.port.postMessage({notes, frames: this.renderer.frames, now: currentTime + out[0].length / sampleRate});
      }
      return true;
    }
  });
}
