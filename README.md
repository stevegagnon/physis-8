# PHYSIS-8 Nano (PH6) — Physical Modeling & Modular Synth (LLM Authoring Guide)

PHYSIS-8 Nano is an ultra-compact 8-channel physical-modeling & modular synthesizer designed for size-limited web games and demos.

- **`synth-micro.js`** (`~3.2 KB` Brotli / `~6.2 KB` minified): Single-file, zero-dependency live runtime (`createSynth`). Streams PH6 sequences directly through `ScriptProcessorNode` in 128-sample control sub-blocks without pre-rendering the song. The **only file** you import into your game.
- **`synth-tools.js`**: Optional build-time & studio toolkit (`PhysisSynthTools`) with `createSong()`, built-in `PATCHES`, `VOWELS`, and PH6 encoder/decoder. **Not needed at runtime** if you ship pre-built `"V..."` strings.
- **`index.html`**: Interactive browser studio powered directly by `createSynth()` from `synth-micro.js` (8-channel strip, live oscilloscope, 3-band draggable SVF filterbank graph, Inspector sliders, keyboard, PH6/tuple editor, 24 native PH6 examples).

---

## 1. Synth Architecture & Signal Flow (Per Channel `0..7`)

Each of the 8 channels runs the following pipeline in order (`ch 0` → `ch 7`), writing its output to a per-block bus so channel `ch` can be FM-modulated or sidechain-ducked by channel `ch - 1`:

```
[Pitch (MIDI semitones) + pDrop + Vibrato LFO]
      │
      ▼
[Exciter]
  ├─ Osc1 (fm >= 0: Self-FM sine | fm < 0: Analog PWM/Square with auto-LFO sweep when vRate>0 & vDepth=0)
  ├─ Osc2 (0..0.5: Detune Unison/Reese | 0.5..1: 2-Op FM Bell Ratio 1×..8×)
  ├─ Noise (1-pole filtered)
  ├─ Impulse Strike (trig: half-sine burst + auto-kicks decay env scaled by 1 - wgMix)
  └─ Cross-Ch FM from ch-1 (route > 0)
      │
      ▼
[Waveguide Resonator] (if wgMix > 0)
  └─ Interpolated delay line + LP damping + polarity (+ string/flute/bow, − odd-harmonic clarinet/reed)
      │
      ▼
[3-Band Parallel TPT SVF Filterbank] + Dry Mix
  └─ 3x zero-delay-feedback SVF resonators [f, q, g] with Env/LFO cutoff sweep (fMod)
     Band 0 continuously morphs Highpass (lp0=-1) ↔ Bandpass (lp0=0) ↔ Lowpass (lp0=+1)
      │
      ▼
[Post-Filter Shaper & Output]
  └─ Overdrive (0..0.5) / Wavefolder (0.5..1) → DC Block → Bitcrush (drive < 0) → Gain × Sidechain (route < 0) → Pan → Dry + FX Send
      │
      ▼
[Master] Modulated 4-Line Unitary Householder Chorus-Hall Reverb / Stereo Echo → Master Gain → tanh Limiter
```

---

## 2. Parameter Reference (`0..34`)

Use **named keys** in `createSong()` (`patch()`, `set()`, `automate()`). All values are in natural units:

