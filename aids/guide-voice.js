// 2-bit practice voice: a pulse-wave chiptune singer, bit-crushed to 2 bits.
// One syllable per guide event; pitch and timing come from guide-voice.json.
const FORMANT = {
  ah: [730, 1090], uh: [640, 1190], a: [660, 1720], eh: [530, 1840],
  ee: [270, 2290], ih: [390, 1990], oh: [570, 840], oo: [300, 870],
  er: [490, 1350], ay: [660, 1700], ow: [570, 840], aw: [730, 1090],
  eye: [660, 1700], oy: [570, 840], ar: [700, 1100],
};
const noiseCache = new WeakMap();
const pulseCache = new WeakMap();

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

function pulse(ctx, duty) {
  let list = pulseCache.get(ctx);
  if (!list) { list = new Map(); pulseCache.set(ctx, list); }
  if (!list.has(duty)) {
    const n = 48;
    const real = new Float32Array(n);
    const imag = new Float32Array(n);
    for (let k = 1; k < n; k++) imag[k] = (2 / (k * Math.PI)) * Math.sin(Math.PI * k * duty);
    list.set(duty, ctx.createPeriodicWave(real, imag, { disableNormalization: false }));
  }
  return list.get(duty);
}

const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

function playSyllable(ctx, dest, ev, at, active) {
  const [start, end, m0, m1, m2, vowel, cons, stress, glide, joinedOut] = ev;
  const dur = (end - start) / 1000;
  const [f1, f2] = FORMANT[vowel] || FORMANT.uh;
  const level = stress ? 0.85 : 0.6;
  const q0 = m0;
  const from = Number.isFinite(glide) && Math.abs(glide - q0) <= 6 ? glide : q0;

  const env = ctx.createGain();
  const linked = Number.isFinite(glide);
  const attack = linked ? .024 : Math.min(.024, dur * .22);
  const release = Math.min(.022, dur * .23);
  env.gain.setValueAtTime(0, at);
  env.gain.linearRampToValueAtTime(level * .8, at + attack);
  env.gain.setValueAtTime(level * .8, at + dur - (joinedOut ? 0 : release));
  env.gain.linearRampToValueAtTime(0, at + dur + (joinedOut ? .024 : 0));
  env.connect(dest);

  const mix = ctx.createGain();
  mix.gain.value = 0.45;
  // A dry path keeps every note audible; the two formants only colour the vowel.
  const dry = ctx.createGain();
  dry.gain.value = 0.55;
  mix.connect(dry);
  dry.connect(env);
  for (const [frequency, q, gainValue] of [[f1, 1.4, 0.55], [f2, 2, 0.3]]) {
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = frequency;
    band.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = gainValue;
    mix.connect(band);
    band.connect(gain);
    gain.connect(env);
  }

  const oscs = [];
  for (const [duty, gainValue, detune] of [[0.25, 0.55, 0], [0.125, 0.3, 7], [0.5, 0.2, -6]]) {
    const osc = ctx.createOscillator();
    osc.setPeriodicWave(pulse(ctx, duty));
    osc.detune.value = detune;
    const gain = ctx.createGain();
    gain.gain.value = gainValue;
    osc.frequency.setValueAtTime(hz(from), at);
    // Glide in from the previous syllable, then follow the sung contour.
    const glideTime = Math.min(.065, dur * .32);
    if (from !== q0) osc.frequency.exponentialRampToValueAtTime(hz(q0), at + glideTime);
    osc.frequency.exponentialRampToValueAtTime(hz(m1), at + dur * .55);
    osc.frequency.exponentialRampToValueAtTime(hz(m2), at + dur * .9);
    osc.connect(gain);
    gain.connect(mix);
    osc.start(at);
    osc.stop(at + dur + 0.04);
    oscs.push(osc);
  }

  if (dur > 0.32) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 5.8;
    const depth = ctx.createGain();
    depth.gain.setValueAtTime(0, at);
    depth.gain.setValueAtTime(0, at + 0.18);
    depth.gain.linearRampToValueAtTime(14, at + 0.34);
    lfo.connect(depth);
    for (const osc of oscs) depth.connect(osc.detune);
    lfo.start(at);
    lfo.stop(at + dur + 0.04);
    oscs.push(lfo);
  }

  if (cons !== 'none') {
    const src = ctx.createBufferSource();
    src.buffer = noise(ctx);
    const filter = ctx.createBiquadFilter();
    const burst = cons === 'fric' ? 0.05 : cons === 'plos' ? 0.024 : 0.03;
    if (cons === 'fric') { filter.type = 'highpass'; filter.frequency.value = 4200; }
    else if (cons === 'plos') { filter.type = 'bandpass'; filter.frequency.value = 1600; filter.Q.value = 0.9; }
    else { filter.type = 'lowpass'; filter.frequency.value = 1000; }
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.linearRampToValueAtTime(cons === 'fric' ? 0.09 : 0.055, at + .005);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + burst);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(env);
    src.start(at);
    src.stop(at + burst + 0.02);
    oscs.push(src);
  }

  const handle = { env, oscs, end: at + dur + 0.08 };
  active.add(handle);
  return handle;
}

