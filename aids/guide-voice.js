// Synthetic practice voice: one formant-sung syllable per guide event.
// Pitch contours come from guide-voice.json (estimated from the original vocal).
const FORMANT = {
  ah: [730, 1090, 2440], uh: [640, 1190, 2390], a: [660, 1720, 2410],
  eh: [530, 1840, 2480], ee: [270, 2290, 3010], ih: [390, 1990, 2550],
  oh: [570, 840, 2410], oo: [300, 870, 2240], er: [490, 1350, 1690],
  ay: [660, 1700, 2400], ow: [570, 840, 2400], aw: [730, 1090, 2400],
  eye: [660, 1700, 2400], oy: [570, 840, 2400], ar: [700, 1100, 2400],
};
const noiseCache = new WeakMap();

function noise(ctx) {
  let buffer = noiseCache.get(ctx);
  if (!buffer) {
    buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.08), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    noiseCache.set(ctx, buffer);
  }
  return buffer;
}

const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

function playSyllable(ctx, dest, ev, at, active) {
  const [start, end, m0, m1, m2, vowel, cons, stress] = ev;
  const dur = Math.max(0.07, (end - start) / 1000);
  const [f1, f2, f3] = FORMANT[vowel] || FORMANT.uh;
  const level = stress ? 0.9 : 0.62;

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, at);
  env.gain.exponentialRampToValueAtTime(level, at + 0.022);
  env.gain.setValueAtTime(level, at + Math.max(0.04, dur - 0.075));
  env.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  env.connect(dest);

  const mix = ctx.createGain();
  mix.gain.value = 0.9;
  const filters = [f1, f2, f3].map((frequency, i) => {
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = frequency;
    band.Q.value = [7, 11, 13][i];
    const gain = ctx.createGain();
    gain.gain.value = [1, 0.55, 0.2][i];
    mix.connect(band);
    band.connect(gain);
    gain.connect(env);
    return band;
  });

  const body = ctx.createBiquadFilter();
  body.type = 'lowpass';
  body.frequency.value = 900;
  const bodyGain = ctx.createGain();
  bodyGain.gain.value = 0.35;
  mix.connect(body);
  body.connect(bodyGain);
  bodyGain.connect(env);

  const oscs = [];
  const voices = [
    { type: 'sawtooth', ratio: 1, gain: 0.55 },
    { type: 'sawtooth', ratio: 1.004, gain: 0.3 },
    { type: 'triangle', ratio: 1, gain: 0.22 },
  ];
  for (const spec of voices) {
    const osc = ctx.createOscillator();
    osc.type = spec.type;
    const gain = ctx.createGain();
    gain.gain.value = spec.gain;
    osc.frequency.setValueAtTime(hz(m0) * spec.ratio, at);
    osc.frequency.linearRampToValueAtTime(hz(m1) * spec.ratio, at + dur * 0.5);
    osc.frequency.linearRampToValueAtTime(hz(m2) * spec.ratio, at + dur);
    osc.connect(gain);
    gain.connect(mix);
    osc.start(at);
    osc.stop(at + dur + 0.05);
    oscs.push(osc);
  }

  const lfo = ctx.createOscillator();
  lfo.frequency.value = 5.1 + Math.random() * 0.6;
  const depth = ctx.createGain();
  depth.gain.setValueAtTime(0, at);
  depth.gain.linearRampToValueAtTime(stress ? 20 : 11, at + Math.min(0.4, dur * 0.6));
  lfo.connect(depth);
  for (const osc of oscs) depth.connect(osc.detune);
  lfo.start(at);
  lfo.stop(at + dur + 0.05);
  oscs.push(lfo);

  if (cons !== 'none') {
    const src = ctx.createBufferSource();
    src.buffer = noise(ctx);
    const filter = ctx.createBiquadFilter();
    const burst = cons === 'fric' ? 0.055 : cons === 'plos' ? 0.028 : 0.035;
    if (cons === 'fric') { filter.type = 'highpass'; filter.frequency.value = 3600; }
    else if (cons === 'plos') { filter.type = 'bandpass'; filter.frequency.value = 1500; filter.Q.value = 0.9; }
    else { filter.type = 'lowpass'; filter.frequency.value = 900; }
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(cons === 'fric' ? 0.3 : 0.18, at);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + burst);
    src.connect(filter); filter.connect(gain); gain.connect(dest);
    src.start(at);
    src.stop(at + burst + 0.02);
    oscs.push(src);
  }

  const handle = { env, oscs, end: at + dur + 0.08 };
  active.add(handle);
  return handle;
}