| ID | Name | Alias | Range | Default | Behavior / Notes |
|---:|---|---|---|---:|---|
| 0 | `pitch` | — | `20..4000` Hz | `220` | Accepts note strings (`'C4'`, `'F#2'`, `'Bb3'`), MIDI (`12..127`), or Hz |
| 1 | `gate` | — | `0..1` | `0` | Sustain envelope target. Set `0` for strike-only drums/plucks/bells |
| 2 | `fm` | `pwm` | `-2..2` | `0` | **`>= 0`**: Self-FM (`0`=sine, `0.6–1.1`=saw/brass, `>1.3`=gritty). **`< 0`**: Analog PWM (`-0.1`=50% square, `-1.4`=25% NES pulse, `-2`=12.5% thin; `vRate>0` with `vDepth=0` auto-sweeps PWM) |
| 3 | `noise` | — | `0..1` | `0` | Oscillator vs. filtered noise blend (also controls noise content of `trig` impulses) |
| 4 | `wgMix` | — | `0..1` | `0` | Waveguide wet/dry mix (`0`=synth/vocal/drum, `0.85–0.95`=string/wind/bow) |
| 5 | `wgFb` | — | `-0.996..0.996` | `0` | Waveguide feedback (quadratic precision near ±1). **Positive** = string/flute/bow. **Negative** = clarinet/reed/didgeridoo (odd harmonics, −1 oct) |
| 6 | `wgDamp` | — | `0..1` | `0` | Waveguide loop lowpass damping (`0.1`=bright metal/harpsichord, `0.4`=warm wood/nylon) |
| 7 | `fm2` | `disp` | `0..1` | `0` | 2-Op FM Bell modulation index (active when `osc2 > 0.5`) |
| 8 | `dry` | — | `0..1` | `0.4` | Dry signal bypassing the 3-band filterbank |
| 9 | `gain` | — | `0..2` | `0.8` | Channel volume. **Set `gain: 0` on `ch-1` for a silent cross-channel FM/Sidechain modulator** |
| 10 | `pan` | — | `-1..1` | `0` | Stereo pan (`-1`=left, `0`=center, `+1`=right) |
| 11 | `atk` | — | `0.001..4.096` s | `0.0278` | Envelope attack time |
| 12 | `rel` | — | `0.001..4.096` s | `0.0278` | Envelope release/decay time (also shapes one-shot `trig` decay when `wgMix = 0`) |
| 13 | `ramp` | — | `0.001..4.096` s | `0.0278` | Parameter & semitone-linear portamento glide time (snaps when silent) |
| 14 | `pDrop` | — | `-45..45` st | `0` | Strike-triggered pitch envelope decaying over ~55ms (`+24` = kick punch, `+36` = laser zap) |
| 15 | `vRate` | — | `0..54` Hz | `0` | LFO / vibrato rate (`14–24 Hz` creates guttural vocal-fry tremor; slow `0.15–0.3 Hz` drives tidal LFO filter sweeps) |
| 16 | `vDepth` | — | `0..12` st | `0` | Pitch vibrato depth in semitones (keep `0` with `vRate > 0` & `fm < 0` for pure LFO PWM sweep) |
| 17–25 | `fb` | — | `3x [f, q, g]` | off | 3 parallel TPT SVF bands: `f` (`0` or `22..11264` Hz), `q` (`1.2..76.8`), `g` (`0..1.6`). Full 91-step resolution |
| 26 | `route` | — | `-1..1` | `0` | Cross-channel routing from `ch - 1`: **`> 0` = Cross-Ch FM**, **`< 0` = Sidechain Duck** |
| 27 | `drive` | `fold`, `crush` | `-1..1` | `0` | **`< 0`**: Sample-hold Bitcrush/Decimate. **`0..0.5`**: `tanh` Overdrive. **`0.5..1`**: West-Coast Sine Wavefolder |
| 28 | `fMod` | — | `-1..1` | `0` | Filterbank cutoff modulation: `> 0` = Env → FB (`+4 oct`), `< 0` = LFO → FB (`±3 oct`) |
| 29 | `osc2` | `sync` | `0..1` | `0` | 2nd oscillator: `0..0.5` = Detuned Unison/Reese; `0.5..1.0` = 2-Op FM Bell Ratio (`1×..8×`) |
| 30 | `lp0` | `hp0`, `fMode` | `-1..1` | `0` | Morphs Band 0 continuously: **`-1` = Resonant Highpass**, **`0` = Bandpass**, **`+1` = Resonant Lowpass** |
| 31 | `fxSend` | `send`, `effectSend` | `0..1` | `1` | Per-channel Effect Send into Global Reverb/Echo tank (set `0` on kick/sub for dry low end) |
| 32 | `revMix` | `reverb`, `reverbMix` | `0..1` | `0.2` | **Global** modulated Householder chorus-hall reverb / echo wet return level |
| 33 | `revSize` | `reverbSize`, `roomSize` | `0..1` | `0.8` | **Global** tank feedback / room decay / echo repeats |
| 34 | `dlyTime` | `delayTime`, `echo` | `0..1` | `0` | **Global** tank delay stretch (`0` = chorus-hall reverb `32–78 ms`, `> 0` = multi-tap stereo echo up to `~0.8s`) |

