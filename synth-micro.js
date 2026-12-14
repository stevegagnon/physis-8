// PHYSIS-8 Nano (PH6) — Live-Only Closure Synth (ScriptProcessor, Zero Dependencies)
// Single-file runtime for size-limited web games: decodes PH6 streams ("V...") live in 128-sample
// sub-blocks without pre-rendering the song.
//
// ── Channel Parameter Layout (p[0..31], natural units except p[0] = MIDI semitones) ──
//  0:pitch(MIDI semitones)   1:gate(0..1)            2:fm/pwm(-2..2: >=0 Self-FM, <0 Analog PWM)
//  3:noise(0..1)             4:wgMix(0..1: 0+wgFb!=0 = Modal: >0 lin, <0 coupled) 5:wgFb(-0.996..0.996)
//  6:wgDamp(0..1)            7:fm2(0..1, bell idx)   8:dry(0..1)               9:gain(0..2)
// 10:pan(-1..1)             11:atk(s)               12:rel(s)                 13:ramp(s)
// 14:pDrop(-45..45 st)      15:vRate(0..54 Hz)      16:vDepth(0..12 st)
// 17..25: 3x parallel TPT SVF bands [f(Hz), q(1.2..76.8), g(0..1.6)]
// 26:route(-1..1: >0 Cross-Ch FM, <0 Sidechain)     27:drive(-1..1: <0 crush, 0..0.5 OD, 0.5..1 fold)
// 28:fMod(-1..1: >0 Env, <0 LFO -> filterbank)      29:osc2(0..0.5 unison, 0.5..1 FM2 ratio 1x..8x)
// 30:lp0/hp0(-1..1: Band 0 HP <-> BP <-> LP)        31:fxSend(0..1)
// Global FX fx[0..2] (params 32..34): 32:revMix(0..1) 33:revSize(0..1) 34:dlyTime(0..1 echo stretch)
//
// ── Per-Channel Voice State Slots (z[0..19]) ──────────────────────────────────
//  0:osc1Ph   1:lfoPh    2:ampEnv   3:pDropEnv 4:impAmp   5:impIdx   6:impLen
//  7:wgWrIdx  8:noiseLp  9:fmFb    10:osc2Ph  11:wgLp    12:envPeak 13:dcState
// 14:strPos  15:curTick 16:cGate   17:cTrig   18:crushHold 19:cMidi
//
// ── Usage ─────────────────────────────────────────────────────────────────────
//   const synth = createSynth({ ctx, master, destination, onMeter });
//   const play = synth.playSequence(ph6, { loop: true });
//   const off = play.on(tuple => ...);
//   play.push([0, 0, 1, 0, 440, 1, 0.85]);
//   play.stop();
function createSynth(o = {}) {
  const { sin, tan, tanh, min, max, log2, PI } = Math, T = 2 * PI, E = 1e-4,
    F = n => new Float32Array(n), C = (v, a, b) => min(b, max(a, v)),
    // Decode 1 printable ASCII Base-91 char (skips '\' at code 92) -> 0..90
    b = (t, i, c = t.charCodeAt(i) - 35) => c - (c > 56),
    // Dequantize PH6 base-91 integer v (0..90) -> natural unit for param i (2..34)
    // Bipolar bitmask 0x5C004424 marks channel params 2,5,10,14,26,27,28,30 (i < 32 guards mod-32 shift)
    dq = (i, v, u = v / 90, w = v / 45 - 1, a = max(w, -w), q = i > 16 && i < 26 ? (i - 17) % 3 : -1) =>
      i === 2 ? w * 2 : i === 9 ? u * 2 : i === 5 ? (w < 0 ? -1 : 1) * a * (2 - a) * .996
      : i > 10 && i < 14 ? 1e-3 * 2 ** (u * 12) : i === 14 ? w * 45 : i === 15 ? u * 54 : i === 16 ? u * 12
      : !q ? (v ? 22 * 2 ** (u * 9) : 0) : q === 1 ? 1.2 * 2 ** (u * 6) : q === 2 ? u * 1.6
      : i < 32 && (1 << i) & 0x5C004424 ? w : u,
    U = F(128), X = F(128), Y = F(128), fc = F(12), rl = F(4), ls = new Set(),
    em = e => ls.forEach(f => f(e)),
    tc = v => min(1, 1 / max(1, SR * v));

  let x = o.ctx, sp, SR = x ? x.sampleRate : o.sampleRate || 48e3,
    ch, rB, fx, rng, rI, sn, st, cs, tps, dur, lp = 0, mg = o.master ?? .85, mm = 0, rid = 0;

  // Reset all 8 channels [p(32), t(32), wg(4096), svfY(6), z(20)] and 4x 65536-sample reverb buffers
  const rst = () => {
      const D = F(32); D[0] = 57; D[8] = .4; D[9] = .8; D[11] = D[12] = D[13] = .0278; D[18] = D[21] = D[24] = 1.2; D[31] = 1;
      ch = []; rB = [];
      for (let i = 0; i < 8; i++) { const z = F(20); z[16] = .8; z[19] = 57; ch[i] = [F(D), F(D), F(4096), F(6), z]; if (i < 4) rB[i] = F(65536); }
      rl.fill(0); fx = F([.2, .8, 0]); rng = 1; rI = sn = st = cs = 0;
    },
    // Rewind PH6 stream cursors for gapless looping (preserves reverb tail & active envelopes)
    rw = (t0 = 0) => { st = t0; for (const c of ch) { const z = c[4]; z[14] = z[15] = z[17] = 0; z[16] = .8; z[19] = 57; } },
    // Parse PH6 header ('V' + tps10 LE + durTicks LE + channels split by '!') into live cursors
    ld = (seq, l) => {
      rw(); lp = l ? 1 : 0;
      if (typeof seq === 'string' && seq[0] === 'V') {
        cs = seq.slice(5).split('!'); tps = (b(seq, 1) + b(seq, 2) * 91) / 10 || 100;
        dur = (b(seq, 3) + b(seq, 4) * 91) / tps;
      } else cs = 0;
    },
    // Set target param (snaps smoothed p[] for env times or silent voice; optionally appends to tuple for listeners)
    S = (c, i, v, ev) => {
      if (i > 31) i < 35 && (fx[i - 32] = v);
      else c[1][i] = v, ((i > 10 && i < 14) || (i - 1 && c[4][2] < E && c[4][12] < E)) && (c[0][i] = v);
      ev && ev.push(i, i ? v : 440 * 2 ** ((v - 69) / 12));
    },
    // Fire percussive strike impulse, pDrop env, and auto-kick ampEnv (skipped in Modal mode)
    G = (c, v, ev) => {
      if (v > 0) {
        const z = c[4]; z[4] = v; z[5] = 0; z[3] = 1; c[1][4] < E && c[1][5] || (z[2] = max(z[2], v * (1 - c[1][4])));
        z[6] = max(8, (38 + max(c[1][2], -c[1][2]) * 528) * SR / 48e3); ev && (ev[2] = v);
      }
    },
    // Single live DSP render function (processes arbitrary stereo buffer in 128-sample control sub-blocks)
    render = (L, R) => {
      const N = L.length, sc = 48e3 / SR, pDec = 1 - sc / 2640, nC = min(.95, .42 * sc), dcC = min(.95, .0022 * sc);
      L.fill(0); R.fill(0);
      for (let P = 0; P < N; P += 128) {
        const M = min(128, N - P), hasL = ls.size;
        X.fill(0); Y.fill(0);

        // ── Inline PH6 Per-Channel Delta Stream Decoder ───────────────────────
        if (cs) {
          const tk = st * tps + 1e-6;
          for (let i = 0; i < cs.length && i < 8; i++) {
            const w = cs[i], c = ch[i], z = c[4]; let k = z[14], ev = 0;
            while (k < w.length && z[15] <= tk) {
              const q = b(w, k++);
              if (q < 25) { ev && (em(ev), ev = 0); z[15] += q < 24 ? q + 1 : 25 + b(w, k++); continue; } // wait 1..24 / 25..115
              if (hasL && !ev) ev = [st, i, 0];
              if (q < 26) S(c, 1, 0, ev);                                                                   // 25: gate off
              else if (q > 62) { S(c, 0, z[19] += q - 77, ev); z[16] && S(c, 1, z[16], ev); G(c, z[17], ev); } // 63..90: delta note
              else {
                const v = b(w, k++), j = q - 28;
                q < 27 ? G(c, v / 45, ev) : q < 28 ? z[17] = v / 45 : q < 29 ? S(c, 0, z[19] = v + 16, ev) : q < 30 ? S(c, 1, z[16] = v / 90, ev)
                : S(c, j, dq(j, v), ev);                                                                    // 30..62: params 2..34
              }
            }
            ev && (ev.length > 3 || ev[2] > 0) && em(ev);
            z[14] = k;
          }
          if ((st += M / SR) >= dur) lp && dur > 0 ? rw(st - dur) : cs = 0;
        }

        // ── Per-Channel DSP Pipeline (ch 0..7; feeds ch-1 -> ch bus U & peak pp) ──
        for (let i = 0, hb = 0, pp = 0; i < 8; i++) {
          const [p, t, wg, y, z] = ch[i];
          if ((mm & (1 << i)) || (p[1] < E && t[1] < E && z[2] < E && z[5] >= z[6] && z[12] < E)) { z[12] *= .8; hb = pp = 0; continue; }

          // Control-rate smoothing (linear in MIDI semitones = exponential pitch portamento)
          const sm = min(1, M * tc(p[13]));
          for (let k = 0; k < 32; k++) p[k] += (t[k] - p[k]) * sm;

          // 3-Band Parallel Cytomic TPT SVF (fixed Hz, or Modal when wgMix=0 & wgFb!=0: >0 linear, <0 coupled bloom)
          const at = tc(p[11]), re = tc(p[12]), wF = min(.996, max(p[5], -p[5])), pl = p[5] < 0 ? -1 : 1,
            md = p[4] < E && wF > E, mK = md ? 2.5 * 2 ** ((p[0] - 69) / 12) : 1,
            mC = md && pl < 0 ? (1 - wF) * 8 * sc * z[3] : 0,
            fM = 2 ** (p[28] > 0 ? p[28] * 4 * max(z[2], z[3]) : -p[28] * 3 * sin(T * z[1]));
          let q0 = 1;
          for (let k = 0; k < 3; k++) {
            const j = 17 + k * 3, c0 = k * 4, gi = p[j + 2];
            if (gi * p[j] < E) { fc[c0] = 0; continue; }
            const g = tan(PI * C(p[j] * mK * fM, 25, SR * .42) / SR), qi = max(.5, p[j + 1]),
              q = md ? g * 32 * qi / (sc * (1 - wF) * (1 + p[6] * k)) : qi, a = 1 / (1 + g * (g + 1 / q));
            if (!k) q0 = 1 / q;
            fc[c0] = gi * (md ? .015 / g : (k & 1 ? -1 : 1) * min(4.5, q ** .5) / q); fc[c0 + 1] = a; fc[c0 + 2] = g * a; fc[c0 + 3] = g * g * a;
          }

          const dp = .08 + (1 - p[6]) * .87, dg = min(4, 1 / dp - 1), lG = min(1, 1 - p[10]), rG = min(1, 1 + p[10]),
            dv = p[27], cr = dv < -E ? max(2, (-dv * 36 / sc) | 0) : 1, o2 = p[29], l0 = p[30], fs = p[31],
            rt = hb ? p[26] : 0, scG = rt < 0 ? max(.04, 1 + rt * pp * 1.5) : 1,
            f2 = o2 > .5 ? p[7] * 5 : 0, sr2 = (o2 <= .5 ? 1 + o2 * .07 : 1 + (o2 - .5) * 14) / SR, mx = o2 <= .5 ? min(.5, o2 * 10) : 0;
          let pk = 0;

          // ── Audio-Rate Per-Sample Voice Loop ────────────────────────────────
          for (let n = 0; n < M; n++) {
            z[2] += (p[1] - z[2]) * (p[1] > z[2] ? at : re); z[3] *= pDec;
            z[1] = (z[1] + p[15] / SR) % 1;
            rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5;
            const rn = rng * 5e-10, lf = sin(T * z[1]),
              fr = C(440 * 2 ** ((p[0] - 69 + p[14] * z[3] + p[16] * lf) / 12), 18, SR * .42);

            // Exciter: Self-FM / Analog PWM Osc1 + Osc2 (Unison or 2-Op FM Bell) + Cross-Ch FM + Noise + Strike
            let fm = (p[2] > 0 ? p[2] * .5 * (1.8 + z[2]) * z[9] : 0) + (rt > 0 ? U[n] * rt * 6 : 0);
            z[0] = (z[0] + fr / SR) % 1;
            if (o2 > E) { z[10] = (z[10] + fr * sr2) % 1; if (f2) fm += f2 * (.2 + 1.4 * z[2] * z[2] + 1.6 * z[3]) * sin(T * z[10]); }
            const pb = p[2] < 0 ? C(-p[2] * .46 + (p[15] > E && p[16] < E ? lf * .3 : 0), -.92, .92) : 0,
              S0 = x => p[2] > .24 ? tanh(x * (.85 + p[2] * 1.05) + p[2] * .16 * x * x) : x,
              W = ph => p[2] < 0 ? tanh((sin(ph) - pb) * 16) + pb * .7 : sin(ph),
              rO = W(T * z[0] + fm), o1 = S0(rO), os = mx ? o1 * (1 - mx * .7) + S0(W(T * z[10] + fm)) * mx : o1;
            z[9] = .5 * (z[9] + rO); z[8] += (rn - z[8]) * nC;
            let h = (z[5] < z[6] ? z[4] * sin(PI * z[5]++ / z[6]) * (2.8 + p[3] * (4.2 * rn - 2)) : 0) + (os * (1 - p[3]) + p[3] * .55 * z[8]) * z[2];

            // Waveguide Resonator (Karplus-Strong / flute / bow / odd-harmonic clarinet when pl < 0)
            if (p[4] > E) {
              const ri = z[7] - C(SR / (pl < 0 ? 2 * fr : fr) - dg, 2, 4090) + 4096, i0 = ri & 4095;
              z[11] += (wg[i0] + (wg[(i0 + 1) & 4095] - wg[i0]) * (ri - (ri | 0)) - z[11]) * dp;
              wg[z[7]] = tanh(h + z[11] * pl * wF); z[7] = (z[7] + 1) & 4095;
              h = h * (1 - p[4]) + z[11] * pl * p[4];
            }

            // 3-Band Parallel TPT SVF Filterbank (Band 0 morphs HP <-> BP <-> LP; mC couples 1x -> 2x -> 3x/4x bloom)
            let fS = 0, m = 0;
            for (let k = 0; k < 3; k++) {
              const c0 = k * 4, bg = fc[c0]; if (!bg) continue;
              const v3 = (mC && k ? m * m * mC : h) - y[k + 3], v1 = fc[c0 + 1] * y[k] + fc[c0 + 2] * v3, v2 = y[k + 3] + fc[c0 + 2] * y[k] + fc[c0 + 3] * v3,
                o = (k || md ? v1 : l0 < 0 ? v1 * (1 + l0) - (h - v1 * q0 - v2) * l0 : v1 * (1 - l0) + v2 * l0) * bg;
              y[k] = 2 * v1 - y[k]; y[k + 3] = 2 * v2 - y[k + 3]; fS += o; mC && (m += tanh(o));
            }

            // Post-Filter Shaper (Overdrive/Wavefolder), DC Block, Bitcrush, Gain x Sidechain, Bus & Pan
            h = h * p[8] + fS;
            if (dv > E) h = dv <= .5 ? tanh(h * (1 + dv * 28)) / (1 + dv * 1.1) : sin(h * (1.8 + (dv - .5) * 22)) * .72 + tanh(h * 2.5) * .28;
            z[13] += (h - z[13]) * dcC; h -= z[13];
            if (cr > 1) { if (!((sn + n) % cr)) z[18] = h; h = z[18]; }
            const g = h * p[9] * scG, bv = p[9] > E ? g : h, sl = g * lG, sr = g * rG;
            U[n] = bv; pk = max(pk, bv, -bv);
            L[P + n] += sl; R[P + n] += sr;
            X[n] += sl * fs; Y[n] += sr * fs;
          }
          z[12] = max(pk, z[12] * .92); pp = z[12]; hb = 1;
        }

        // ── Master Stage: Modulated 4-Line Unitary Householder Chorus-Hall Reverb / Echo ──
        const rm = fx[0], rg = fx[1] ** .5 * .94, ts = (1 + fx[2] * 10) / sc, lpC = min(.95, .5 * sc), modA = 6 / sc;
        for (let n = 0; n < M; n++) {
          let l = L[P + n], r = R[P + n];
          if (rm > E) {
            const md = sin((sn + n) * 5e-5 * sc) * modA; let u = 0;
            for (let k = 0; k < 4; k++) {
              const rd = rI - (1559 + k * 733) * ts + (k & 1 ? -md : md) + 65536, j = rd & 65535, q = rB[k];
              u += rl[k] += (q[j] + (q[(j + 1) & 65535] - q[j]) * (rd - (rd | 0)) - rl[k]) * lpC;
            }
            for (let k = 0; k < 4; k++) rB[k][rI] = (k & 1 ? Y[n] : X[n]) * .6 + (u * .5 - rl[k]) * rg;
            rI = (rI + 1) & 65535;
            l += (rl[0] + rl[2]) * rm; r += (rl[1] + rl[3]) * rm;
          }
          L[P + n] = tanh(l * mg); R[P + n] = tanh(r * mg);
        }
        sn = (sn + M) & 0x3fffffff;
      }
      o.onMeter && o.onMeter(ch.map(c => c[4][12]));
    },
    // Lazy-init AudioContext + ScriptProcessorNode (zero-boilerplate synchronous live streaming)
    go = () => {
      if (!x && typeof AudioContext < 'u') x = new AudioContext();
      if (x) {
        SR = x.sampleRate;
        if (!sp) {
          sp = x.createScriptProcessor(512, 0, 2);
          sp.onaudioprocess = e => render(e.outputBuffer.getChannelData(0), e.outputBuffer.getChannelData(1));
          sp.connect(o.destination || x.destination);
        }
        return x.resume();
      }
    },
    // Apply one tuple [t, ch, trig, pid, val, ...] or batch of tuples immediately and notify listeners
    push = e => {
      go();
      for (const m of Array.isArray(e[0]) ? e : [e]) {
        const c = ch[((m[1] | 0) % 8 + 8) % 8];
        for (let j = 3; j < m.length; j += 2) {
          const i = m[j] | 0, v = +m[j + 1];
          i >= 0 && i < 35 && S(c, i, i ? v : 69 + 12 * log2(max(10, v) / 440));
        }
        G(c, +m[2]); em(m);
      }
    },
    on = f => (ls.add(f), () => ls.delete(f)),
    stop = () => { cs = 0; for (const c of ch) c[1][1] = 0; };

  rst();
  return {
    playSequence: (seq, po = {}) => {
      const id = ++rid, hl = [];
      go();
      if (po.reset !== false) rst();
      if (po.master != null) mg = po.master;
      ld(seq, po.loop);
      return {
        stop: () => { hl.splice(0).forEach(u => u()); rid === id && stop(); },
        push,
        on: f => (f = on(f), hl.push(f), f)
      };
    },
    push, on, stop, reset: rst, render,
    cfg: c => { if (c.master != null) mg = c.master; if (c.muteMask != null) mm = c.muteMask; },
    ready: go,
    get ctx() { return x; }, get node() { return sp; }
  };
}
if (typeof module < 'u') module.exports = createSynth;
else globalThis.createSynth = createSynth;
