/* audio.js — small synthesised paper sounds (filtered noise, no assets). */
(function (root) {
  'use strict';
  const PF = root.PF;

  let ctx = null, master = null, noise = null;
  let bed = null, bedFilter = null, bedGain = null;
  let enabled = true;

  function ensure() {
    if (ctx) return true;
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return false;
    try { ctx = new AC(); } catch (e) { return false; }
    master = ctx.createGain();
    master.gain.value = enabled ? 0.55 : 0;
    master.connect(ctx.destination);

    const len = Math.floor(ctx.sampleRate * 2);
    noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // a quiet, continuous bed that swells while paper is being moved
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    bedFilter = ctx.createBiquadFilter();
    bedFilter.type = 'bandpass';
    bedFilter.frequency.value = 2400;
    bedFilter.Q.value = 0.6;
    bedGain = ctx.createGain();
    bedGain.gain.value = 0;
    src.connect(bedFilter);
    bedFilter.connect(bedGain);
    bedGain.connect(master);
    src.start();
    return true;
  }

  function burst(freq, q, dur, gain, delay, sweep) {
    if (!ctx || !enabled || ctx.state !== 'running') return;
    const t = ctx.currentTime + (delay || 0);
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(freq, t);
    if (sweep) f.frequency.exponentialRampToValueAtTime(freq * sweep, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.012, dur * 0.3));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(master);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.02);
  }

  PF.audio = {
    /** Browsers only allow sound after a user gesture. */
    unlock() {
      if (!enabled || !ensure()) return;
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    },
    setEnabled(v) {
      enabled = !!v;
      if (master) master.gain.setTargetAtTime(enabled ? 0.55 : 0, ctx.currentTime, 0.02);
    },
    /** amount 0..1: how vigorously the paper is moving right now. */
    rustle(amount) {
      if (!ctx || !enabled || !bedGain) return;
      bedGain.gain.setTargetAtTime(Math.min(0.16, amount * 0.16), ctx.currentTime, 0.05);
    },
    fold() {
      burst(3600, 0.8, 0.05, 0.20, 0, 0.6);
      burst(2100, 1.1, 0.12, 0.16, 0.02, 0.5);
    },
    unfold() {
      burst(1700, 0.6, 0.16, 0.10, 0, 1.8);
      burst(3200, 0.9, 0.05, 0.06, 0.05, 0.7);
    },
    flip() {
      burst(900, 0.5, 0.26, 0.10, 0, 2.2);
      burst(2600, 0.8, 0.07, 0.08, 0.16, 0.6);
    },
    tick() {
      burst(4200, 2.0, 0.03, 0.06, 0, 0.8);
    }
  };
})(window);
