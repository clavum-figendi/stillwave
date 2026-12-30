# Stillwave

Offline-first generative soundscapes for focus, relaxation, sleep and meditation.
A static web PWA and a bundled Android app: no accounts, subscriptions, audio
streaming, analytics, external fonts or paid generation APIs.

## Get Stillwave

- **Android:** the signed APK is in the [latest release](https://github.com/clavum-figendi/stillwave/releases/latest).
- **Runtime evidence:** every build is [run on Android 8, 10 and 15 emulators](https://github.com/clavum-figendi/stillwave/actions/workflows/android.yml),
  including cold offline start, UI controls, notification transport and screen-off
  native playback. Physical-device/OEM battery behavior is not yet measured.

The Android update uses the same package and signing identity as the 1.0.0 test
build and 1.0.1 release. Install it over either to retain local app data.
The emulator matrix tests debug APKs of the same production source; the signed
release is independently verified for signature, permissions and bundled assets.

## What's new in 2.2

- **Compare pulses in Mix.** Switch between 8, 16 and 32 Hz or turn the pulse off
  without restarting the music. Turn it back on to restore the depth during the
  same visit. Fine-tune the rate and depth in Settings › Advanced.
- **More selective sound.** Web and Android now target the 200–1,000 Hz region
  of chords, arpeggios and melody. Earlier saved sounds retain their controls
  and seed, though the pulse can sound different. [Research and limits](web/RESEARCH.md)
  explain the filter, the listening comparisons and the evidence.
- **Session controls.** Open a running or paused timer to see time left and add
  5 or 15 minutes. A shorter limit that has already passed ends the session.
  Timed audio stops even when the browser delays callbacks and fade-out is off.
- **Playback fixes.** Mix changes made while the audio module loads take effect
  at startup. Changing breathing patterns starts the new guide at its first step.

## What's new in 2.1

- **Saved sounds.** Keep up to 24 named sounds (mode, style, atmosphere, mix, pulse and seed) on the
  device and recall them in one tap. On the web, **Copy link** puts the same sound in a URL fragment;
  opening it recreates the sound. Links carry no personal data and are validated like stored settings.
- **Sessions.** Any length from 1 to 720 minutes, and a real fade-out (off, 15 s, 1 min or 5 min)
  rendered by the engine itself, so it also works with the screen off on Android. Pauses do not
  count towards the session.
- **Breathing guide.** An optional pacer on the score (calm 4·6, box 4·4·4·4 or 4-7-8). With
  reduced motion it counts as text beside a still ring. It is a visual aid, not a treatment.
- **New variation keeps your session.** A new seed takes over at the next bar instead of
  restarting playback and the timer.
- **Keyboard.** Space, S, N, +/−, M, T, B and ? shortcuts; arrow keys, Home and End move within
  every radio group, which now has a single tab stop.
- **Offline.** Readiness is verified and shown automatically after the first visit, and a running
  page offers a reload when a newer version has taken over.
- **Fixes.** Playback falls back to the ScriptProcessor host when the worklet module cannot load;
  a blocked `AudioContext.resume()` no longer leaves the transport stuck; invalid seed and timer
  entries are explained beside the field instead of behind the sheet; the clipboard fallback works
  inside sheets; the score no longer re-reads theme colours on every frame.

## What's new in 2.0

- **A real composer.** Every session is written live from a seed: a key and mode, chord
  progressions from style-specific harmonic languages (bright, jazz, modal, loops), smooth
  voice-leading, two-bar melodic motifs that return and vary (A A B A), walking or pulsing
  bass lines, arpeggios, swung drum patterns and an energy arc that thins and builds. Long
  sessions get new progressions and gentle key changes, so nothing loops.
- **Ten styles with their own instruments:** Ambient (warm pads, bells), Lo-fi (electric
  piano, walking bass, soft drums, vinyl), Piano (felt piano), Kalimba (plucked tines),
  Pulse (minimalist phasing arpeggios), Glass (shimmering FM bells), Drift (wide modal
  swells), Choir (formant voices), Tape (worn organ, wow and flutter) and Deep (low drones).
  Twenty-two synthesized voices in all, plus a feedback-delay-network reverb and a
  tempo-synced ping-pong delay.
- **Same music everywhere.** The engine is written once in JavaScript (AudioWorklet on the
  web) and ported line for line to Java for the Android foreground service; a parity test
  shows both render identical output to float32 rounding.
- **A calmer interface.** One screen: a live score of the notes being played, four modes,
  ten styles, nine atmospheres and a single transport bar. Mixing (chords, melody, bass,
  beat, atmosphere, tone, space, width, activity), timer, appearance and everything
  technical (timbre, key, scale, pulse depth/rate, seed, WAV export up to 5 minutes,
  offline, resets) live in sheets, with the technical part folded under Advanced.
- **Atmospheres:** rain, stream, ocean, wind, fire, night, brown and pink noise. All are
  synthesized textures, not field recordings.
- Seven palettes (Auto follows the system), bundled Fraunces and Figtree fonts (OFL),
  text size, motion and score toggles. v1 preferences migrate automatically.

The browser score draws the notes the engine actually triggers. On Android it is driven
by the same composer running alongside the native engine; it is a picture of the music,
not a measurement of output or brain activity. Display motion respects reduced motion
and stops when paused or hidden. Research, corrections, limitations and credits are
bundled in the interface and [`web/RESEARCH.md`](web/RESEARCH.md). The paper's
band-limited experimental stimuli are **not** reproduced by this app.

## Offline use

- **Web:** open the hosted app online once and wait for **Ready offline** in
  Settings › Advanced (the same control re-checks or repairs the saved copy). Keep the site data. Subsequent visits and music
  generation work without a connection. Browser/OS storage eviction or clearing
  site data removes the cache; installation alone is not a permanent guarantee.
- **Android:** install the signed APK. All UI and synthesis code is bundled, so
  even the first launch works in airplane mode. The phone generates audio using
  a native AudioTrack foreground service rather than streaming from a server.
- Web background/screen-locked playback depends on browser/OS policy. Use the
  Android app for the native foreground playback path. Android manufacturers may
  impose additional battery restrictions; actual hardware behavior must be tested.
- No microphone, contacts, location or shared-storage permission is required.

## Local web development

```sh
python3 -m http.server 8080 --bind 127.0.0.1 --directory web
```

Open http://localhost:8080. Service workers require HTTPS or localhost.
No installation or build is required to **serve the included app**. Source modules
are bundled into the committed classic `web/app.bundle.js` and `web/worklet.bundle.js`
for Chromium 61 syntax compatibility. After editing JavaScript sources, regenerate and
verify them (details in [`tests/README.md`](tests/README.md)):

```sh
npm ci --prefix tests
npm --prefix tests run build
node --test tests/*.test.mjs
python tests/browser_test.py
sh android/run-core-tests.sh
```

Code map: `web/js/presets.js` holds saved sounds and share links; `web/js/engine/composer.js`
decides what to play, `web/js/engine/synth.js` renders it in blocks of up to 128 frames; their Java twins are
`android/.../audio/Composer.java`, `Voice.java`, `Svf.java`, `Wave.java`, `Rng.java` and `SignalGenerator.java`.
Change both sides together; the parity test fails otherwise. `web/js/worklet.js` plays the engine live and,
started as a worker, writes WAV files through `web/js/wav.js`.

Use relative paths to host under a GitHub Pages project path or at the root on
Cloudflare Pages/Vercel/Netlify. Publish **web/**, not the repository root.
Android build instructions are in `android/README.md`.

## Design

The UI is shared. Browsers run the engine in an AudioWorklet (ScriptProcessor on old
engines); Android passes the same locally saved settings through a restricted bridge to
the Java port of the engine. The chord and melody bus receives adjustable amplitude
modulation while bass, drums and atmosphere are mixed separately. All sound is generated from synthesis and procedural noise.
Use comfortable volume. This is a wellness/audio experiment, not a treatment,
and does not reproduce or validate Brain.fm's proprietary algorithms or outcomes.
Sleep/relax/meditation labels are sound presets, not guaranteed brain states.

## Provenance

Inspired by the open-source projects [OpenFM](https://github.com/adam13331/OpenFM)
and [focusmusic](https://github.com/petrbrzek/focusmusic). These projects and the
public amplitude-modulation literature informed the approach; Stillwave is not
associated with Brain.fm. Research reference:
https://pmc.ncbi.nlm.nih.gov/articles/PMC11499863/.

## Hosting and updates

The static app is hosted by GitHub Pages using `.github/workflows/pages.yml`.
Android builds use `.github/workflows/android.yml`. They are signed using a
private keystore supplied by GitHub Actions secrets; no signing secrets belong in
this repository. Keep the original signing key for future APK updates.

To release the Android app, raise `versionCode` and `versionName` in
`android/app/build.gradle`, write its notes in `RELEASE.md`, push to `main` and, once
the Android workflow is green, run **Actions › Release the Android app**. It publishes
the APK that was tested.

Source is MIT licensed. Third-party patents, if relevant to commercialization,
require independent review; an open-source copyright license is not a patent
clearance opinion.