---

## 3. Authoring Tracks with `createSong()` (Recommended for LLMs)

Always author music, speech, drones, and SFX using `PhysisSynthTools.createSong()` in `synth-tools.js`, then call `.build()` to compile to a **PH6 `"V..."` string** for `synth-micro.js`.

```js
const createSynth = require('./synth-micro.js');
const T = require('./synth-tools.js');

// Tempo-locked 16th-note grid (stepsPerBeat: 4 -> 1/16 note; 6 -> 6/8 jigs; 12 -> triplets)
const s = T.createSong({ bpm: 124, stepsPerBeat: 4 });
s.fx({ reverb: 0.28, reverbSize: 0.82, delayTime: 0.1 }, 0);

const bassRiff = ch => ch.melody('A1 A2 A1 A2 A1 A2 A1 A2 | A1 A2 A1 A2 A1 A2 A1 A2', 1, { staccato: 0.6 });
s.ch(0)
  .patch('bass', { gain: 0.55, drive: 0.25 })
  .repeat(2, c => c.phrase(bassRiff, 0).phrase(bassRiff, -4).phrase(bassRiff, 3).phrase(bassRiff, -2));

// Ch 1: Four-on-the-floor kick (drives Sidechain on Ch 2!)
s.ch(1)
  .patch('kick', { gain: 0.72 })
  .repeat(8, c => c.drum('X...X...X...X...', 1, { pitch: 'A1' }));

// Ch 2: LFO-swept PWM pad auto-sidechained by Ch 1 kick (route: -0.85)
s.ch(2)
  .patch('pwmPad', { route: -0.85, gain: 0.42, pan: -0.3 })
  .repeat(2, c => c.note('A3', 16, { leg: true }).note('F3', 16, { leg: true })
                   .note('C4', 16, { leg: true }).note('G3', 16, { leg: true }))
  .rest(1);

// Ch 3: Bitcrushed snare on 2 & 4 + ghost hit
s.ch(3)
  .patch('snare', { drive: -0.4, gain: 0.6 })
  .repeat(8, c => c.drum('....X.......X..o', 1, { pitch: 'D3' }));

const ph6 = s.build(); // Printable ASCII string ("V...") safe in JS "..." and JSON
const synth = createSynth();
const play = synth.playSequence(ph6, { loop: true }); // ~3.2 KB Brotli live-only runtime
```

