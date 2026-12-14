// PHYSIS-8 Tools (PH6) — PH6 Unrolled Delta Stream Codec & LLM Composition Toolkit
// Authoring/build-time toolkit paired with synth-micro.js (all live DSP & playback lives in synth-micro.js).
(function (root) {
  'use strict';

  const NP = 32, FB0 = 17, NB = 3;
  // Natural parameter defaults (0..31/ch + 32..34 global FX) matching synth-micro.js D[] & fx[] exactly:
  // 0:pitch(Hz) 1:gate 2:fm(-2..2) 3:noise 4:wgMix(0+wgFb!=0=Modal: >0 lin, <0 coupled) 5:wgFb(-0.996..0.996) 6:wgDamp 7:fm2(0..1)
  // 8:dry 9:gain(0..2) 10:pan(-1..1) 11:atk(s) 12:rel(s) 13:ramp(s) 14:pDrop(-45..45st) 15:vRate(0..54Hz) 16:vDepth(0..12st)
  // 17..25: 3x filterbank [f(Hz), q(1.2..76.8), g(0..1.6)]
  // 26:route(-1..1: >0 FM, <0 Sidechain) 27:drive(0..1) 28:fMod(-1..1) 29:osc2(0..0.5 unison, 0.5..1 FM2 ratio)
  // 30:lp0(0..1) 31:fxSend(0..1) | Global FX: 32:revMix(0..1) 33:revSize(0..1) 34:dlyTime(0..1)
  const DEF_T = +(1e-3 * 2 ** (0.4 * 12)).toFixed(4); // 0.0278s (exact 36/90)
  const DEFAULTS = new Float32Array([
    220, 0, 0, 0, 0, 0, 0, 0, 0.4, 0.8, 0, DEF_T, DEF_T, DEF_T, 0, 0, 0,
    0, 1.2, 0, 0, 1.2, 0, 0, 1.2, 0,
    0, 0, 0, 0, 0, 1
  ]);
  const FX_DEFAULTS = new Float32Array([0.2, 0.8, 0]);

  const PARAM_IDS = {
    pitch: 0, gate: 1, fm: 2, pwm: 2, noise: 3, wgMix: 4, wgFb: 5, wgDamp: 6,
    fm2: 7, disp: 7, dry: 8, gain: 9, pan: 10, atk: 11, rel: 12, ramp: 13,
    pDrop: 14, vRate: 15, vDepth: 16, route: 26, drive: 27, fold: 27, crush: 27,
    fMod: 28, osc2: 29, sync: 29, lp0: 30, hp0: 30, fMode: 30, fxSend: 31, send: 31, effectSend: 31,
    revMix: 32, reverbMix: 32, reverb: 32,
    revSize: 33, roomSize: 33, reverbSize: 33,
    dlyTime: 34, delayTime: 34, echo: 34
  };

  const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
  const e91 = v => { v = clamp(Math.round(v), 0, 90); return String.fromCharCode(v + (v > 56 ? 36 : 35)); };
  const d91 = (s, i) => { const c = s.charCodeAt(i) - 35; return c > 56 ? c - 1 : c; };

  const NOTE_MAP = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
  function noteToMidi(n) {
    if (typeof n === 'number') return n;
    const m = /^([a-gA-G])([#b]?)(-?\d+)$/.exec(String(n).trim());
    if (!m) throw new Error('Invalid note: ' + n);
    const semi = NOTE_MAP[m[1].toLowerCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
    return (parseInt(m[3], 10) + 1) * 12 + semi;
  }
  const midiToHz = m => 440 * 2 ** ((m - 69) / 12);
  const hzToMidi = h => 69 + 12 * Math.log2(Math.max(10, h) / 440);
  const toHz = n => typeof n === 'string' ? midiToHz(noteToMidi(n)) : (n <= 127 && n >= 12 ? midiToHz(n) : +n);

  // Quantizers matching synth-micro.js PH6 contiguous decoder exactly (bipolar mask 0x5C004424)
  function encVal(pid, v) {
    if (pid === 2) return clamp(Math.round((v * 0.5 + 1) * 45), 0, 90);
    if (pid === 9) return clamp(Math.round(v * 45), 0, 90);
    if (pid === 5) {
      const a = 1 - Math.sqrt(1 - Math.min(0.996, Math.abs(v)) / 0.996);
      return clamp(Math.round((v < 0 ? 1 - a : 1 + a) * 45), 0, 90);
    }
    if (pid === 10 || pid === 26 || pid === 27 || pid === 28 || pid === 30) return clamp(Math.round((v + 1) * 45), 0, 90);
    if (pid >= 11 && pid <= 13) return clamp(Math.round(Math.log2(clamp(v, 0.001, 4.096) / 0.001) * 7.5), 0, 90);
    if (pid === 14) return clamp(Math.round(v + 45), 0, 90);
    if (pid === 15) return clamp(Math.round(v / 0.6), 0, 90);
    if (pid === 16) return clamp(Math.round(v * 7.5), 0, 90);
    if (pid >= FB0 && pid < FB0 + NB * 3) {
      const sub = (pid - FB0) % 3;
      if (sub === 0) return v <= 0 ? 0 : clamp(Math.round(Math.log2(Math.max(22, v) / 22) * 10), 1, 90);
      if (sub === 1) return clamp(Math.round(Math.log2(Math.max(1.2, v) / 1.2) * 15), 0, 90);
      return clamp(Math.round(v / 1.6 * 90), 0, 90);
    }
    return clamp(Math.round(v * 90), 0, 90);
  }

  function decVal(pid, v) {
    const u = v / 90, b = v / 45 - 1;
    if (pid === 2) return +(b * 2).toFixed(3);
    if (pid === 9) return +(u * 2).toFixed(3);
    if (pid === 5) { const a = Math.abs(b); return +((b < 0 ? -1 : 1) * a * (2 - a) * 0.996).toFixed(4); }
    if (pid === 10 || pid === 26 || pid === 27 || pid === 28 || pid === 30) return +b.toFixed(3);
    if (pid >= 11 && pid <= 13) return +(1e-3 * 2 ** (u * 12)).toFixed(4);
    if (pid === 14) return +(b * 45).toFixed(1);
    if (pid === 15) return +(u * 54).toFixed(2);
    if (pid === 16) return +(u * 12).toFixed(3);
    if (pid >= FB0 && pid < FB0 + NB * 3) {
      const sub = (pid - FB0) % 3;
      if (sub === 0) return v ? +(22 * 2 ** (u * 9)).toFixed(1) : 0;
      if (sub === 1) return +(1.2 * 2 ** (u * 6)).toFixed(2);
      return +(u * 1.6).toFixed(3);
    }
    return +u.toFixed(3);
  }

  // Reusable 3-band vowel & consonant formants [f, q, g] (F1-F3)
  const VOWELS = {
    a: [[730, 8, 1.2], [1090, 10, 0.9], [2440, 14, 0.45]],
    e: [[530, 8, 1.1], [1840, 12, 0.9], [2480, 14, 0.45]],
    i: [[270, 9, 1.2], [2290, 14, 0.8], [3010, 16, 0.45]],
    o: [[570, 8, 1.2], [840, 10, 0.9], [2410, 14, 0.35]],
    u: [[300, 9, 1.2], [870, 10, 0.8], [2240, 14, 0.35]],
    ae: [[660, 8, 1.1], [1720, 11, 0.9], [2410, 14, 0.45]],
    uh: [[520, 7, 1.1], [1190, 9, 0.8], [2390, 14, 0.35]],
    m: [[250, 8, 1.1], [1100, 12, 0.3], [2200, 14, 0.2]],
    sh: [[2400, 5, 0.7], [3800, 6, 0.6], [5200, 8, 0.4]],
    s: [[4800, 6, 0.5], [6800, 7, 0.6], [8500, 8, 0.3]]
  };

  // Starter physical-modeling & modular instrument patches (3-band filterbank)
  const PATCHES = {
    kick: { fm: 0.25, noise: 0.06, wgMix: 0, dry: 0.85, gain: 0.95, atk: 0.002, rel: 0.105, ramp: 0.004, pDrop: 24, lp0: 1, fxSend: 0, fb: [[110, 1.5, 1.1], [0, 1.2, 0], [0, 1.2, 0]] },
    snare: { fm: 0.45, noise: 0.74, wgMix: 0, dry: 0.15, gain: 0.82, drive: 0.15, atk: 0.002, rel: 0.095, ramp: 0.004, pDrop: 12, fxSend: 0.38, fb: [[200, 3.5, 1.0], [1500, 2.0, 0.95], [4400, 2.2, 1.0]] },
    hat: { fm: 1.4, noise: 0.95, wgMix: 0, dry: 0.04, gain: 0.62, atk: 0.001, rel: 0.055, ramp: 0.003, fxSend: 0.22, fb: [[5600, 3.5, 0.8], [8200, 4.0, 0.9], [0, 1.2, 0]] },
    sub: { fm: 0.1, noise: 0, wgMix: 0, dry: 0.9, gain: 1.0, atk: 0.008, rel: 0.12, ramp: 0.015, lp0: 1, fxSend: 0, fb: [[180, 1.5, 0.8], [0, 1.2, 0], [0, 1.2, 0]] },
    bass: { fm: 0.95, noise: 0.02, wgMix: 0, dry: 0.2, gain: 0.95, atk: 0.006, rel: 0.1, ramp: 0.012, fMod: 0.45, lp0: 1, fxSend: 0.06, fb: [[280, 4, 1.2], [900, 5, 0.4], [0, 1.2, 0]] },
    reese: { fm: 1.1, noise: 0.02, wgMix: 0, dry: 0.1, gain: 0.95, osc2: 0.28, drive: 0.35, fMod: -0.35, vRate: 1.8, lp0: 1, fxSend: 0.08, atk: 0.02, rel: 0.18, ramp: 0.03, fb: [[420, 6, 1.2], [1100, 8, 0.6], [0, 1.2, 0]] },
    acid: { fm: 1.15, noise: 0, wgMix: 0, dry: 0.05, gain: 0.9, drive: 0.38, fMod: 0.72, lp0: 1, fxSend: 0.22, atk: 0.004, rel: 0.09, ramp: 0.02, fb: [[240, 16, 1.2], [0, 1.2, 0], [0, 1.2, 0]] },
    lead: { fm: 0.85, noise: 0.03, wgMix: 0, dry: 0.35, gain: 0.75, osc2: 0.15, vRate: 5.5, vDepth: 0.25, atk: 0.01, rel: 0.14, ramp: 0.012, lp0: 1, fxSend: 0.7, fb: [[1800, 3, 1.0], [3200, 5, 0.4], [0, 1.2, 0]] },
    nesPulse: { fm: -1.4, noise: 0, wgMix: 0, dry: 0.55, gain: 0.65, atk: 0.002, rel: 0.05, ramp: 0.004, lp0: 1, fxSend: 0.15, fb: [[3600, 1.5, 0.6], [0, 1.2, 0], [0, 1.2, 0]] },
    pwmPad: { fm: -0.9, noise: 0.02, wgMix: 0, dry: 0.15, gain: 0.55, osc2: 0.26, vRate: 1.2, vDepth: 0, atk: 0.28, rel: 0.6, ramp: 0.04, lp0: 1, fxSend: 0.95, fb: [[1100, 2.5, 1.1], [2400, 4, 0.4], [0, 1.2, 0]] },
    pad: { fm: 0.55, noise: 0.04, wgMix: 0, dry: 0.25, gain: 0.6, osc2: 0.32, atk: 0.25, rel: 0.55, ramp: 0.04, lp0: 1, fxSend: 0.95, fb: [[950, 2.5, 1.0], [2200, 5, 0.4], [0, 1.2, 0]] },
    pluck: { fm: 0.28, noise: 0.88, wgMix: 0.94, wgFb: 0.985, wgDamp: 0.28, dry: 0.65, gain: 1.1, atk: 0.003, rel: 0.08, ramp: 0.005, fxSend: 0.65, fb: [[900, 2.5, 0.8], [2400, 4, 0.5], [0, 1.2, 0]] },
    bell: { fm: 0.08, noise: 0.03, wgMix: 0, fm2: 0.32, osc2: 0.68, dry: 0.72, gain: 0.75, atk: 0.002, rel: 0.55, ramp: 0.005, fxSend: 0.85, fb: [[1800, 3, 0.5], [4600, 4, 0.4], [0, 1.2, 0]] },
    flute: { fm: 0.25, noise: 0.22, wgMix: 0.82, wgFb: 0.95, wgDamp: 0.32, dry: 0.4, gain: 0.8, vRate: 5.2, vDepth: 0.25, atk: 0.045, rel: 0.14, ramp: 0.015, fxSend: 0.8, fb: [[900, 3, 0.8], [2200, 5, 0.4], [0, 1.2, 0]] },
    clarinet: { fm: 0.55, noise: 0.12, wgMix: 0.86, wgFb: -0.94, wgDamp: 0.38, dry: 0.3, gain: 0.85, vRate: 5, vDepth: 0.18, atk: 0.03, rel: 0.12, ramp: 0.012, fxSend: 0.75, fb: [[800, 4, 0.9], [2100, 6, 0.5], [0, 1.2, 0]] },
    bowed: { fm: 1.25, noise: 0.14, wgMix: 0.88, wgFb: 0.96, wgDamp: 0.36, dry: 0.25, gain: 0.85, vRate: 5.5, vDepth: 0.22, atk: 0.12, rel: 0.25, ramp: 0.02, fxSend: 0.85, fb: [[420, 4, 1.0], [1150, 6, 0.6], [2600, 8, 0.4]] },
    brass: { fm: 1.05, noise: 0.04, wgMix: 0.35, wgFb: 0.85, wgDamp: 0.28, dry: 0.25, gain: 0.85, fMod: 0.4, lp0: 1, fxSend: 0.65, atk: 0.035, rel: 0.12, ramp: 0.012, fb: [[900, 3, 1.1], [2200, 5, 0.5], [0, 1.2, 0]] },
    voice: { fm: 0.82, noise: 0.08, wgMix: 0, dry: 0.05, gain: 0.95, vRate: 5.4, vDepth: 0.25, atk: 0.04, rel: 0.14, ramp: 0.025, fxSend: 0.85, fb: VOWELS.a },
    handpan: { fm: 0.06, noise: 0.28, wgMix: 0, wgFb: 0.986, wgDamp: 0.42, drive: 0, dry: 0.03, gain: 0.30, atk: 0.002, rel: 0.14, ramp: 0.002, fxSend: 0.58, gate: 0, fb: [[176, 6.8, 1.00], [352, 5.4, 0.58], [528, 4.2, 0.30]] },
    steelpan: { fm: 0.01, noise: 0.14, wgMix: 0, wgFb: -0.974, wgDamp: 0.22, drive: 0.022, dry: 0.02, gain: 0.48, atk: 0.002, rel: 0.12, ramp: 0.002, fxSend: 0.36, gate: 0, fb: [[176, 7.0, 1.10], [352, 6.2, 1.24], [704, 5.8, 1.56]] },
    steelpanPing: { fm: 0, noise: 0.18, wgMix: 0, wgFb: 0.86, wgDamp: 0.30, drive: 0, dry: 0.01, gain: 0.30, atk: 0.001, rel: 0.06, ramp: 0.001, fxSend: 0.28, gate: 0, fb: [[433, 2.2, 0.82], [929, 2.8, 0.56], [1408, 2.4, 0.34]] },
    steelpanBass: { fm: 0.06, noise: 0.18, wgMix: 0, wgFb: 0.972, wgDamp: 0.44, drive: 0, dry: 0.03, gain: 0.30, atk: 0.002, rel: 0.14, ramp: 0.002, fxSend: 0.22, gate: 0, fb: [[176, 6.4, 1.15], [352, 5.6, 0.80], [528, 4.2, 0.34]] },
    marimba: { fm: 0.08, noise: 0.14, wgMix: 0, wgFb: 0.935, wgDamp: 0.55, drive: 0, dry: 0.02, gain: 0.24, atk: 0.002, rel: 0.10, ramp: 0.002, fxSend: 0.35, gate: 0, fb: [[176, 6.8, 1.15], [704, 4.2, 0.55], [1760, 2.8, 0.18]] },
    xylophone: { fm: 0, noise: 0.18, wgMix: 0, wgFb: 0.905, wgDamp: 0.42, drive: 0, dry: 0.02, gain: 0.46, atk: 0.001, rel: 0.08, ramp: 0.002, fxSend: 0.30, gate: 0, fb: [[176, 6.5, 1.05], [528, 5.2, 0.72], [1056, 3.6, 0.30]] },
    vibraphone: { fm: 0.09, noise: 0.10, wgMix: 0, wgFb: 0.990, wgDamp: 0.35, drive: 0, dry: 0.02, gain: 0.22, atk: 0.002, rel: 0.16, ramp: 0.002, fxSend: 0.52, gate: 0, fb: [[176, 7.0, 1.10], [704, 5.4, 0.48], [1620, 3.6, 0.16]] },
    glockenspiel: { fm: 0, noise: 0.14, wgMix: 0, wgFb: 0.986, wgDamp: 0.25, drive: 0, dry: 0.01, gain: 0.56, atk: 0.001, rel: 0.12, ramp: 0.002, fxSend: 0.58, gate: 0, fb: [[176, 7.2, 1.05], [486, 5.8, 0.62], [950, 4.2, 0.30]] },
    kalimba: { fm: 0.01, noise: 0.20, wgMix: 0, wgFb: 0.960, wgDamp: 0.48, drive: 0, dry: 0.02, gain: 0.44, atk: 0.001, rel: 0.10, ramp: 0.002, fxSend: 0.42, gate: 0, fb: [[176, 6.8, 1.15], [1104, 4.6, 0.42], [3080, 3.2, 0.18]] },
    tubularBell: { fm: 0.03, noise: 0.16, wgMix: 0, wgFb: 0.994, wgDamp: 0.28, drive: 0, dry: 0.02, gain: 0.30, atk: 0.002, rel: 0.18, ramp: 0.002, fxSend: 0.65, gate: 0, fb: [[176, 7.4, 1.05], [486, 6.4, 0.75], [950, 5.2, 0.48]] },
    singingBowl: { fm: 0.12, noise: 0.16, wgMix: 0, wgFb: 0.996, wgDamp: 0.18, drive: 0, dry: 0.01, gain: 0.18, atk: 0.004, rel: 0.22, ramp: 0.004, fxSend: 0.75, gate: 0, fb: [[176, 7.6, 1.00], [486, 6.8, 0.68], [950, 5.6, 0.36]] },
    timpani: { fm: 0.12, noise: 0.18, wgMix: 0, wgFb: 0.988, wgDamp: 0.52, drive: 0, fMod: 0.044, dry: 0.03, gain: 0.14, atk: 0.002, rel: 0.14, ramp: 0.003, fxSend: 0.48, gate: 0, fb: [[176, 7.4, 1.25], [264, 5.4, 0.68], [348, 4.4, 0.42]] },
    timpaniMallet: { fm: 0.18, noise: 0.84, wgMix: 0, wgFb: 0, drive: 0.045, fMod: 0.48, lp0: 1, pDrop: 2, dry: 0.02, gain: 0.52, atk: 0.002, rel: 0.048, ramp: 0.002, fxSend: 0.36, gate: 0, fb: [[160, 2.8, 1.15], [0, 1.2, 0], [0, 1.2, 0]] },
    tabla: { fm: 0.02, noise: 0.22, wgMix: 0, wgFb: 0.935, wgDamp: 0.35, drive: 0, dry: 0.03, gain: 0.36, atk: 0.001, rel: 0.10, ramp: 0.002, fxSend: 0.30, gate: 0, fb: [[176, 6.4, 1.15], [280, 5.4, 0.78], [377, 4.2, 0.42]] },
    gong: { fm: 0, noise: 0.12, wgMix: 0, wgFb: -0.996, wgDamp: 0.14, fm2: 0.68, osc2: 0.678, drive: 0, fMod: -0.02, pDrop: 3, vRate: 0.6, vDepth: 0.13, dry: 0.95, gain: 0.34, atk: 0.020, rel: 3.10, ramp: 0.010, fxSend: 0.68, gate: 0.70, trig: 0.96, fb: [[280, 7.2, 0.72], [560, 6.4, 0.96], [1120, 5.8, 1.24]] },
    sitar: { fm: 0.38, noise: 0.64, wgMix: 0.93, wgFb: 0.996, wgDamp: 0.03, drive: 0.12, fMod: 0.10, dry: 0.13, gain: 0.82, atk: 0.001, rel: 0.016, ramp: 0.030, fxSend: 0.50, gate: 0, trig: 0.36, fb: [[880, 6.6, 1.32], [2500, 8.4, 1.30], [4900, 6.2, 0.90]] },
    chikari: { fm: 0.14, noise: 0.74, wgMix: 0.95, wgFb: 0.996, wgDamp: 0.02, drive: 0.05, dry: 0.12, gain: 0.40, atk: 0.002, rel: 0.10, ramp: 0.002, fxSend: 0.58, gate: 0, trig: 0.52, fb: [[1150, 6.0, 1.20], [2900, 8.0, 1.30], [5600, 6.0, 0.90]] }
  };

  function expandParams(obj) {
    const pairs = [];
    if (!obj) return pairs;
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'fb' && Array.isArray(v)) {
        for (let b = 0; b < NB && b < v.length; b++) {
          const band = v[b];
          if (band) pairs.push([FB0 + b * 3, band[0], FB0 + b * 3 + 1, band[1], FB0 + b * 3 + 2, band[2]]);
        }
      } else if (k === 'vowel' && VOWELS[v]) {
        const fb = VOWELS[v];
        for (let b = 0; b < NB; b++) pairs.push([FB0 + b * 3, fb[b][0], FB0 + b * 3 + 1, fb[b][1], FB0 + b * 3 + 2, fb[b][2]]);
      } else if (PARAM_IDS[k] !== undefined) {
        pairs.push([PARAM_IDS[k], k === 'pitch' ? toHz(v) : +v]);
      }
    }
    return pairs.flat();
  }

  // Encode raw tuples [[t, ch, trig, pid, val, ...], ...] -> PH6 Unrolled Delta Stream ("V...")
  function encodeDeltaStream(input, opts = {}) {
    if (typeof input === 'string' && input.trim()[0] === 'V') return input.trim();
    const tuples = parseSequence(input);
    const tps = opts.tps || 100;
    const tps10 = clamp(Math.round(tps * 10), 1, 8280);
    const effTps = tps10 / 10;

    const byCh = Array.from({ length: 8 }, () => []);
    let maxTick = opts.durTicks || 0;
    for (let i = 0; i < tuples.length; i++) {
      const ev = tuples[i], ch = clamp(ev[1] | 0, 0, 7);
      const tk = Math.max(0, Math.round((ev[0] || 0) * effTps));
      if (tk > maxTick) maxTick = tk;
      byCh[ch].push({ tk, ev });
    }

    const emitWait = (out, dt) => {
      while (dt > 0) {
        if (dt <= 24) { out.push(e91(dt - 1)); dt = 0; }
        else { const w = Math.min(115, dt); out.push(e91(24), e91(w - 25)); dt -= w; }
      }
    };

    // Track global FX state across channel 0 (or first emitting channel)
    const lastFx = [encVal(32, FX_DEFAULTS[0]), encVal(33, FX_DEFAULTS[1]), encVal(34, FX_DEFAULTS[2])];

    const chStrings = byCh.map(list => {
      if (!list.length) return '';
      const merged = [];
      for (const item of list) {
        const prev = merged[merged.length - 1];
        if (prev && prev.tk === item.tk) {
          if (item.ev[2] > 0) prev.trig = item.ev[2];
          for (let i = 3; i < item.ev.length; i += 2) prev.map.set(item.ev[i] | 0, +item.ev[i + 1]);
        } else {
          const map = new Map();
          for (let i = 3; i < item.ev.length; i += 2) map.set(item.ev[i] | 0, +item.ev[i + 1]);
          merged.push({ tk: item.tk, trig: item.ev[2] > 0 ? item.ev[2] : 0, map });
        }
      }

      const out = [];
      const lastP = new Int16Array(NP);
      for (let pid = 2; pid < NP; pid++) lastP[pid] = encVal(pid, DEFAULTS[pid]);

      let curTk = 0, curMidi = 57, chGate = 0.8, curGate = 0, chTrig = 0;

      for (const m of merged) {
        const dt = m.tk - curTk;
        if (dt > 0) { emitWait(out, dt); curTk = m.tk; }

        // 1. Emit contiguous params 2..34 (2 chars each!)
        for (const [pid, val] of m.map) {
          if (pid >= 2 && pid < NP) {
            const q = encVal(pid, val);
            if (q !== lastP[pid]) { lastP[pid] = q; out.push(e91(pid + 28), e91(q)); }
          } else if (pid >= NP && pid < NP + 3) {
            const q = encVal(pid, val);
            if (q !== lastFx[pid - NP]) { lastFx[pid - NP] = q; out.push(e91(pid + 28), e91(q)); }
          }
        }

        // 2. Pitch + Gate + Trig fusion (maximizes 1-char Delta Note ops 63..90 = -14..+13 st!)
        const hasP = m.map.has(0), hasG = m.map.has(1), hasT = m.trig > 0;
        const tgtMidi = hasP ? Math.round(hzToMidi(m.map.get(0))) : curMidi;
        const tgtG = hasG ? m.map.get(1) : null;
        const qG = hasG ? clamp(Math.round(tgtG * 90), 0, 90) : -1;
        const qT = hasT ? clamp(Math.round(m.trig * 45), 1, 90) : 0;

        if (!hasP && !hasT && hasG && qG === 0) {
          if (curGate > 0) { out.push(e91(25)); curGate = 0; }
          continue;
        }

        const semi = tgtMidi - curMidi;
        const inDeltaRange = semi >= -14 && semi <= 13;
        const wantNote = (hasP && ((hasG && qG > 0) || hasT || (!hasG && curGate > 0)))
          || (!hasP && hasT && qT === Math.round(chTrig * 45) && (!hasG || (qG > 0 && qG === Math.round(chGate * 90))));

        if (wantNote) {
          if (hasG && qG > 0 && Math.abs(qG / 90 - chGate) > 1e-4) {
            out.push(e91(29), e91(qG)); chGate = curGate = qG / 90;
          } else if (hasG && qG === 0 && chGate > 0) {
            out.push(e91(29), e91(0)); chGate = curGate = 0;
          } else if (!hasG && hasT && curGate === 0 && chGate > 0) {
            out.push(e91(29), e91(0)); chGate = 0;
          }
          if (hasT && Math.abs(qT / 45 - chTrig) > 1e-4) {
            out.push(e91(27), e91(qT)); chTrig = qT / 45;
          } else if (!hasT && chTrig > 0) {
            out.push(e91(27), e91(0)); chTrig = 0;
          }

          if (inDeltaRange) {
            out.push(e91(77 + semi));
            curMidi += semi;
            if (chGate > 0) curGate = chGate;
            continue;
          }
          const av = clamp(tgtMidi - 16, 0, 90);
          out.push(e91(28), e91(av), e91(77));
          curMidi = av + 16;
          if (chGate > 0) curGate = chGate;
          continue;
        }

        if (hasP) {
          const av = clamp(tgtMidi - 16, 0, 90);
          if (av + 16 !== curMidi) { out.push(e91(28), e91(av)); curMidi = av + 16; }
        }
        if (hasG) {
          if (qG === 0) { out.push(e91(25)); curGate = 0; }
          else { out.push(e91(29), e91(qG)); chGate = curGate = qG / 90; }
        }
        if (hasT) out.push(e91(26), e91(qT));
      }

      return out.join('');
    });

    while (chStrings.length > 1 && chStrings[chStrings.length - 1] === '') chStrings.pop();
    const durTk = clamp(Math.round(maxTick), 0, 8280);
    return 'V' + e91(tps10 % 91) + e91((tps10 / 91) | 0) + e91(durTk % 91) + e91((durTk / 91) | 0) + chStrings.join('!');
  }

  // Decode PH6 Unrolled Delta Stream ("V...") -> sorted raw tuple array [[t, ch, trig, pid, val, ...], ...]
  function decodeDeltaStream(str) {
    const s = String(str || '').trim();
    if (!s || s[0] !== 'V' || s.length < 5) throw new Error('Invalid PH6 delta stream');
    const tps = (d91(s, 1) + d91(s, 2) * 91) / 10 || 100;
    const chStrs = s.slice(5).split('!');
    const tuples = [];

    for (let ci = 0; ci < chStrs.length && ci < 8; ci++) {
      const cs = chStrs[ci];
      let k = 0, tick = 0, midi = 57, chGate = 0.8, chTrig = 0, curEv = null;
      const flush = () => { if (curEv && (curEv.length > 3 || curEv[2] > 0)) tuples.push(curEv); curEv = null; };
      const ensure = () => {
        const t = +(tick / tps).toFixed(4);
        if (!curEv || curEv[0] !== t) { flush(); curEv = [t, ci, 0]; }
        return curEv;
      };
      while (k < cs.length) {
        const op = d91(cs, k++);
        if (op < 24) { flush(); tick += op + 1; }
        else if (op === 24) { flush(); tick += 25 + d91(cs, k++); }
        else if (op === 25) { ensure().push(1, 0); }
        else if (op > 62) {
          midi += op - 77;
          const ev = ensure();
          ev.push(0, +midiToHz(midi).toFixed(2));
          if (chGate > 0) ev.push(1, +chGate.toFixed(3));
          if (chTrig > 0) ev[2] = +chTrig.toFixed(3);
        } else {
          const v = d91(cs, k++);
          if (op === 26) ensure()[2] = +(v / 45).toFixed(3);
          else if (op === 27) chTrig = v / 45;
          else if (op === 28) { midi = v + 16; ensure().push(0, +midiToHz(midi).toFixed(2)); }
          else if (op === 29) { chGate = v / 90; ensure().push(1, +chGate.toFixed(3)); }
          else { const pid = op - 28; ensure().push(pid, decVal(pid, v)); }
        }
      }
      flush();
    }
    return tuples.sort((a, b) => a[0] - b[0]);
  }

  // Parse either PH6 delta stream ("V...") OR JSON/array raw tuples -> sorted raw tuples
  function parseSequence(input) {
    if (!input) return [];
    if (Array.isArray(input)) return input.slice().sort((a, b) => (a[0] || 0) - (b[0] || 0));
    if (typeof input === 'string') {
      const s = input.trim();
      if (!s) return [];
      if (s[0] === 'V') return decodeDeltaStream(s);
      const tuples = JSON.parse(s);
      if (!Array.isArray(tuples)) throw new Error('Sequence must be a PH6 string or tuple array');
      return tuples.slice().sort((a, b) => (a[0] || 0) - (b[0] || 0));
    }
    throw new Error('Expected PH6 string, tuple array, or JSON string');
  }

  // High-Level LLM Song / Track / SFX Builder -> compiles directly to Brotli-friendly PH6 unrolled delta stream!
  function createSong(opts = {}) {
    const bpm = opts.bpm || 120;
    const stepsPerBeat = opts.stepsPerBeat || 4;
    const tps = opts.tps || +(bpm * stepsPerBeat / 60).toFixed(1);
    const tuples = [];

    function makeChannel(chIdx) {
      let step = 0, transpose = 0, defGate = 0.8, defTrig = 0;

      const emit = (atStep, trig, pairs) => {
        const ev = [atStep / tps, chIdx, trig || 0];
        if (pairs && pairs.length) for (let i = 0; i < pairs.length; i++) ev.push(pairs[i]);
        tuples.push(ev);
      };

      const resolvePitch = p => {
        if (typeof p === 'string') return midiToHz(noteToMidi(p) + transpose);
        if (typeof p === 'number' && p >= 12 && p <= 127 && !opts.hzPitch) return midiToHz(p + transpose);
        return +p * 2 ** (transpose / 12);
      };

      const api = {
        get step() { return step; },
        at(s) { step = s; return api; },
        wait(s) { step += s; return api; },
        set(params) { emit(step, 0, expandParams(params)); return api; },
        patch(nameOrObj, overrides) {
          const base = typeof nameOrObj === 'string' ? PATCHES[nameOrObj] : nameOrObj;
          if (!base) throw new Error('Unknown patch: ' + nameOrObj);
          const merged = Object.assign({}, base, overrides || {});
          if (merged.gate !== undefined) defGate = merged.gate;
          if (merged.trig !== undefined) { defTrig = merged.trig; delete merged.trig; }
          emit(step, 0, expandParams(merged));
          return api;
        },
        note(pitch, dur = 1, nOpts = {}) {
          const g = nOpts.gate !== undefined ? nOpts.gate : defGate;
          const tr = nOpts.trig !== undefined ? nOpts.trig : defTrig;
          const pairs = [0, resolvePitch(pitch)];
          if (g !== null) pairs.push(1, g);
          if (nOpts.set) pairs.push(...expandParams(nOpts.set));
          emit(step, tr, pairs);
          if (!nOpts.leg && g > 0) {
            const offStep = step + (nOpts.len !== undefined ? nOpts.len : Math.max(0.5, dur - (dur > 1 ? 0.25 : 0)));
            if (offStep < step + dur) emit(Math.round(offStep), 0, [1, 0]);
          }
          step += dur;
          return api;
        },
        rest(dur = 1) { emit(step, 0, [1, 0]); step += dur; return api; },
        hit(vel = 1.0, dur = 1, pitch, extra) {
          const pairs = [];
          if (pitch !== undefined) pairs.push(0, resolvePitch(pitch));
          if (extra) pairs.push(...expandParams(extra));
          emit(step, vel, pairs);
          step += dur;
          return api;
        },
        melody(str, stepDur = 1, mOpts = {}) {
          const tokens = String(str).replace(/\|/g, ' ').trim().split(/\s+/).filter(Boolean);
          for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            if (tok === '.') { api.rest(stepDur); continue; }
            if (tok === '-') { step += stepDur; continue; }
            if (tok === 'x' || tok === 'X') { api.hit(tok === 'X' ? 1.35 : 0.95, stepDur); continue; }
            const m = /^([A-Ga-g][#b]?-?\d+)(?::(\d+(?:\.\d+)?))?(~)?$/.exec(tok);
            if (!m) throw new Error('Invalid melody token: ' + tok);
            let dur = (m[2] ? +m[2] : 1) * stepDur;
            let leg = !!m[3] || !!mOpts.leg;
            while (i + 1 < tokens.length && tokens[i + 1] === '-') { dur += stepDur; i++; }
            const pairs = [0, resolvePitch(m[1])];
            const g = mOpts.gate !== undefined ? mOpts.gate : defGate;
            const tr = mOpts.trig !== undefined ? mOpts.trig : defTrig;
            if (g !== null) pairs.push(1, g);
            emit(step, tr, pairs);
            if (!leg && g > 0 && mOpts.staccato) emit(step + Math.max(1, Math.floor(dur * mOpts.staccato)), 0, [1, 0]);
            step += dur;
          }
          return api;
        },
        arp(notes, totalSteps, stepDur = 1, aOpts = {}) {
          const n = Math.floor(totalSteps / stepDur);
          for (let i = 0; i < n; i++) api.note(notes[i % notes.length], stepDur, Object.assign({ leg: true }, aOpts));
          return api;
        },
        drum(pattern, stepDur = 1, dOpts = {}) {
          const chars = String(pattern).replace(/[\s|]/g, '');
          const map = { X: 1.35, x: 1.0, o: 0.45 };
          for (let i = 0; i < chars.length; i++) {
            const v = map[chars[i]];
            if (v) api.hit(v * (dOpts.vel || 1), stepDur, dOpts.pitch, dOpts.set);
            else step += stepDur;
          }
          return api;
        },
        vowel(vName, pitch, dur = 1, vOpts = {}) {
          const fb = VOWELS[vName];
          if (!fb) throw new Error('Unknown vowel: ' + vName);
          const extra = Object.assign({ fb }, vOpts.set || {});
          return api.note(pitch, dur, Object.assign({ leg: true }, vOpts, { set: extra }));
        },
        automate(param, fromVal, toVal, totalSteps, stepSize = 1) {
          const pid = typeof param === 'number' ? param : PARAM_IDS[param];
          if (pid === undefined) throw new Error('Unknown automate param: ' + param);
          const n = Math.max(1, Math.round(totalSteps / stepSize));
          for (let i = 0; i <= n; i++) {
            const frac = i / n;
            const val = pid === 0 || (pid >= FB0 && pid < FB0 + NB * 3 && (pid - FB0) % 3 === 0)
              ? fromVal * (toVal / Math.max(1, fromVal)) ** frac
              : fromVal + (toVal - fromVal) * frac;
            emit(step + i * stepSize, 0, [pid, val]);
          }
          return api;
        },
        repeat(times, fn) {
          for (let i = 0; i < times; i++) fn(api, i);
          return api;
        },
        phrase(fn, transposeSt = 0) {
          const prev = transpose;
          transpose += transposeSt;
          fn(api);
          transpose = prev;
          return api;
        }
      };
      return api;
    }

    const channels = Array.from({ length: 8 }, (_, i) => makeChannel(i));
    const emitFx = (cfg = {}, atStep = 0) => {
      const ev = [atStep / tps, 0, 0];
      if (cfg.reverb !== undefined || cfg.revMix !== undefined) ev.push(32, cfg.reverb ?? cfg.revMix);
      if (cfg.reverbSize !== undefined || cfg.revSize !== undefined || cfg.size !== undefined) ev.push(33, cfg.reverbSize ?? cfg.revSize ?? cfg.size);
      if (cfg.delayTime !== undefined || cfg.dlyTime !== undefined || cfg.echo !== undefined || cfg.time !== undefined) ev.push(34, cfg.delayTime ?? cfg.dlyTime ?? cfg.echo ?? cfg.time);
      if (ev.length > 3) tuples.push(ev);
    };
    const songApi = {
      tps, bpm, stepsPerBeat,
      ch: i => channels[clamp(i | 0, 0, 7)],
      fx: (cfg, atStep = 0) => { emitFx(cfg, atStep); return songApi; },
      delay: (cfg, atStep = 0) => { emitFx(cfg, atStep); return songApi; },
      toTuples: () => tuples.slice().sort((a, b) => a[0] - b[0]),
      build: () => encodeDeltaStream(tuples, { tps, durTicks: Math.max(0, ...channels.map(c => c.step)) })
    };
    return songApi;
  }

  const api = {
    NP, FB0, NB, DEFAULTS, FX_DEFAULTS, PARAM_IDS, VOWELS, PATCHES,
    noteToMidi, midiToHz, hzToMidi,
    encodeDeltaStream, decodeDeltaStream, parseSequence, createSong
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PhysisSynthTools = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
