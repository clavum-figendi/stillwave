# Sound, evidence and credits

This text is included with Stillwave so its limitations and references remain available offline. Source pages require an internet connection; the bundled Android sandbox does not navigate to external websites. URLs are provided for opening separately in a browser.

## What the research does — and does not — establish

Woods, Sampaio, James, Przysinda, Cordovez, Hewett, Spencer, Morillon and Loui (2024), *Rapid modulation in music supports attention in listeners with attentional difficulties*, Communications Biology 7, 1376, DOI 10.1038/s42003-024-07026-3, studied amplitude-modulated music, task performance and neural responses. Effects varied with experimental order and listeners' self-reported attentional difficulties; this is not evidence that a particular pulse rate universally improves attention.[1]

In experiment 4, the authors added modulation to the 200 Hz–1 kHz region of two tracks, aligned it to the musical grid and controlled spectral balance. They tested 8, 16 and 32 Hz against an unmodulated condition. The 16 Hz finding depended on time on task and participants’ self-reported attention scores. The separate depth experiment found no significant main effects or interactions.[1]

### What you can compare in Stillwave

In Mix, keep the same sound playing and switch between 8, 16 and 32 Hz. Toggle Rhythmic pulse off to hear the underlying music. Settings › Advanced lets you try other rates and set the depth. To compare the same opening passage, stop and replay without changing the seed. Adjust volume for similar perceived loudness.

Both engines take a band-pass copy of the chords, arpeggios and melody, including the delay send. A sine wave controls how much of this copy is subtracted from the dry signal. The filter has half-power points at 200 Hz and 1 kHz with gradual roll-off outside that range. Bass, percussion and atmosphere bypass the pulse. A depth of 22% means a maximum gain reduction of 22% at the filter center before effects. The audible envelope varies with the notes and mix.

Stillwave generates different music, runs the pulse independently of tempo and does not calibrate modulation depth using cochlear spectra or match loudness across conditions. These listening comparisons cannot replicate the experiment or measure attention. Relax, Sleep and Meditate are descriptive presets. No study of Stillwave establishes benefits for focus, ADHD, sleep or meditation.

### Personalized soundscapes

Haruvi et al. (2021) reported higher estimated focus during work with personalized soundscapes than with silence. Their measure used EEG and self-reports. Arctop and Endel Sound funded the study, and Arctop participated in its design and analysis.[8] The study compared whole soundscapes and cannot identify a single effective pulse rate. Stillwave lets listeners choose and save their own mix. It does not collect physiological data or infer mental states. OpenFM’s mode labels are design references only.[3]

The paper's corrected disclosure states that Kevin J. P. Woods is a Brain.fm employee with unexercised equity options and Adam Hewett was an employee and held equity when the research was conducted.[5] A separate correction added Bernardo Cordovez to the author list.[6] These corrections matter when interpreting the evidence, which should not be presented as independent validation of this app.

## Listening and controls

Stillwave uses amplitude modulation (loudness changes), not binaural beats. Headphones are optional for its operation; stereo width can be set to zero for mono output. This is a signal-processing property, not a claim that speakers and headphones have equal cognitive effects. A waveform indicates software output, not measured loudspeaker pressure or brain activity. In the native app the modulation sketch is illustrative, not an output measurement.

Start quietly and use whichever texture is comfortable. If the pulse distracts you, set Modulation depth to 0%. More depth is not necessarily better. Compare settings at a similar comfortable perceived loudness rather than assuming equal slider positions produce equal perceived volume. Hearing risk depends on loudness and exposure duration; WHO recommends keeping volume down and taking breaks.[2] App volume percentages cannot be converted to safe decibels without calibrated device/headphone measurements. Stop if uncomfortable and do not mask surroundings where awareness matters.

Styles select compositional recipes (tempo, harmonic language, instruments, patterns and space); Timbre can replace a style's chord instrument. Music is composed live from a seed: key and mode, chord progressions, voice-led chords, recurring melodic motifs, bass lines, arpeggios and gentle drums, with an energy arc and occasional key changes. The atmosphere sounds are synthesized approximations, not field recordings. Tone changes brightness; Space changes reverb and echo; Width sets stereo spread; Activity changes how busy the music is. Chords, Melody, Bass and Beat levels balance the layers. Presets are starting points, not promises of outcomes. Stop resets the timer; Pause preserves it; New variation chooses a new seed.

## Credits and independence

- Stillwave: original interface, branding, generative composer and synthesizer (JavaScript AudioWorklet and a line-for-line Java port), developed for this project with Hermes Agent (Nous Research), OpenAI and Anthropic Claude coding assistance. No Brain.fm recordings, private code or branding are included. Stillwave is not affiliated with or endorsed by Brain.fm.
- OpenFM by adam13331 and contributors: an MIT-licensed conceptual reference explored during initial research, not vendored into this implementation. Its README's efficacy claims are not adopted as clinical claims here.[3]
- focusmusic by Petr Brzek: another conceptual reference explored during initial research, not vendored into Stillwave; its README identifies the project as MIT licensed.[7]
- Browser audio uses the standard Web Audio API; MDN contributors' documentation is a technical reference, not clinical evidence.[4]
- Android playback uses Android platform AudioTrack, a foreground playback service and MediaSession. No runtime external audio service, account or paid model API is needed.
- Build tooling: esbuild 0.25.12 (MIT) and acorn (MIT); tests use Playwright (Apache-2.0) and Node's test runner. These are development tools, not bundled runtime libraries. Android build tooling uses Gradle and the Android Gradle Plugin.
- Typography: Fraunces (The Fraunces Project Authors / Undercase Type) and Figtree (The Figtree Project Authors / Erik Kennedy), both SIL Open Font License 1.1, bundled from Fontsource with their licenses in `assets/fonts/`. Fraunces is cut from its variable font to the one weight the app uses (500). No fonts are downloaded at runtime.
- Stillwave source is MIT licensed. A copyright license does not establish third-party patent clearance.

## Privacy and offline boundary

Preferences stay in local browser/WebView storage. No analytics, microphone use or runtime audio uploads. The host can log ordinary website requests. The web app needs one successful online cache save; browser storage can be evicted. The APK bundles its interface and native generator for first-launch offline use. Browsers may suspend background audio; the Android app uses its native playback service, although manufacturer battery management can still interfere.

## Sources

[1] https://pmc.ncbi.nlm.nih.gov/articles/PMC11499863 — Woods et al. (2024), Rapid modulation in music supports attention in listeners with attentional difficulties
[2] https://www.who.int/news-room/questions-and-answers/item/deafness-and-hearing-loss-safe-listening — WHO, Deafness and hearing loss: Safe listening
[3] https://github.com/adam13331/OpenFM — OpenFM, concept reference
[4] https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API — MDN contributors, Web Audio API
[5] https://pmc.ncbi.nlm.nih.gov/articles/PMC13076772 — 2026 correction: competing interests
[6] https://pmc.ncbi.nlm.nih.gov/articles/PMC12420781 — 2025 correction: author list
[7] https://github.com/petrbrzek/focusmusic — Petr Brzek, focusmusic, conceptual reference
[8] https://doi.org/10.3389/fncom.2021.760561 — Haruvi et al., Measuring and Modeling the Effect of Audio on Human Focus in Everyday Environments Using Brain-Computer Interface Technology