const workletUrl = new URL('./bitcrush-worklet.js?v=3', import.meta.url);

async function buildOutput(ctx) {
  const bus = ctx.createGain();
  bus.gain.value = 0.9;
  let crusher;
  try {
    await ctx.audioWorklet.addModule(workletUrl);
    crusher = new AudioWorkletNode(ctx, 'bit-crush', { processorOptions: { bits: 2, rate: 9000 } });
  } catch (error) {
    crusher = ctx.createWaveShaper();
    const size = 1024;
    const curve = new Float32Array(size);
    for (let i = 0; i < size; i++) curve[i] = ((v) => Math.abs(v) < .025 ? 0 : Math.sign(v) * (Math.abs(v) < .46 ? 1 / 3 : 1))(i / (size - 1) * 2 - 1);
    crusher.curve = curve;
  }
  const tone = ctx.createBiquadFilter();
  tone.type = 'lowpass';
  tone.frequency.value = 5200;
  const level = ctx.createGain();
  level.gain.value = 3.2;
  const trim = ctx.createGain();
  trim.gain.value = 2.1;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -24;
  comp.knee.value = 18;
  comp.ratio.value = 6;
  comp.attack.value = 0.003;
  comp.release.value = 0.16;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -6;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.12;
  const volume = ctx.createGain();
  volume.gain.value = 0.7;
  bus.connect(comp);
  comp.connect(tone);
  tone.connect(level);
  level.connect(crusher);
  const texture = ctx.createGain();
  texture.gain.value = .34;
  crusher.connect(texture);
  texture.connect(trim);
  const clean = ctx.createGain();
  clean.gain.value = .66;
  level.connect(clean);
  clean.connect(trim);
  trim.connect(limiter);
  limiter.connect(volume);
  volume.connect(ctx.destination);
  return { bus, volume };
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
    const output = await buildOutput(this.ctx);
    this.input = output.bus;
    this.volume = output.volume;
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
    for (const handle of this.active) if (handle.end < now) this.active.delete(handle);
    const horizon = audioSec + 0.5;
    while (this.index < this.events.length && this.events[this.index][0] / 1000 <= horizon) {
      const ev = this.events[this.index++];
      if (ev[1] / 1000 <= audioSec) continue;
      this.active.add(playSyllable(this.ctx, this.input, ev, now + Math.max(0, ev[0] / 1000 - audioSec), this.active));
      this.scheduled++;
      this.lastStart = ev[0];
    }
  }
  setVolume(value) {
    if (this.volume) this.volume.gain.value = Math.min(1, Math.max(0, value));
  }
  stopAll() {
    if (!this.ctx) return;
    for (const handle of this.active) kill(this.ctx, handle);
    this.active.clear();
  }
  seek(audioSec) {
    this.stopAll();
    this.index = lowerBound(this.events, audioSec * 1000);
  }
  close() {
    this.stopAll();
    try { this.ctx?.close(); } catch { /* already closed */ }
    this.ctx = null;
  }
}

export async function renderGuide(events, fromMs, lengthMs, sampleRate = 48000, volumeLevel = 1) {
  const ctx = new OfflineAudioContext(1, Math.ceil(sampleRate * lengthMs / 1000), sampleRate);
  const output = await buildOutput(ctx);
  output.volume.gain.value = Math.min(1, Math.max(0, volumeLevel));
  const bus = output.bus;
  const active = new Set();
  for (const ev of events) {
    if (ev[0] >= fromMs + lengthMs) break;
    if (ev[0] < fromMs || ev[1] <= fromMs) continue;
    playSyllable(ctx, bus, ev, (ev[0] - fromMs) / 1000, active);
  }
  return ctx.startRendering();
}