### Channel & Song Builder Methods
- **`s.fx({ reverb, reverbSize, delayTime }, atStep)`** *(alias `s.delay`)*: Set or automate global chorus-hall reverb / stereo echo stretch at any step.
- **`s.ch(0..7)`** chainable methods:
  - `.patch(nameOrObj, overrides)`: Load a preset from `T.PATCHES` (or custom object). Keys `gate` and `trig` set the channel's default note gate/trigger.
  - `.set(paramsObj)`: Change any named params (`fb: [[f,q,g], ...]`, `vowel: 'a'`, etc.) at the current step.
  - `.at(step)` / `.wait(steps)`: Jump to an absolute step or advance time without touching gate.
  - `.note(pitch, dur = 1, opts)`: Play a note (`'C4'`, MIDI, or Hz). `opts`: `{ gate, trig, len, leg, set }`.
  - `.rest(dur = 1)`: Close gate (`gate: 0`) and advance `dur` steps.
  - `.hit(vel = 1.0, dur = 1, pitch, extraSet)`: Fire a percussive strike (`trig`) and advance `dur` steps.
  - `.melody(str, stepDur = 1, opts)`: Tracker/MML notation (`C4`, `C4:4`, `-` hold, `.` rest, `C4~` legato, `x`/`X` strike, `|` barlines ignored). `opts`: `{ staccato, leg, gate, trig }`.
  - `.arp(notes, totalSteps, stepDur = 1, opts)`: Cycle through notes for `totalSteps`.
  - `.drum(pattern, stepDur = 1, opts)`: Step grid (`X`=1.35, `x`=1.0, `o`=0.45, `.`=skip). `opts`: `{ pitch, vel, set }`.
  - `.vowel(name, pitch, dur = 1, opts)`: Sing a 3-band formant vowel/fricative from `T.VOWELS`.
  - `.automate(param, fromVal, toVal, totalSteps, stepSize = 1)`: Sweep any param (log-scaled for pitch & filter frequencies, linear for others) without advancing `step`.
  - `.repeat(times, fn)` / `.phrase(fn, transposeSt = 0)`: Unroll repeated or transposed sections so Brotli crushes repeats.
- **`s.build()`**: Compiles to a PH6 `"V..."` string with bar-exact `durTicks` (`max(ch.step)`) for seamless `loop: true` playback.

### Built-In Presets
- **`T.PATCHES`**:
  - Drums: `kick`, `snare`, `hat`
  - Bass: `sub`, `bass`, `reese`, `acid`
  - Keys / Synth / Retro: `lead`, `nesPulse`, `pwmPad`, `pad`, `bell`
  - Acoustic / Physical / Vocal: `pluck`, `flute`, `clarinet`, `bowed`, `brass`, `voice`
- **`T.VOWELS`** (3-band F1–F3): `a`, `e`, `i`, `o`, `u`, `ae`, `uh`, `m`, `sh`, `s`

### Authoring Best Practices
1. **Tempo-lock `tps`**: Use `createSong({ bpm, stepsPerBeat: 4 })` (or `6` for 6/8 jigs, `12` for triplets) for rhythmic music; use `{ tps: 100 }` for SFX or `{ tps: 10 }` for long ambient drones.
2. **Keep multi-channel headroom**: For 4–6 simultaneous voices, keep channel `gain` around `0.35–0.65` (drums `0.60–0.80`) so mixes stay dynamic before the master `tanh` limiter.
3. **Silent modulators (`gain: 0`)**: Place a modulator on `ch - 1` with `gain: 0` to drive Cross-Ch FM (`route > 0`) or Sidechain Ducking (`route < 0`) on `ch` without leaking the modulator into the mix.
4. **Seamless BGM loops**: Avoid extra trailing `.rest(1)` on looping BGM bars — `s.build()` encodes exact bar length into `durTicks`, and `synth.playSequence(ph6, { loop: true })` rewinds stream cursors sample-accurately on bar boundaries while preserving reverb and release tails.

---

## 4. PH6 Stream Format Specification