function kill(ctx, handle) {
  const now = ctx.currentTime;
  handle.env.gain.cancelScheduledValues(now);
  handle.env.gain.setTargetAtTime(0.0001, now, 0.008);
  for (const node of handle.oscs) {
    try { node.stop(now + 0.05); } catch { /* already stopped */ }
  }
}

function lowerBound(events, ms) {
  let low = 0, high = events.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (events[mid][0] < ms) low = mid + 1;
    else high = mid;
  }
  return low;
}

export class GuideVoice {
  constructor(events) {
    this.events = events;
    this.ctx = null;
    this.active = new Set();
    this.index = 0;
    this.playing = false;
    this.lastAudio = null;
    this.scheduled = 0;
    this.lastStart = 0;
  }
  async start() {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) throw new Error('Web Audio is unavailable');
    this.ctx = new Audio({ latencyHint: 'interactive' });
    await this.ctx.resume();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.14;
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -20;
    comp.knee.value = 18;
    comp.ratio.value = 5;
    comp.attack.value = 0.004;
    comp.release.value = 0.18;
    this.master.connect(comp);
    comp.connect(this.ctx.destination);
    this.seek(0);
  }
  tick(audioSec, playing) {
    if (!this.ctx) return;
    if (!playing) {
      if (this.playing) this.stopAll();
      this.playing = false;
      this.lastAudio = audioSec;
      return;
    }
    if (!this.playing || this.lastAudio === null || Math.abs(audioSec - this.lastAudio) > 0.45) {
      this.playing = true;
      this.seek(audioSec);
    }
    this.lastAudio = audioSec;
    const now = this.ctx.currentTime;
    const horizon = audioSec + 0.5;
    while (this.index < this.events.length && this.events[this.index][0] / 1000 <= horizon) {
      const ev = this.events[this.index++];
      if (ev[1] / 1000 <= audioSec) continue;
      this.active.add(playSyllable(this.ctx, this.master, ev, now + Math.max(0, ev[0] / 1000 - audioSec), this.active));
      this.scheduled++;
      this.lastStart = ev[0];
    }
    const stale = audioSec - 1;
    for (const handle of this.active) {
      if (handle.end < this.ctx.currentTime - 1) this.active.delete(handle);
    }
    return stale;
  }
  stopAll() {
    if (!this.ctx) return;
    for (const handle of this.active) kill(this.ctx, handle);
    this.active.clear();
  }
  seek(audioSec) {
    this.stopAll();
    this.index = lowerBound(this.events, audioSec * 1000 - 40);
  }
  close() {
    this.stopAll();
    try { this.ctx?.close(); } catch { /* already closed */ }
    this.ctx = null;
  }
}

export async function renderGuide(events, fromMs, lengthMs, sampleRate = 48000) {
  const ctx = new OfflineAudioContext(1, Math.ceil(sampleRate * lengthMs / 1000), sampleRate);
  const master = ctx.createGain();
  master.gain.value = 0.2;
  master.connect(ctx.destination);
  const active = new Set();
  for (const ev of events) {
    if (ev[0] >= fromMs + lengthMs) break;
    if (ev[0] < fromMs || ev[1] <= fromMs) continue;
    playSyllable(ctx, master, ev, (ev[0] - fromMs) / 1000, active);
  }
  return ctx.startRendering();
}
