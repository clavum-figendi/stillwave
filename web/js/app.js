import {MODE_DEFAULTS, STYLES, SYNTHS, AMBIENCES, SCALES, THEMES, DURATIONS, MAX_DURATION, FADES, BREATHS, normalizeSettings, loadSettings, saveSettings, formatTime, randomSeed} from './settings.js';
import {MAX_PRESETS, loadPresets, savePresets, upsertPreset, uniqueName, encodeSound, decodeSound} from './presets.js';
import {NativeEngine} from './native.js';
import {StillwaveEngine, renderWav} from './audio.js';
import {setupOffline} from './offline.js';
import {Score, ComposerClock, WINDOW} from './score.js';

// Factory Android WebViews cannot parse top-level await; everything runs inside bootstrap().
function bootstrap() {
  const $ = id => document.getElementById(id);
  const native = Boolean(window.NativeAudio);
  const engine = native ? new NativeEngine(window.NativeAudio) : new StillwaveEngine();
  let settings = loadSettings(), presets = loadPresets(), state = {playing: false, elapsed: 0}, busy = false, hasSession = false;

  const STYLE_INFO = {
    ambient: ['Ambient', 'Slow pads and distant bells'], lofi: ['Lo-fi', 'Warm keys, soft beat'], piano: ['Piano', 'Felt piano, open harmony'],
    kalimba: ['Kalimba', 'Bright plucked tines'], pulse: ['Pulse', 'Steady patterns for deep work'], glass: ['Glass', 'Shimmering arpeggios'],
    drift: ['Drift', 'Wide, unhurried swells'], choir: ['Choir', 'Airy voices'], tape: ['Tape', 'Worn organ, nostalgic'], deep: ['Deep', 'Low, dark and still'],
  };
  const MODE_NAMES = {focus: 'Focus', relax: 'Relax', sleep: 'Sleep', meditate: 'Meditate'};
  const AIR_NAMES = {none: 'None', rain: 'Rain', stream: 'Stream', ocean: 'Ocean', wind: 'Wind', fire: 'Fire', night: 'Night', brown: 'Brown', pink: 'Pink'};
  const SYNTH_NAMES = {auto: 'Style’s own', sine: 'Sine', triangle: 'Triangle', warm: 'Warm pad', fm: 'FM pad', organ: 'Organ', epiano: 'Electric piano', bell: 'Bell', pluck: 'Pluck'};
  const KEYS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  const THEME_NAMES = {auto: 'Auto', paper: 'Fog', sand: 'Sand', moss: 'Moss', dusk: 'Dusk', night: 'Tide', graphite: 'Graphite'};
  const MIX = [['volume', 'i-volume', 'Volume'], ['musicVolume', 'i-chords', 'Chords'], ['melodyVolume', 'i-melody', 'Melody'], ['bassVolume', 'i-bass', 'Bass'], ['beatVolume', 'i-beat', 'Beat'], ['ambienceVolume', 'i-air', 'Atmosphere'],
    ['brightness', 'i-tone', 'Tone'], ['space', 'i-space', 'Space'], ['stereo', 'i-width', 'Width'], ['density', 'i-density', 'Activity']];
  const PULSE = [['intensity', 'Depth', 0, .6, .01], ['rateHz', 'Rate', .25, 32, .25]];
  // Breathing guide: [label, note] per choice, and [word, seconds, lungs from, lungs to] per step.
  const BREATH_INFO = {off: ['Off', 'A visual pacer on the score while sound plays.'], calm: ['Calm', 'In for 4, out for 6.'], box: ['Box', 'In 4, hold 4, out 4, hold 4.'], 478: ['4-7-8', 'In for 4, hold for 7, out for 8.']};
  const BREATH_STEPS = {calm: [['In', 4, 0, 1], ['Out', 6, 1, 0]], box: [['In', 4, 0, 1], ['Hold', 4, 1, 1], ['Out', 4, 1, 0], ['Hold', 4, 0, 0]], 478: [['In', 4, 0, 1], ['Hold', 7, 1, 1], ['Out', 8, 1, 0]]};
  Object.keys(BREATH_STEPS).forEach(key => { BREATH_STEPS[key].total = BREATH_STEPS[key].reduce((sum, step) => sum + step[1], 0); });
  const KEY_BUTTONS = {n: 'newSound', s: 'stopButton', m: 'mixerButton', t: 'timerButton', b: 'presetsButton', '?': 'infoButton'};
  const KEY_VOLUME = {'+': .05, '=': .05, '-': -.05};
  const KEY_RADIO = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Home: -Infinity, End: Infinity};
  const icon = id => `<svg aria-hidden="true"><use href="#${id}"/></svg>`;
  const option = (value, label) => `<option value="${value}">${label}</option>`;
  const radio = (attribute, value, label) => `<button type="button" role="radio" data-${attribute}="${value}">${label}</button>`;
  // Writing a value the page already shows still costs a style or layout pass, so every write is conditional.
  const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  const setAttribute = (el, name, value) => { if (el.getAttribute(name) !== value) el.setAttribute(name, value); };
  const setFlag = (el, name, on) => { if (el[name] !== on) el[name] = on; }; // hidden, disabled, checked
  const shown = Object.create(null);
  const changed = (slot, value) => shown[slot] !== value && (shown[slot] = value, true);
  const describeSound = sound => `${MODE_NAMES[sound.mode]} · ${STYLE_INFO[sound.style][0]}${sound.ambience === 'none' ? '' : ` · ${AIR_NAMES[sound.ambience]}`}`;

  // Build repeated controls once; values are synced in render().
  $('styles').innerHTML = STYLES.map(style => `<button type="button" role="radio" class="style" data-style="${style}" title="${STYLE_INFO[style][1]}">${icon('s-' + style)}<span>${STYLE_INFO[style][0]}</span></button>`).join('');
  $('airs').innerHTML = AMBIENCES.map(air => `<button type="button" role="radio" class="air" data-air="${air}">${icon('a-' + air)}<span>${AIR_NAMES[air]}</span></button>`).join('');
  $('durations').innerHTML = DURATIONS.map(d => `<button type="button" role="radio" class="choice" data-duration="${d}">${d ? d + ' min' : 'No limit'}</button>`).join('');
  $('fades').innerHTML = FADES.map(f => radio('fade', f, f ? f < 60 ? f + ' s' : f / 60 + ' min' : 'Off')).join('');
  $('breaths').innerHTML = BREATHS.map(b => radio('breath', b, BREATH_INFO[b][0])).join('');
  $('themes').innerHTML = THEMES.map(theme => `<button type="button" role="radio" class="swatch" data-theme-choice="${theme}" aria-label="${THEME_NAMES[theme]} theme"><i data-swatch="${theme}"></i><span>${THEME_NAMES[theme]}</span></button>`).join('');
  $('textScales').innerHTML = [[1, 'A'], [1.15, 'A+'], [1.3, 'A++']].map(([v, l]) => radio('text-scale', v, l)).join('');
  const slider = ([key, glyph, label, min = 0, max = 1, step = .01]) => `<label class="slider">${glyph ? icon(glyph) : ''}<span class="slider-label">${label}</span><input type="range" min="${min}" max="${max}" step="${step}" data-key="${key}" id="${key}"><output id="${key}Value"></output></label>`;
  $('masterSlider').innerHTML = slider(MIX[0]);
  $('sliders').innerHTML = MIX.slice(1, 6).map(slider).join('');
  $('toneSliders').innerHTML = MIX.slice(6).map(slider).join('');
  $('quickRates').innerHTML = [8, 16, 32].map(hz => `<button type="button" role="radio" class="choice" data-hz="${hz}">${hz} Hz</button>`).join('');
  let lastDepth = settings.intensity || MODE_DEFAULTS[settings.mode].intensity;
  $('pulseSliders').innerHTML = PULSE.map(([key, label, min, max, step]) => slider([key, '', label, min, max, step])).join('');
  $('synth').innerHTML = SYNTHS.map(s => option(s, SYNTH_NAMES[s])).join('');
  $('key').innerHTML = option(-1, 'Automatic') + KEYS.map((k, i) => option(i, k)).join('');
  $('scale').innerHTML = SCALES.map(s => option(s, s === 'auto' ? 'Automatic' : s[0].toUpperCase() + s.slice(1))).join('');

  // Score: real note-ons from the web engine, a synchronized shadow composer for native audio.
  const canvas = $('score'), score = new Score(canvas);
  const reducedMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  let preview = new ComposerClock(settings), shadow = native ? new ComposerClock(settings) : null, shadowBase = 0, shadowAt = 0, frame = 0, rest = 0, stale = true, breathAt = 0, breathTimer = 0;
  // Settings that decide which notes are written; the others only change how they sound.
  const COMPOSED = ['mode', 'style', 'synth', 'key', 'scale', 'density', 'melodyVolume', 'beatVolume', 'seed'];
  canvas.setAttribute('data-source', native ? 'composer' : 'engine');
  function motionAllowed() { return settings.motionEnabled && state.playing && !document.hidden && !(reducedMotion && reducedMotion.matches); }
  function drawScore() {
    stale = false;
    if (!settings.visualizer) return;
    if (!hasSession && !state.playing) { score.draw(preview.advance(WINDOW + 1), WINDOW, {idle: true}); return; }
    if (native) {
      const now = shadowBase + (state.playing ? (performance.now() - shadowAt) / 1000 : 0);
      score.draw(shadow.advance(now + 1), now);
    } else score.draw(engine.getNotes(), engine.now(), {level: engine.getLevel()});
    setAttribute(canvas, 'data-drawn', 'live');
  }
  /**
   * The breathing guide restarts with playback. Four times a second it aims the ring a quarter second ahead and a CSS
   * transition carries it there. Without motion it still counts, as text beside a still ring.
   */
  function drawBreath() {
    const steps = BREATH_STEPS[settings.breath], on = Boolean(steps) && state.playing;
    setFlag($('breath'), 'hidden', !on);
    if (!on) { breathAt = 0; return; }
    const now = performance.now();
    if (!breathAt) breathAt = now;
    let at = (now - breathAt) / 1000 % steps.total, i = 0;
    while (i < steps.length - 1 && at >= steps[i][1]) at -= steps[i++][1];
    const step = steps[i], lungs = step[2] + (step[3] - step[2]) * (1 - Math.cos(Math.PI * Math.min(1, (at + .25) / step[1]))) / 2;
    setText($('breathWord'), step[0]); setText($('breathCount'), String(Math.max(1, Math.ceil(step[1] - at))));
    $('breathRing').style.transform = `scale(${motionAllowed() ? (.5 + .5 * lungs).toFixed(3) : 1})`;
  }
  /** Thirty frames a second suit notes that drift 20 pixels in that time; the page sleeps through the frames between. */
  function animate() {
    frame = 0;
    if (!motionAllowed() || !settings.visualizer) return;
    drawScore();
    rest = setTimeout(() => { rest = 0; frame = requestAnimationFrame(animate); }, 25);
  }
  function syncMotion() {
    const scoring = motionAllowed() && settings.visualizer, breathing = settings.breath !== 'off' && state.playing && !document.hidden;
    setAttribute(canvas, 'data-running', String(scoring));
    if (scoring && !frame && !rest) frame = requestAnimationFrame(animate);
    if (!scoring) {
      cancelAnimationFrame(frame); clearTimeout(rest); frame = rest = 0;
      if (stale || state.playing) drawScore();
    }
    if (breathing && !breathTimer) breathTimer = setInterval(drawBreath, 250);
    if (!breathing && breathTimer) { clearInterval(breathTimer); breathTimer = 0; }
    drawBreath();
  }

  function announce(message, error) { $('status').textContent = message || ''; $('status').classList.toggle('error', Boolean(error)); }
  let unsaved = 0;
  function persist() {
    clearTimeout(unsaved); unsaved = 0;
    setText($('storageStatus'), saveSettings(settings) ? '' : 'Settings can’t be saved in this browser. Sound still works.');
  }
  /** Writes a slider drag that has not been saved yet. */
  function flush() { if (unsaved) persist(); }
  /** Marks the chosen radio and keeps exactly one radio per group in the tab order (roving tabindex). */
  function pressed(selector, attribute, value) {
    if (!changed(selector, value)) return;
    const items = document.querySelectorAll(selector);
    let chosen = false;
    for (let i = 0; i < items.length; i++) {
      const on = items[i].getAttribute(attribute) === String(value);
      chosen = chosen || on;
      items[i].setAttribute('aria-checked', String(on)); items[i].classList.toggle('on', on); items[i].tabIndex = on ? 0 : -1;
    }
    if (!chosen && items.length) items[0].tabIndex = 0;
  }
  /** Resolves true when the text reached the clipboard. The fallback field must live inside an open modal to be focusable. */
  function copyText(text) {
    const legacy = () => {
      const field = document.createElement('textarea'); field.value = text; field.style.cssText = 'position:fixed;left:-9999px;top:0';
      (document.querySelector('dialog.sheet[open]') || document.body).appendChild(field); field.select();
      let copied = false; try { copied = document.execCommand('copy'); } catch (error) { copied = false; }
      field.remove(); return copied;
    };
    return navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(text).then(() => true, legacy) : Promise.resolve(legacy());
  }

  function applyTheme() {
    const root = document.documentElement;
    const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches, theme = settings.theme === 'auto' ? (dark ? 'night' : 'paper') : settings.theme;
    if (changed('textScale', settings.textScale)) root.style.setProperty('--text-scale', settings.textScale);
    if (!changed('theme', theme)) return;
    root.setAttribute('data-theme', theme);
    score.invalidateColors(); stale = true;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = getComputedStyle(root).getPropertyValue('--bg').trim();
  }
  function render() {
    applyTheme();
    const [name, tagline] = STYLE_INFO[settings.style];
    setText($('kicker'), MODE_NAMES[settings.mode]); setText($('title'), name); setText($('tagline'), tagline);
    setText($('meta'), (native ? shadow : preview).describe());
    pressed('[data-mode]', 'data-mode', settings.mode); pressed('[data-style]', 'data-style', settings.style);
    pressed('[data-air]', 'data-air', settings.ambience); pressed('[data-duration]', 'data-duration', settings.duration);
    pressed('[data-fade]', 'data-fade', settings.fadeOut); pressed('[data-breath]', 'data-breath', settings.breath);
    pressed('[data-theme-choice]', 'data-theme-choice', settings.theme); pressed('[data-text-scale]', 'data-text-scale', settings.textScale);
    setText($('timerLabel'), settings.duration ? `${settings.duration} min` : '∞');
    setText($('total'), settings.duration ? ` / ${formatTime(settings.duration * 60)}` : '');
    setText($('breathNote'), BREATH_INFO[settings.breath][1]);
    for (const [key] of MIX.concat(PULSE)) {
      if (!changed(key, settings[key])) continue;
      const input = $(key), displayed = key === 'rateHz' ? `${settings.rateHz} Hz` : `${Math.round(settings[key] * 100)}%`;
      input.value = settings[key];
      input.style.setProperty('--fill', `${(settings[key] - Number(input.min)) / (Number(input.max) - Number(input.min)) * 100}%`);
      $(key + 'Value').textContent = displayed;
      input.setAttribute('aria-valuetext', displayed);
    }
    for (const key of ['synth', 'key', 'scale']) if (changed(key, settings[key])) $(key).value = String(settings[key]);
    if (document.activeElement !== $('seed')) $('seed').value = settings.seed;
    if (document.activeElement !== $('customDuration')) $('customDuration').value = settings.duration || '';
    $('motionEnabled').checked = settings.motionEnabled; $('visualizer').checked = settings.visualizer;
    if (changed('visualizer', settings.visualizer)) { canvas.hidden = !settings.visualizer; stale = true; }
    if (settings.intensity) lastDepth = settings.intensity;
    $('pulseEnabled').checked = settings.intensity > 0;
    pressed('[data-hz]', 'data-hz', settings.rateHz);
    setText($('pulseSummary'), settings.intensity
      ? `${settings.rateHz} Hz · ${Math.round(settings.intensity * 100)}% depth. Fine-tune in Settings › Advanced.`
      : `Off. Switch on to resume at ${settings.rateHz} Hz or pick a rate.`);
    setText($('pulseNote'), settings.intensity === 0 ? 'Pulse is off.' : 'The pulse targets 200–1,000 Hz in the chords and melody. Set depth to 0% to switch it off.');
    renderState(); syncMotion();
  }
  function renderState() {
    const playing = Boolean(state.playing), elapsed = Number(state.elapsed) || 0;
    document.body.classList.toggle('is-playing', playing);
    setText($('elapsed'), formatTime(elapsed));
    setFlag($('extensions'), 'hidden', !settings.duration || !hasSession);
    setText($('remaining'), formatTime(Math.ceil(settings.duration * 60 - elapsed)) + ' left');
    setFlag($('addFive'), 'disabled', settings.duration + 5 > MAX_DURATION);
    setFlag($('addFifteen'), 'disabled', settings.duration + 15 > MAX_DURATION);
    // Steps of 1/500: less than a pixel on a phone, and far fewer animations than one for every poll.
    $('progress').style.transform = `scaleX(${settings.duration ? Math.min(1, Math.round(elapsed / (settings.duration * 60) * 500) / 500) : 0})`;
    const label = busy ? 'One moment' : playing ? 'Pause' : hasSession || elapsed > 0 ? 'Resume' : 'Play';
    setAttribute($('playButton'), 'aria-label', label); setFlag($('playButton'), 'disabled', busy);
    setAttribute($('playIcon').firstElementChild, 'href', playing ? '#i-pause' : '#i-play');
    setFlag($('stopButton'), 'disabled', busy || (!playing && !hasSession && elapsed === 0));
    setFlag($('newSound'), 'disabled', busy);
  }
  function readState() {
    try {
      const next = engine.getState(), ended = hasSession && state.playing && !next.playing && next.elapsed === 0;
      if (native) { shadowBase = next.elapsed; shadowAt = performance.now(); }
      if (next.playing !== state.playing) stale = true;
      state = next;
      if (next.playing) hasSession = true;
      else if (ended) { hasSession = false; announce('Session complete.'); resetScore(); }
      if (next.error) announce(next.error, true);
      renderState(); syncMotion();
    } catch (error) { announce(`Playback status unavailable: ${error.message}`, true); }
  }
  function resetScore() { preview = new ComposerClock(settings); stale = true; if (shadow) { shadow.reset(settings); shadowBase = 0; shadowAt = performance.now(); } }
  /** `dragging` marks one of many slider steps: it applies at once and is saved when the drag ends or pauses. */
  function update(patch, soundChange = true, dragging = false) {
    const before = settings;
    if (patch.breath && patch.breath !== settings.breath) breathAt = 0;
    settings = normalizeSettings(Object.assign({}, settings, patch));
    // A paused transport has no running timer to notice a new, already elapsed limit.
    if (patch.duration && !state.playing && state.elapsed >= patch.duration * 60) {
      stop();
      announce('Session complete.');
    }
    if (!dragging) persist(); else if (!unsaved) unsaved = setTimeout(persist, 500);
    if (soundChange) {
      try { engine.update(settings); } catch (error) { announce(error.message, true); }
      if (COMPOSED.some(key => before[key] !== settings[key])) { preview = new ComposerClock(settings); stale = true; }
      if (shadow) shadow.update(settings);
    }
    render();
  }

  async function togglePlay() {
    if (busy) return;
    busy = true; renderState();
    try {
      if (state.playing) await engine.pause();
      else {
        if (!hasSession && shadow) { shadow.reset(settings); shadowBase = 0; }
        await engine.start(settings); hasSession = true; announce('');
      }
      state = engine.getState();
      if (native) { shadowBase = state.elapsed; shadowAt = performance.now(); }
      if (state.error) throw Error(state.error);
    } catch (error) { announce(error.message || 'Sound could not start. Try again.', true); }
    busy = false; renderState(); syncMotion();
  }
  function stop() {
    try { engine.stop(); state = engine.getState(); hasSession = false; resetScore(); announce(''); render(); }
    catch (error) { announce(error.message, true); }
  }
  /** A new seed takes over at the next bar, so the session and its timer carry on. */
  function newVariation() { update({seed: randomSeed()}); announce('A new variation.'); }

  // Saved sounds. Names are user text: always inserted as text nodes, never as markup.
  function renderPresets(message) {
    const list = $('presetList');
    list.textContent = '';
    for (const preset of presets) {
      const item = document.createElement('li'), apply = document.createElement('button'), remove = document.createElement('button'), name = document.createElement('b'), detail = document.createElement('span');
      name.textContent = preset.name; detail.textContent = `${describeSound(preset.sound)} · ${new ComposerClock(normalizeSettings(preset.sound)).describe()}`;
      apply.type = 'button'; apply.className = 'preset'; apply.setAttribute('data-preset', preset.name); apply.appendChild(name); apply.appendChild(detail);
      remove.type = 'button'; remove.className = 'icon-btn'; remove.setAttribute('data-remove-preset', preset.name); remove.setAttribute('aria-label', `Delete ${preset.name}`); remove.innerHTML = icon('i-trash');
      item.appendChild(apply); item.appendChild(remove); list.appendChild(item);
    }
    $('presetName').placeholder = uniqueName(presets, describeSound(settings));
    $('presetStatus').textContent = message || (presets.length ? '' : 'Nothing saved yet. Name the current sound, or just press Save.');
  }
  function storePresets(next, message) {
    presets = next;
    renderPresets(savePresets(presets) ? message : 'Saved sounds can’t be stored in this browser.');
  }
  $('presetForm').addEventListener('submit', event => {
    event.preventDefault();
    const field = $('presetName'), next = upsertPreset(presets, field.value.trim() ? field.value : field.placeholder, settings);
    if (!next) { $('presetStatus').textContent = `You can keep ${MAX_PRESETS} sounds. Delete one to save another.`; return; }
    field.value = ''; storePresets(next, `Saved “${next[0].name}”.`);
  });
  $('presetList').addEventListener('click', event => {
    const apply = event.target.closest('[data-preset]'), remove = event.target.closest('[data-remove-preset]');
    if (apply) {
      const name = apply.getAttribute('data-preset'), preset = presets.filter(p => p.name === name)[0];
      update(preset.sound); closeSheet($('presetsSheet')); announce(`Loaded “${name}”.`);
    } else if (remove) {
      const name = remove.getAttribute('data-remove-preset');
      storePresets(presets.filter(p => p.name !== name), `Deleted “${name}”.`);
    }
  });
  $('shareButton').addEventListener('click', () => copyText(`${location.href.split('#')[0]}#${encodeSound(settings)}`).then(copied => {
    $('presetStatus').textContent = copied ? 'Link copied. Opening it recreates this sound.' : 'Copy unavailable in this browser.';
  }));
  /** Adopts a sound from the URL fragment (a share link), then clears the fragment so a reload keeps later changes. */
  function adoptSharedSound() {
    const sound = native ? null : decodeSound(location.hash);
    if (!sound) return;
    history.replaceState(null, '', location.pathname + location.search);
    update(sound); announce('Loaded a shared sound.');
  }

  // Sheets: native <dialog> with a simple fallback for engines without showModal.
  let opener = null;
  function openSheet(id) {
    const sheet = $(id); opener = document.activeElement;
    if (id === 'presetsSheet') renderPresets();
    if (typeof sheet.showModal === 'function') { try { sheet.showModal(); } catch (error) { sheet.setAttribute('open', ''); } } else sheet.setAttribute('open', '');
    const first = sheet.querySelector('[data-close]'); if (first) first.focus();
  }
  function closeSheet(sheet) {
    if (typeof sheet.close === 'function') { try { sheet.close(); } catch (error) { sheet.removeAttribute('open'); } } else sheet.removeAttribute('open');
    if (opener && opener.focus) opener.focus();
  }
  document.querySelectorAll('dialog.sheet').forEach(sheet => {
    sheet.addEventListener('click', event => {
      if (event.target.closest('[data-close]')) { closeSheet(sheet); return; }
      if (event.target === sheet) { const r = sheet.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) closeSheet(sheet); }
    });
    sheet.addEventListener('cancel', event => { event.preventDefault(); closeSheet(sheet); });
  });
  document.addEventListener('keydown', event => {
    const target = event.target.closest ? event.target : document.body, open = document.querySelector('dialog.sheet[open]');
    if (open && event.key === 'Escape') { event.preventDefault(); closeSheet(open); return; }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const from = target.closest('[role="radio"]'), move = KEY_RADIO[event.key];
    if (from && move !== undefined) { // arrow keys walk a radio group, selecting as they go
      const radios = Array.prototype.slice.call(from.closest('[role="radiogroup"]').querySelectorAll('[role="radio"]')), last = radios.length - 1;
      const to = radios[move === -Infinity ? 0 : move === Infinity ? last : (radios.indexOf(from) + move + radios.length) % radios.length];
      event.preventDefault(); to.focus(); to.click(); return;
    }
    if (open || target.closest('input,select,textarea')) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (key === ' ' && !target.closest('button,summary')) { event.preventDefault(); togglePlay(); }
    else if (KEY_BUTTONS[key]) { event.preventDefault(); $(KEY_BUTTONS[key]).click(); }
    else if (KEY_VOLUME[key]) { event.preventDefault(); update({volume: Math.round((settings.volume + KEY_VOLUME[key]) * 100) / 100}); announce(`Volume ${Math.round(settings.volume * 100)}%`); }
  });

  $('pulseEnabled').addEventListener('change', () => update({intensity: $('pulseEnabled').checked ? lastDepth : 0}));
  // Delegated choices.
  document.addEventListener('click', event => {
    const el = event.target.closest('[data-hz],[data-mode],[data-style],[data-air],[data-duration],[data-fade],[data-breath],[data-theme-choice],[data-text-scale]');
    if (!el) return;
    if (el.dataset.hz) update({rateHz: Number(el.dataset.hz), intensity: lastDepth});
    else if (el.dataset.mode) { const mode = el.dataset.mode; update(Object.assign({mode}, MODE_DEFAULTS[mode])); }
    else if (el.dataset.style) update({style: el.dataset.style});
    else if (el.dataset.air) update({ambience: el.dataset.air});
    else if (el.dataset.duration !== undefined) update({duration: Number(el.dataset.duration)});
    else if (el.dataset.fade !== undefined) update({fadeOut: Number(el.dataset.fade)});
    else if (el.dataset.breath) update({breath: el.dataset.breath}, false);
    else if (el.dataset.themeChoice) update({theme: el.dataset.themeChoice}, false);
    else if (el.dataset.textScale) update({textScale: Number(el.dataset.textScale)}, false);
  });
  for (const [key] of MIX.concat(PULSE)) {
    $(key).addEventListener('input', event => update({[key]: Number(event.target.value)}, true, true));
    $(key).addEventListener('change', flush);
  }
  for (const key of ['synth', 'key', 'scale']) $(key).addEventListener('change', event => update({[key]: key === 'key' ? Number(event.target.value) : event.target.value}));
  $('motionEnabled').addEventListener('change', event => update({motionEnabled: event.target.checked}, false));
  $('visualizer').addEventListener('change', event => update({visualizer: event.target.checked}, false));
  // Whole-number fields validate with their own min/max/step, so the browser explains a bad value beside the field.
  for (const [id, key] of [['seed', 'seed'], ['customDuration', 'duration']]) $(id).addEventListener('change', event => {
    const input = event.target;
    if (input.value === '') input.value = settings[key] || ''; else if (input.checkValidity()) update({[key]: Number(input.value)}); else input.reportValidity();
  });
  $('addFive').addEventListener('click', () => update({duration: settings.duration + 5}));
  $('addFifteen').addEventListener('click', () => update({duration: settings.duration + 15}));
  $('playButton').addEventListener('click', togglePlay);
  $('stopButton').addEventListener('click', stop);
  $('newSound').addEventListener('click', newVariation);
  for (const [button, sheet] of [['mixerButton', 'mixerSheet'], ['timerButton', 'timerSheet'], ['presetsButton', 'presetsSheet'], ['settingsButton', 'settingsSheet'], ['infoButton', 'infoSheet']]) $(button).addEventListener('click', () => openSheet(sheet));
  $('resetSound').addEventListener('click', () => {
    if (!window.confirm('Reset sound settings and stop? Your look and saved sounds stay the same.')) return;
    stop();
    const look = {theme: settings.theme, textScale: settings.textScale, motionEnabled: settings.motionEnabled, visualizer: settings.visualizer, breath: settings.breath, seed: settings.seed};
    settings = normalizeSettings(look); persist(); resetScore(); render(); announce('Sound settings reset.');
  });
  $('resetUI').addEventListener('click', () => update({theme: 'auto', textScale: 1, motionEnabled: true, visualizer: true}, false));
  document.querySelectorAll('.copy-source').forEach(button => button.addEventListener('click', () => copyText(button.parentElement.querySelector('.source-url').textContent.trim()).then(copied => {
    $('copyStatus').textContent = copied ? `Source ${button.dataset.source} copied. Open it in a browser.` : 'Copy unavailable. Select the address to copy it.';
  })));

  let installEvent = null;
  window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installEvent = event; $('installPrompt').hidden = false; });
  $('installPrompt').addEventListener('click', () => { if (installEvent) { installEvent.prompt(); installEvent = null; $('installPrompt').hidden = true; } });

  $('exportButton').addEventListener('click', async () => {
    const seconds = Number($('exportLength').value);
    $('exportButton').disabled = true; $('exportStatus').textContent = 'Composing your recording…';
    try {
      const blob = await renderWav(settings, seconds, progress => { $('exportStatus').textContent = `Composing… ${Math.round(progress * 100)}%`; });
      const url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url; link.download = `stillwave-${settings.style}-${settings.seed}.wav`; document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      $('exportStatus').textContent = 'Saved. A fresh rendering with your current settings.';
    } catch (error) { $('exportStatus').textContent = `Couldn’t save: ${error.message}`; }
    $('exportButton').disabled = false;
  });

  if (native) {
    $('offlineStatus').textContent = 'Built in · works offline';
    $('offlineButton').hidden = true; $('shareRow').hidden = true; $('shareFact').hidden = true;
    $('exportButton').disabled = true; $('exportStatus').textContent = 'Recording export is available in the web version.';
  } else {
    setupOffline({button: $('offlineButton'), status: $('offlineStatus'), onUpdate() { $('updateButton').hidden = false; }});
    $('updateButton').addEventListener('click', () => location.reload());
    window.addEventListener('hashchange', adoptSharedSound);
  }

  if (window.matchMedia) {
    const scheme = window.matchMedia('(prefers-color-scheme: dark)'), onScheme = () => render();
    if (scheme.addEventListener) scheme.addEventListener('change', onScheme); else if (scheme.addListener) scheme.addListener(onScheme);
    if (reducedMotion) { if (reducedMotion.addEventListener) reducedMotion.addEventListener('change', syncMotion); else if (reducedMotion.addListener) reducedMotion.addListener(syncMotion); }
  }
  window.addEventListener('resize', () => { score.invalidateSize(); drawScore(); });
  window.addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) flush();
    if (!native) engine.watch(!document.hidden);
    readState(); syncMotion();
  });
  render(); persist(); adoptSharedSound(); readState(); setInterval(readState, native ? 1000 : 500);
  window.__stillwaveReady = true;
}
try { bootstrap(); } catch (error) {
  const status = document.getElementById('status');
  if (status) { status.textContent = `Stillwave couldn’t start: ${error.message}`; status.classList.add('error'); }
}
