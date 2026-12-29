import {normalizeSettings} from './settings.js';
import {Renderer} from './engine/synth.js';

// Browser host for the shared engine. Modern browsers run it in an AudioWorklet; older ones
// (factory WebViews) fall back to a ScriptProcessor. No samples, streams or network requests.
const FADE_MS = 230;
const RESUME_MS = 3000;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const workletUrl = () => new URL('./worklet.bundle.js', document.baseURI).href;

export class StillwaveEngine {
  constructor() {
    this.context = null; this.node = null; this.renderer = null; this.analyser = null;
    this.playing = false; this.elapsed = 0; this.startedAt = 0; this.timer = null; this.generation = 0;
    this.settings = normalizeSettings(); this.error = null; this.notes = []; this.offset = 0; this.since = 0; this.watched = true;
    this.workletUrl = workletUrl();
  }
  async build(context) {
    this.analyser = context.createAnalyser(); this.analyser.fftSize = 512;
    this.visualization = new Uint8Array(this.analyser.fftSize);
    // A worklet module that cannot load (blocked, or evicted from the offline cache) must not prevent playback.
    const worklet = Boolean(context.audioWorklet) && typeof AudioWorkletNode === 'function' && await context.audioWorklet.addModule(this.workletUrl).then(() => true, () => false);
    if (context !== this.context) return;
    // Controls can change while the module is loading.
    const settings = this.settings;
    if (worklet) {
      this.node = new AudioWorkletNode(context, 'stillwave', {numberOfInputs: 0, outputChannelCount: [2], processorOptions: {settings}});
      this.node.port.onmessage = ({data}) => { this.offset = data.now - data.frames / context.sampleRate; this.collect(data.notes); };
      this.watch(this.watched);
    } else {
      const renderer = this.renderer = new Renderer(context.sampleRate, settings);
      this.node = context.createScriptProcessor(2048, 0, 2);
      this.node.onaudioprocess = event => {
        const out = event.outputBuffer;
        renderer.render(out.getChannelData(0), out.getChannelData(1), out.length);
        this.offset = event.playbackTime - renderer.frames / context.sampleRate + out.length / context.sampleRate;
        const notes = renderer.recentNotes(this.since);
        if (notes.length) { this.since = renderer.logTotal; this.collect(notes); }
      };
    }
    this.node.connect(this.analyser); this.analyser.connect(context.destination);
  }
  collect(flat) {
    for (let i = 0; i < flat.length; i += 5) this.notes.push({time: flat[i] + this.offset, midi: flat[i + 1], layer: flat[i + 2], velocity: flat[i + 3], length: flat[i + 4]});
    if (this.notes.length > 400) this.notes.splice(0, this.notes.length - 400);
  }
  send(type, value) {
    if (this.node && !this.renderer) this.node.port.postMessage({type, value});
    else if (this.renderer && type === 'settings') this.renderer.setSettings(value);
    else if (this.renderer && type === 'playing') this.renderer.setPlaying(value);
  }
  /** A hidden page needs no note messages; the audio thread sends the recent ones once it is watched again. */
  watch(watched) { this.watched = watched; this.send('watched', watched); }
  async start(settings) {
    this.settings = normalizeSettings(settings); this.error = null;
    if (this.playing && this.context && this.context.state === 'running') { this.update(this.settings); return; }
    if (this.playing) { this.elapsed = this.getState().elapsed; this.playing = false; clearInterval(this.timer); this.timer = null; }
    const token = ++this.generation;
    try {
      if (!this.context || this.context.state === 'closed') {
        const Context = window.AudioContext || window.webkitAudioContext;
        if (!Context) throw Error('This browser does not support Web Audio.');
        this.context = new Context({latencyHint: 'playback'});
        this.notes = []; this.since = 0;
        await this.build(this.context);
        if (token !== this.generation) return;
      } else this.send('settings', this.settings);
      // resume() can stay pending forever when autoplay is blocked; never leave the transport waiting on it.
      await Promise.race([this.context.resume(), wait(RESUME_MS)]);
      if (token !== this.generation) return;
      if (this.context.state !== 'running') throw Error('Audio is blocked. Tap play again to allow sound.');
      this.send('playing', true);
      this.startedAt = this.context.currentTime; this.playing = true;
      this.timer = setInterval(() => this.tick(), 250); this.tick();
    } catch (error) {
      if (token === this.generation) { this.stop(); this.error = error.message; }
      throw error;
    }
  }
  tick() {
    if (!this.playing) return;
    const limit = this.settings.duration * 60;
    if (limit && this.getState().elapsed >= limit) this.stop();
  }
  async pause() {
    if (!this.playing) return;
    const token = ++this.generation, context = this.context;
    this.elapsed = this.getState().elapsed; this.playing = false;
    clearInterval(this.timer); this.timer = null;
    this.send('playing', false);
    await wait(FADE_MS);
    if (token === this.generation && context && context.state === 'running') await context.suspend();
  }
  stop() {
    ++this.generation; clearInterval(this.timer); this.timer = null; this.playing = false; this.elapsed = 0;
    const context = this.context, node = this.node;
    this.send('playing', false);
    this.context = null; this.node = null; this.renderer = null;
    const close = () => { try { node && node.disconnect(); } catch (error) { /* already disconnected */ } if (context) context.close().catch(() => {}); };
    if (context && context.state === 'running') setTimeout(close, FADE_MS); else close();
  }
  update(settings) { this.settings = normalizeSettings(Object.assign({}, this.settings, settings)); this.send('settings', this.settings); this.tick(); }
  now() { return this.context ? this.context.currentTime : 0; }
  getNotes() { return this.notes; }
  getLevel() {
    if (!this.analyser || !this.playing) return 0;
    this.analyser.getByteTimeDomainData(this.visualization);
    let sum = 0; for (let i = 0; i < this.visualization.length; i++) { const v = (this.visualization[i] - 128) / 128; sum += v * v; }
    return Math.sqrt(sum / this.visualization.length);
  }
  getState() {
    const elapsed = this.elapsed + (this.playing && this.context ? Math.max(0, this.context.currentTime - this.startedAt) : 0);
    // An OS/browser suspension is not active playback. Resuming needs another user gesture.
    return {playing: this.playing && !!this.context && this.context.state === 'running', elapsed, error: this.error};
  }
}

/** Renders a WAV file in a worker, so that the page stays responsive. The worklet script doubles as the worker's. */
export async function renderWav(settings, seconds, onProgress) {
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 600) throw new RangeError('Export length must be 1 second to 10 minutes.');
  const worker = new Worker(workletUrl());
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({data}) => { if (data.blob) resolve(data.blob); else onProgress(data.progress); };
      worker.onerror = event => reject(Error(event.message || 'the recording could not be rendered.'));
      worker.postMessage({settings: normalizeSettings(Object.assign({}, settings, {duration: 0})), seconds});
    });
  } finally { worker.terminate(); }
}
