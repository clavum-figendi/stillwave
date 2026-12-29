import {Renderer} from './engine/synth.js';

const RATE = 44100, BLOCK = 8192, STRETCH = BLOCK * 32; // about six seconds

/** Renders 16-bit stereo faster than real time. Finished stretches move into blobs, so memory use stays small. */
export function renderWav(settings, seconds, onProgress) {
  const frames = Math.ceil(seconds * RATE), fade = Math.min(frames, RATE * 2), header = new DataView(new ArrayBuffer(44)), parts = [header];
  const text = (offset, value) => { for (let i = 0; i < value.length; i++) header.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, 'RIFF'); header.setUint32(4, 36 + frames * 4, true); text(8, 'WAVE'); text(12, 'fmt '); header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); header.setUint16(22, 2, true); header.setUint32(24, RATE, true); header.setUint32(28, RATE * 4, true);
  header.setUint16(32, 4, true); header.setUint16(34, 16, true); text(36, 'data'); header.setUint32(40, frames * 4, true);
  const renderer = new Renderer(RATE, settings), left = new Float32Array(BLOCK), right = new Float32Array(BLOCK);
  const pcm = value => Math.max(-32768, Math.min(32767, Math.round(value * 32767)));
  renderer.setPlaying(true);
  for (let start = 0; start < frames; start += STRETCH) {
    const length = Math.min(STRETCH, frames - start), samples = new Int16Array(length * 2);
    for (let at = 0; at < length; at += BLOCK) {
      const count = Math.min(BLOCK, length - at);
      renderer.render(left, right, count);
      for (let i = 0; i < count; i++) {
        const gain = Math.min(1, (frames - start - at - i) / fade);
        samples[(at + i) * 2] = pcm(left[i] * gain); samples[(at + i) * 2 + 1] = pcm(right[i] * gain);
      }
    }
    parts.push(new Blob([samples]));
    onProgress((start + length) / frames);
  }
  return new Blob(parts, {type: 'audio/wav'});
}
