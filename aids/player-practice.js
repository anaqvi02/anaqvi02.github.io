import { GuideVoice } from './guide-voice.js?v=10';

const $ = (id) => document.getElementById(id);
const audio = $('track');
const scroller = $('scroller');
const list = $('lines');
const seek = $('seek');
const toggle = $('toggle');
const follow = $('follow');
const status = $('status');
const entry = $('entry');
const section = $('section');
const outro = $('outro');
const showGuide = $('show-guide');
const guide = $('guide');
const practice = $('practice-voice');
const voiceLevel = $('voice-level');
const voiceVolume = $('voice-volume');
const melody = $('melody');
const melodyToggle = $('melody-toggle');
const backingControl = $('backing-control');
const playBacking = $('play-backing');
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const durationFallback = 236.344;
const anticipationMs = 900;
const settleMs = 300;
const entryMs = 1320;
const minCountInGapMs = 850;
let cues = [], nodes = [], frame = 0, following = true;
let shown = new Set(), upcomingIndex = -1, lastPast = -1, dotCount = -1, clockSecond = -1;
let tops = [], lastScroll = null, timelineUpdate = -Infinity, lastDuration = 0;
let guideIndex = -2;
let voice = null, voiceEvents = null, voiceOn = false, melodyOn = false;
const dotNodes = [...entry.children];
const measureCanvas = document.createElement('canvas').getContext('2d');
const VOWELS = new Set('aeiouy');
const PUNCT = new Set(',.!?;:—–-');
const TIME_WEIGHT = { punct: 1.9, space: 0.5, digit: 1.05, vowel: 0.84, consonant: 1 };

function buildSweepPlan(text, font) {
  if (!text || !font) return null;
  measureCanvas.font = font;
  const widths = [0];
  const weights = [];
  for (let i = 0; i < text.length; i++) {
    widths.push(measureCanvas.measureText(text.slice(0, i + 1)).width);
    const ch = text[i];
    weights.push(ch === ' ' ? TIME_WEIGHT.space : PUNCT.has(ch) ? TIME_WEIGHT.punct : /\d/.test(ch) ? TIME_WEIGHT.digit : VOWELS.has(ch.toLowerCase()) ? TIME_WEIGHT.vowel : TIME_WEIGHT.consonant);
  }
  const total = measureCanvas.measureText(text).width;
  if (!(total > 0)) return null;
  const cumK = [0];
  weights.forEach((w, i) => cumK.push(cumK[i] + w));
  return { widths, weights, cumK, total };
}

// Spotify-style fill: allocate a little extra time to punctuation, hold briefly
// at each glyph, and report which letter is currently being sung.
function sweepState(plan, fraction) {
  const chars = plan?.weights.length ?? 0;
  if (!plan || chars < 2) return { sweep: fraction, index: chars ? 0 : -1, local: fraction };
  const target = fraction * plan.cumK[chars];
  let low = 0, high = chars - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (plan.cumK[mid + 1] <= target) low = mid + 1;
    else high = mid;
  }
  const local = clamp((target - plan.cumK[low]) / plan.weights[low], 0, 1);
  const eased = clamp((local - 0.1) / 0.8, 0, 1);
  const smooth = eased * eased * (3 - 2 * eased);
  const start = plan.widths[low];
  return {
    sweep: (start + (plan.widths[low + 1] - start) * smooth) / plan.total,
    index: low,
    local: smooth,
  };
}


