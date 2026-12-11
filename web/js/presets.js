import {normalizeSettings, pickSound, SOUND_KEYS} from './settings.js';

// Saved sounds live beside the settings in local storage; share links carry the same fields in the URL fragment.
export const PRESETS_KEY = 'stillwave.presets.v1';
export const MAX_PRESETS = 24;
export const MAX_NAME = 40;
const TEXT_KEYS = ['mode', 'style', 'synth', 'scale', 'ambience'];

const cleanName = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '';

/** Untrusted input → at most MAX_PRESETS uniquely named {name, sound} entries. */
export function normalizePresets(input) {
  const presets = [], names = Object.create(null);
  for (const entry of Array.isArray(input) ? input : []) {
    const name = cleanName(entry && entry.name);
    if (!name || names[name] || !entry.sound || typeof entry.sound !== 'object') continue;
    names[name] = true;
    presets.push({name, sound: pickSound(normalizeSettings(entry.sound))});
    if (presets.length === MAX_PRESETS) break;
  }
  return presets;
}
export function loadPresets(storage) {
  try { return normalizePresets(JSON.parse((storage || window.localStorage).getItem(PRESETS_KEY))); }
  catch (error) { return []; }
}
export function savePresets(presets, storage) {
  try { (storage || window.localStorage).setItem(PRESETS_KEY, JSON.stringify(normalizePresets(presets))); return true; }
  catch (error) { return false; }
}
/** Adds or replaces by name (newest first). Returns the new list, or null when the name is empty or the list is full. */
export function upsertPreset(presets, name, settings) {
  const clean = cleanName(name), rest = presets.filter(preset => preset.name !== clean);
  return clean && rest.length < MAX_PRESETS ? [{name: clean, sound: pickSound(normalizeSettings(settings))}].concat(rest) : null;
}
/** `base`, or `base 2`, `base 3`… when taken; always fits MAX_NAME. */
export function uniqueName(presets, base) {
  const taken = Object.create(null);
  for (const preset of presets) taken[preset.name] = true;
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : ` ${n}`, name = cleanName(base).slice(0, MAX_NAME - suffix.length).trim() + suffix;
    if (!taken[name]) return name;
  }
}

/** The sound as a URL fragment body: key=value pairs joined by &. */
export function encodeSound(settings) {
  const sound = pickSound(normalizeSettings(settings));
  return SOUND_KEYS.map(key => `${key}=${encodeURIComponent(sound[key])}`).join('&');
}
/** Parses a fragment made by encodeSound. Unknown keys are ignored; returns null when none are recognised. */
export function decodeSound(fragment) {
  const raw = {};
  let found = false;
  for (const pair of String(fragment).replace(/^#/, '').split('&')) {
    const at = pair.indexOf('='), key = pair.slice(0, at);
    if (at < 1 || SOUND_KEYS.indexOf(key) === -1) continue;
    try { const value = decodeURIComponent(pair.slice(at + 1)); raw[key] = TEXT_KEYS.indexOf(key) !== -1 ? value : value === '' ? NaN : Number(value); found = true; }
    catch (error) { /* malformed escape: skip this pair */ }
  }
  return found ? pickSound(normalizeSettings(raw)) : null;
}
