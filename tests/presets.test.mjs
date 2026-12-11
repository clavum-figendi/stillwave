import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeSettings, pickSound, SOUND_KEYS} from '../web/js/settings.js';
import {PRESETS_KEY, MAX_PRESETS, MAX_NAME, normalizePresets, loadPresets, savePresets, upsertPreset, uniqueName, encodeSound, decodeSound} from '../web/js/presets.js';

const settings = normalizeSettings({seed: 77, mode: 'relax', style: 'tape', ambience: 'fire', bassVolume: .2, key: 3, scale: 'dorian', rateHz: 7.25, volume: .9, theme: 'dusk', duration: 60});

test('saved sounds are validated, uniquely named, bounded and survive unavailable storage', () => {
  const dirty = [{name: '  Evening \n read  ', sound: {style: 'tape', seed: 5, musicVolume: 9, theme: 'dusk'}}, {name: 'Evening read', sound: settings}, {name: '', sound: settings},
    {name: 'No sound'}, null, 'text', {name: 'x'.repeat(90), sound: {mode: 'bogus', seed: 6}}];
  const clean = normalizePresets(dirty);
  assert.deepEqual(clean.map(p => p.name), ['Evening read', 'x'.repeat(MAX_NAME)]);
  assert.deepEqual(Object.keys(clean[0].sound), [...SOUND_KEYS]);
  assert.deepEqual([clean[0].sound.style, clean[0].sound.seed, clean[0].sound.musicVolume, clean[1].sound.mode], ['tape', 5, 1, 'focus']);
  assert.deepEqual(normalizePresets({length: 3}), []);
  assert.equal(normalizePresets(Array.from({length: 40}, (_, i) => ({name: `n${i}`, sound: settings}))).length, MAX_PRESETS);
  const data = new Map(), storage = {getItem: key => data.get(key), setItem: (key, value) => data.set(key, value)};
  assert.deepEqual(loadPresets(storage), []);
  assert.ok(savePresets(dirty, storage));
  assert.deepEqual(loadPresets(storage), clean);
  data.set(PRESETS_KEY, '{broken');
  assert.deepEqual(loadPresets(storage), []);
  const blocked = {getItem() { throw Error('denied'); }, setItem() { throw Error('full'); }};
  assert.deepEqual(loadPresets(blocked), []);
  assert.equal(savePresets(clean, blocked), false);
});

test('saving replaces by name, puts the newest first, refuses a full list and proposes free names', () => {
  let list = upsertPreset([], ' Rainy desk ', settings);
  assert.deepEqual(list, [{name: 'Rainy desk', sound: pickSound(settings)}]);
  list = upsertPreset(list, 'Late', {...settings, style: 'deep'});
  list = upsertPreset(list, 'Rainy desk', {...settings, style: 'glass'});
  assert.deepEqual(list.map(p => [p.name, p.sound.style]), [['Rainy desk', 'glass'], ['Late', 'deep']]);
  assert.equal(upsertPreset(list, '   ', settings), null);
  const full = Array.from({length: MAX_PRESETS}, (_, i) => ({name: `n${i}`, sound: pickSound(settings)}));
  assert.equal(upsertPreset(full, 'one more', settings), null);
  assert.equal(upsertPreset(full, 'n3', settings).length, MAX_PRESETS, 'replacing is allowed when full');
  assert.equal(uniqueName(list, 'Fresh'), 'Fresh');
  assert.equal(uniqueName(list, 'Late'), 'Late 2');
  assert.equal(uniqueName(list.concat({name: 'Late 2'}), 'Late'), 'Late 3');
  const long = 'y'.repeat(MAX_NAME);
  assert.equal(uniqueName([{name: long}], long), `${'y'.repeat(MAX_NAME - 2)} 2`);
});

test('share links round-trip every sound field and ignore everything else', () => {
  const fragment = encodeSound(settings);
  assert.doesNotMatch(fragment, /volume=0\.9|theme|duration|[#?\s]/);
  assert.deepEqual(decodeSound(fragment), pickSound(settings));
  assert.deepEqual(decodeSound('#' + fragment), pickSound(settings));
  for (const style of ['lofi', 'choir']) for (const ambience of ['none', 'night']) {
    const sound = pickSound(normalizeSettings({seed: 9007199254740991, style, ambience, intensity: 0, key: 11}));
    assert.deepEqual(decodeSound(encodeSound(sound)), sound);
  }
  for (const empty of ['', '#', '#about', 'theme=dusk&volume=1', 'style', '=lofi', null, undefined]) assert.equal(decodeSound(empty), null);
  const hostile = decodeSound('style=%3Cscript%3E&mode=sleep&seed=-4&bassVolume=1e9&key=&rateHz=abc&ambience=%E0%A4%A&__proto__=x&constructor=y&volume=1');
  assert.deepEqual([hostile.mode, hostile.style, hostile.bassVolume, hostile.key, hostile.rateHz, hostile.ambience], ['sleep', 'deep', 1, -1, 1, 'none']);
  assert.ok(hostile.seed > 0);
  assert.deepEqual(Object.keys(hostile), [...SOUND_KEYS]);
  assert.equal({}.x, undefined);
});