- **Alphabet**: Printable ASCII Base-91 (`0..56` → `#..[`, `57..90` → `]..~`, skipping `\` `92`). Channel separator is `!` (`33`). Raw-safe inside double-quoted JS strings (`"..."`) and JSON.
- **Header (5 chars)**: `V` + `tps10` (2 base-91 chars LE, `tps = tps10 / 10`) + `durTicks` (2 base-91 chars LE, up to `8,280` ticks).
- **Body**: Contiguous per-channel opcode streams separated by `!`:
  - `0..23`: wait `1..24` ticks (1 char)
  - `24` + `v`: wait `25..115` ticks (2 chars)
  - `25`: gate off (1 char)
  - `26` + `v`: one-shot strike `v / 45` (2 chars)
  - `27` + `v`: set auto-strike `chTrig = v / 45` (2 chars)
  - `28` + `v`: absolute MIDI pitch `v + 16` (`E0..A#7`, 2 chars)
  - `29` + `v`: set gate & `chGate = v / 90` (2 chars)
  - `30..62` + `v`: **contiguous params `2..34`** (`pid = op - 28`, 2 chars — bipolar bitmask `0x5C004424` for `j < 32` decodes `v / 45 - 1`, all others decode `v / 90`)
  - `63..90`: **1-char delta note** (`op - 77` = `-14..+13` semitones, applies `chGate` & `chTrig`)

---

## 5. Runtime Playback (Single-File Live Game Integration)

Only **`synth-micro.js`** and your `"V..."` strings are needed in your game — no `synth-tools.js`, no pre-rendering the full song, and no Web Audio boilerplate. All playback streams live via `ScriptProcessorNode` in 128-sample control sub-blocks:

```js
// 1. Create a closure-based synth instance (lazy-initializes AudioContext on first play/push)
const synth = createSynth({ master: 0.85 });

// 2. Start live streaming playback (does NOT pre-render the whole song)
const play = synth.playSequence(BGM_PH6, { loop: true });

// 3. Listen for live tuples (both PH6-decoded events and pushed tuples)
const off = play.on(tuple => {
  const [time, ch, trig, ...pairs] = tuple;
  // Sync visuals, beats, or UI to live synth events
});

// 4. Push live interactive tuples (e.g. SFX / dynamic notes on top of BGM)
play.push([0, 7, 1.0, 0, 880, 1, 0.8]);

// 5. Stop playback (releases gates & unsubscribes handle listeners)
play.stop();
```

### `createSynth(opts)`
Options (`opts`):
- `ctx`: optional custom `AudioContext` (otherwise lazily creates and auto-resumes one)
- `destination`: optional `AudioNode` destination (default `ctx.destination`)
- `master`: DSP master drive into the `tanh` limiter (`number`, default `0.85`)
- `sampleRate`: fallback sample rate when running `synth.render(L, R)` headlessly without an `AudioContext` (default `48000`)
- `onMeter`: optional callback receiving per-channel peak levels `[ch0..ch7]`

Returned synth instance:
- `playSequence(ph6, opts)` → starts live streaming playback and returns a playback handle `{ stop, push, on }`:
  - `opts.loop`: sample-accurate gapless looping preserving reverb & release tails (`boolean`, default `false`)
  - `opts.master`: optional master gain override (`number`)
  - `opts.reset`: reset channel/reverb state before starting (`boolean`, default `true`)
  - `handle.stop()`: stops the sequence (if still active), releases gates, and unsubscribes all listeners registered on this handle
  - `handle.push(evOrBatch)`: pushes a live tuple `[t, ch, trig, pid, val, ...]` (or array of tuples); pitch param `0` is in Hz
  - `handle.on(fn)`: registers a tuple listener and returns an unsubscribe function
- `push(evOrBatch)` / `on(fn)` / `stop()` / `reset()`: instance-level live controls
- `cfg({ master, muteMask })`: update master gain or 8-bit channel mute bitmask live
- `render(outL, outR)`: single live DSP block renderer (also callable directly for headless testing or custom audio sinks)
- `ready()`: resumes/initializes the `AudioContext` and `ScriptProcessorNode`
- `ctx`, `node`: read-only getters for the active `AudioContext` and `ScriptProcessorNode`

### Authoring & Codec Utilities (`synth-tools.js`)
- `PhysisSynthTools.createSong(opts)` → fluent PH6 song builder
- `PhysisSynthTools.decodeDeltaStream(ph6)` → raw tuples `[[t, ch, trig, pid, val, ...], ...]`
- `PhysisSynthTools.encodeDeltaStream(tuples, { tps, durTicks })` → PH6 `"V..."` string