const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const duration = () => Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : durationFallback;
const stamp = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function schedule() { if (!frame) frame = requestAnimationFrame(tick); }
function tick() {
  frame = 0;
  paint();
  const playing = !audio.paused && !audio.ended;
  voice?.tick(audio.currentTime, playing);
  if (melodyOn && Math.abs(melody.currentTime - audio.currentTime) > 0.15) melody.currentTime = audio.currentTime;
  if (playing) schedule();
}
function playState() {
  const playing = !audio.paused && !audio.ended;
  toggle.classList.toggle('playing', playing);
  toggle.title = playing ? 'Pause' : 'Play';
  toggle.setAttribute('aria-label', toggle.title);
}
function moveTo(time) {
  audio.currentTime = clamp(time, 0, duration());
  paint(true);
}
function measure() {
  const height = scroller.clientHeight;
  const y = clamp(0.37 * height, 34, 170);
  const max = scroller.scrollHeight - height;
  tops = nodes.map(({row}) => clamp(row.offsetTop - y, 0, max));
  for (const node of nodes) { node.plans = []; node.progress = -1; }
  lastScroll = null;
}
function handoffStart(next) {
  const first = cues[next].start_ms - anticipationMs;
  return next > 0 ? Math.max(first, cues[next - 1].start_ms + settleMs) : Math.max(0, first);
}
function roll(t, instant) {
  if (!following || !tops.length) return;
  const still = reduce.matches;
  const i = atOrBefore(t - (still ? 0 : settleMs));
  const next = i + 1;
  let top = tops[Math.max(0, i)];
  if (!still && i >= 0 && next < cues.length) {
    const from = handoffStart(next);
    const progress = clamp((t - from) / (cues[next].start_ms + settleMs - from), 0, 1);
    const eased = progress ** 3 * (10 + progress * (-15 + 6 * progress));
    top += (tops[next] - top) * eased;
  }
  const pixel = Math.round(top);
  if (instant || pixel !== lastScroll) {
    scroller.scrollTop = pixel;
    lastScroll = pixel;
  }
}
function setFollow(value, rejoin = true) {
  const restoreFocus = value && document.activeElement === follow;
  following = value;
  follow.hidden = value;
  if (value && rejoin) paint(true);
  if (restoreFocus) nodes[Math.max(0, atOrBefore(audio.currentTime * 1000))]?.button.focus({preventScroll:true});
}
function atOrBefore(t) {
  let low = 0, high = cues.length;
  while (low < high) {
    const i = (low + high) >>> 1;
    if (cues[i].start_ms <= t) low = i + 1;
    else high = i;
  }
  return low - 1;
}
function clearChars(node) {
  if (node.char < 0) return;
  const chars = node.charWord >= 0 ? node.words[node.charWord]?.[2] : null;
  chars?.forEach(ch => ch.classList.remove('cur', 'lit'));
  node.char = -1;
  node.charWord = -1;
}
function paintWords(node, t) {
  const words = node.words;
  let count = 0;
  while (count < words.length && t >= words[count][0].end_ms) count++;
  for (let k = Math.min(count, node.done); k < Math.max(count, node.done); k++) {
    words[k][1].classList.toggle('done', k < count);
  }
  node.done = count;
  const w = words[count]?.[0];
  const index = w && t >= w.start_ms ? count : -1;
  const rest = index < 0 ? count - 1 : -1;
  if (node.sweep !== index) {
    words[node.sweep]?.[1].classList.remove('sweep');
    words[index]?.[1].classList.add('sweep');
    node.sweep = index;
    node.progress = -1;
  }
  if (node.rest !== rest) {
    words[node.rest]?.[1].classList.remove('rest');
    words[rest]?.[1].classList.add('rest');
    node.rest = rest;
  }
  if (index >= 0) {
    const el = words[index][1];
    const chars = words[index][2];
    const plan = node.plans[index] ??= buildSweepPlan(w.text, getComputedStyle(el).font);
    const progress = clamp((t - w.start_ms) / (w.end_ms - w.start_ms), 0, 1);
    const state = sweepState(plan, progress);
    el.style.setProperty('--sweep', `${100 * state.sweep}%`);
    if (node.char !== state.index || node.charWord !== index) {
      clearChars(node);
      chars.forEach((ch, i) => ch.classList.toggle('lit', i < state.index));
      chars[state.index]?.classList.add('cur');
      node.char = state.index;
      node.charWord = index;
    }
    if (!reduce.matches) chars[state.index]?.style.setProperty('--csweep', `${100 * state.local}%`);
    node.progress = progress;
  } else {
    clearChars(node);
  }
}
function paint(instant = false) {
  const time = audio.currentTime || 0;
  const total = duration();
  const pos = clamp(time / total, 0, 1);
  if (total !== lastDuration) {
    seek.max = total;
    lastDuration = total;
  }
  if (instant || Math.abs(time - timelineUpdate) >= .08) {
    seek.value = time;
    seek.style.setProperty('--position', `${100 * pos}%`);
    timelineUpdate = time;
  }
  const second = Math.floor(time);
  if (clockSecond !== second || instant) {
    clockSecond = second;
    $('elapsed').textContent = stamp(time);
    $('remaining').textContent = `−${stamp(Math.max(0, total - time))}`;
    seek.setAttribute('aria-valuetext', `${stamp(time)} of ${stamp(total)}`);
  }
  if (!cues.length) return;
  const t = time * 1000;
  const i = atOrBefore(t);
  const upcoming = i + 1 < cues.length ? i + 1 : -1;
  const live = new Set();
  if (i > 0 && t < cues[i - 1].end_ms) live.add(i - 1);
  if (i >= 0 && t < cues[i].end_ms) live.add(i);
  const lead = upcoming < 0 ? Infinity : cues[upcoming].start_ms - t;
  const preview = upcoming >= 0 && t >= handoffStart(upcoming) ? upcoming : -1;
  const displayed = live;
  if (i >= 0) displayed.add(i);
  // Keep the outgoing line readable briefly after the next bar starts.
  if (i > 0 && t < cues[i].start_ms + settleMs) displayed.add(i - 1);
  roll(t, instant);
  if (upcomingIndex !== preview) {
    nodes[upcomingIndex]?.button.classList.remove('up-next');
    nodes[preview]?.button.classList.add('up-next');
    upcomingIndex = preview;
  }
  if (preview >= 0) {
    const start = handoffStart(preview);
    const progress = reduce.matches ? 1 : clamp((t - start) / (cues[preview].start_ms - start), 0, 1);
    const node = nodes[preview];
    if (progress !== node.leadProgress) {
      node.leadFill.style.transform = `scaleX(${progress})`;
      node.leadProgress = progress;
    }
  }
  const past = displayed.size ? Math.min(...displayed) - 1 : i;
  if (past !== lastPast) {
    for (let j = Math.max(0, Math.min(lastPast, past) + 1); j <= Math.max(lastPast, past); j++) {
      nodes[j].button.classList.toggle('past', j <= past);
    }
    lastPast = past;
  }
  for (const j of shown) if (!displayed.has(j)) {
    const node = nodes[j];
    node.button.classList.remove('active', 'breath');
    node.button.removeAttribute('aria-current');
    node.breath = null;
    paintWords(node, -Infinity);
    clearChars(node);
  }
  for (const j of displayed) {
    const node = nodes[j];
    if (!shown.has(j)) node.button.classList.add('active');
    const breath = t >= cues[j].voice_end_ms;
    if (node.breath !== breath) {
      node.button.classList.toggle('breath', breath);
      if (breath) node.button.removeAttribute('aria-current');
      else node.button.setAttribute('aria-current', 'true');
      node.breath = breath;
    }
    paintWords(node, t);
  }
  shown = displayed;
  const endedLyrics = i === cues.length - 1 && t >= cues[i].voice_end_ms;
  if (outro.hidden === endedLyrics) outro.hidden = !endedLyrics;
  const label = endedLyrics ? 'Outro' : cues[Math.max(0, i)]?.section || 'Intro';
  if (section.textContent !== label) section.textContent = label;
  const guideKey = endedLyrics ? -1 : Math.max(0, i);
  if (!guide.hidden && guideKey !== guideIndex) {
    guide.textContent = endedLyrics ? 'Instrumental outro' : nodes[guideKey].spoken;
    guide.scrollLeft = 0;
    guideIndex = guideKey;
  }
  // Ordinary rap breaths don't flash a distracting count-in.
  const vocalGap = upcoming < 0 ? 0 : cues[upcoming].start_ms - (i < 0 ? 0 : cues[i].voice_end_ms);
  const countIn = Math.min(entryMs, vocalGap);
  const dots = (i < 0 || vocalGap >= minCountInGapMs) && lead > 0 && lead <= countIn
    ? Math.min(3, 1 + Math.floor((countIn - lead) / (countIn / 3))) : 0;
  if (dots !== dotCount) {
    entry.classList.toggle('visible', dots > 0);
    dotNodes.forEach((el, j) => el.classList.toggle('lit', j < dots));
    dotCount = dots;
  }
}
function addCue(cue, i) {
  const li = document.createElement('li');
  li.className = 'lyric';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'line';
  button.setAttribute('aria-label', `${stamp(cue.start_ms / 1000)} · ${cue.text}`);
  const words = cue.words.map((w, j) => {
    if (j) button.append(' ');
    const span = document.createElement('span');
    span.className = 'word';
    const chars = [...w.text].map(ch => {
      const cell = document.createElement('span');
      cell.className = 'char';
      cell.textContent = ch;
      span.append(cell);
      return cell;
    });
    button.append(span);
    return [w, span, chars];
  });
  const leadTrack = document.createElement('span');
  leadTrack.className = 'lead-track';
  leadTrack.setAttribute('aria-hidden', 'true');
  const leadFill = document.createElement('span');
  leadFill.className = 'lead-fill';
  leadTrack.append(leadFill);
  button.append(leadTrack);
  button.addEventListener('click', () => { setFollow(true, false); moveTo(cue.start_ms / 1000); });
  li.append(button);
  nodes[i] = { row: li, button, words, leadFill, leadProgress: -1,
    breath: null, done: 0, sweep: -1, rest: -1, progress: -1, plans: [], char: -1, charWord: -1,
    spoken: cue.words.map(w => w.pronunciation).join(' · ') };
  return li;
}
async function install() {
  // Keep native playback controls if the new theme was blocked or is missing.
  const themed = getComputedStyle(document.documentElement).getPropertyValue('--aiden-theme').trim() === '1';
  if (themed) {
    $('transport').hidden = false;
    audio.classList.add('enhanced');
  }
  toggle.addEventListener('click', async () => {
    if (!audio.paused && !audio.ended) { audio.pause(); return; }
    try { await audio.play(); status.textContent = ''; }
    catch (error) { status.textContent = 'Could not play the backing track. Reload and try again.'; console.error(error); }
  });
  $('back').addEventListener('click', () => moveTo(audio.currentTime - 10));
  $('forward').addEventListener('click', () => moveTo(audio.currentTime + 10));
  seek.addEventListener('input', () => moveTo(Number(seek.value)));
  follow.addEventListener('click', () => setFollow(true));
  for (const event of ['wheel', 'touchmove']) scroller.addEventListener(event, () => setFollow(false), { passive: true });
  scroller.addEventListener('keydown', (ev) => {
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(ev.key)) setFollow(false);
  });
  for (const event of ['play', 'pause', 'ended']) audio.addEventListener(event, () => { playState(); schedule(); });
  audio.addEventListener('pause', () => { voice?.stopAll(); if (melodyOn) melody.pause(); });
  audio.addEventListener('play', () => { if (melodyOn) { melody.currentTime = audio.currentTime; melody.play().catch(() => {}); } });
  audio.addEventListener('seeked', () => { voice?.seek(audio.currentTime); if (melodyOn) melody.currentTime = audio.currentTime; });
  audio.addEventListener('seeking', () => { if (melodyOn) melody.currentTime = audio.currentTime; });
  for (const event of ['loadedmetadata', 'seeking', 'seeked', 'timeupdate']) audio.addEventListener(event, schedule);
  audio.addEventListener('error', () => { status.textContent = 'The backing track could not load.'; });
  reduce.addEventListener('change', () => paint(true));
  const refreshGeometry = () => { measure(); paint(true); };
  const resize = new ResizeObserver(refreshGeometry);
  resize.observe(scroller);
  resize.observe(list);
  const downloads = $('downloads');
  document.addEventListener('click', (e) => { if (downloads.open && !downloads.contains(e.target)) downloads.open = false; });
  downloads.addEventListener('keydown', (e) => { if (e.key === 'Escape') { downloads.open = false; downloads.querySelector('summary').focus(); } });
  paint(true);
  try {
    const result = await fetch('./cues-pronunciation.json');
    if (!result.ok) throw new Error(`Lyrics HTTP ${result.status}`);
    const data = await result.json();
    if (!Array.isArray(data) || !data.length) throw new Error('Missing lyric cues');
    cues = data;
    list.replaceChildren(...cues.map(addCue));
    showGuide.hidden = false;
    showGuide.addEventListener('click', () => {
      guide.hidden = !guide.hidden;
      showGuide.setAttribute('aria-pressed', String(!guide.hidden));
      paint(true);
    });
    document.fonts?.ready.then(refreshGeometry);
    refreshGeometry();
    practice.hidden = false;
    voiceLevel.hidden = false;
    melodyToggle.hidden = false;
    backingControl.hidden = false;
    melodyToggle.addEventListener('click', () => {
      melodyOn = !melodyOn;
      melodyToggle.setAttribute('aria-pressed', String(melodyOn));
      if (melodyOn) {
        melody.currentTime = audio.currentTime;
        if (!audio.paused && !audio.ended) melody.play().catch(() => {});
      } else {
        melody.pause();
      }
    });
    playBacking.addEventListener('change', () => {
      audio.volume = playBacking.checked ? 1 : 0;
    });
    voiceVolume.addEventListener('input', () => {
      const level = Number(voiceVolume.value) / 100;
      voiceVolume.style.setProperty('--level', `${voiceVolume.value}%`);
      voice?.setVolume(level);
    });
    voiceVolume.style.setProperty('--level', `${voiceVolume.value}%`);
    practice.addEventListener('click', async () => {
      if (voiceOn) {
        voiceOn = false;
        voice?.close();
        voice = null;
        practice.setAttribute('aria-pressed', 'false');
        return;
      }
      practice.disabled = true;
      try {
        if (!voiceEvents) {
          const response = await fetch('./guide-voice.json?v=10');
          if (!response.ok) throw new Error(`Guide voice HTTP ${response.status}`);
          const data = await response.json();
          if (!Array.isArray(data.events) || !data.events.length) throw new Error('Missing guide voice');
          voiceEvents = data.events;
        }
        voice = new GuideVoice(voiceEvents);
        await voice.start();
        voice.setVolume(Number(voiceVolume.value) / 100);
        voiceOn = true;
        practice.setAttribute('aria-pressed', 'true');
        voice.tick(audio.currentTime, !audio.paused && !audio.ended);
        status.textContent = 'Practice voice on. It sings the guide melody with the backing track.';
      } catch (error) {
        voice?.close();
        voice = null;
        voiceOn = false;
        practice.setAttribute('aria-pressed', 'false');
        status.textContent = 'The practice voice could not start. Try turning it on again.';
        console.error(error);
      } finally {
        practice.disabled = false;
      }
    });
    if (new URLSearchParams(location.search).has('debug')) {
      window.__practiceDebug = () => ({ scheduled: voice?.scheduled ?? 0, active: voice?.active.size ?? 0, lastStart: voice?.lastStart ?? 0, state: voice?.ctx?.state ?? 'none' });
    }
  } catch (error) {
    status.textContent = 'The lyric cues could not load.';
    console.error(error);
  }
}
install();
