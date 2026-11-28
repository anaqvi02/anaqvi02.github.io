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
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const durationFallback = 236.344;
const anticipationMs = 570;
const entryMs = 1320;
let cues = [], nodes = [], frame = 0, following = true, target = -2;
let active = new Set(), upcomingIndex = -1, lastPast = -1, dotCount = -1, clockSecond = -1;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const duration = () => Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : durationFallback;
const stamp = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function schedule() { if (!frame) frame = requestAnimationFrame(tick); }
function tick() {
  frame = 0;
  paint();
  if (!audio.paused && !audio.ended) schedule();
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
function scrollToCue(i, instant) {
  if (i < 0 || !nodes[i]) return;
  const box = scroller.getBoundingClientRect();
  const row = nodes[i].button.getBoundingClientRect();
  const y = clamp(0.37 * scroller.clientHeight, 34, 170);
  scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + row.top - box.top - y), behavior: instant || reduce.matches ? 'instant' : 'smooth' });
}
function setFollow(value, rejoin = true) {
  following = value;
  follow.hidden = value;
  if (value && rejoin) scrollToCue(target, audio.paused);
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
function paint(instant = false) {
  const time = audio.currentTime || 0;
  const total = duration();
  const pos = clamp(time / total, 0, 1);
  seek.max = total;
  seek.value = time;
  seek.style.setProperty('--position', `${100 * pos}%`);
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
  const preview = lead <= anticipationMs ? upcoming : -1;
  // In a long break, hold on the previous line until the count-in starts.
  const holdCurrent = live.size > 0 || (lead > entryMs && i >= 0);
  const center = preview >= 0 ? preview : holdCurrent ? i : upcoming >= 0 ? upcoming : i;
  if (target !== center || instant) {
    target = center;
    if (following) scrollToCue(center, instant || audio.paused);
  }
  if (upcomingIndex !== preview) {
    nodes[upcomingIndex]?.button.classList.remove('up-next');
    nodes[preview]?.button.classList.add('up-next');
    upcomingIndex = preview;
  }
  const past = live.size ? Math.min(...live) - 1 : i;
  if (past !== lastPast) {
    for (let j = Math.max(0, Math.min(lastPast, past) + 1); j <= Math.max(lastPast, past); j++) {
      nodes[j].button.classList.toggle('past', j <= past);
    }
    lastPast = past;
  }
  for (const j of active) if (!live.has(j)) {
    const node = nodes[j];
    node.button.classList.remove('active');
    node.button.removeAttribute('aria-current');
    for (const [, el] of node.words) el.classList.remove('done', 'sweep');
  }
  for (const j of live) {
    const node = nodes[j];
    if (!active.has(j)) {
      node.button.classList.add('active');
      node.button.setAttribute('aria-current', 'true');
    }
    for (const [w, el] of node.words) {
      const done = t >= w.end_ms, sweeping = !done && t >= w.start_ms;
      el.classList.toggle('done', done);
      el.classList.toggle('sweep', sweeping);
      if (sweeping) el.style.setProperty('--sweep', `${100 * (t - w.start_ms) / (w.end_ms - w.start_ms)}%`);
    }
  }
  active = live;
  const endedLyrics = i === cues.length - 1 && !live.size;
  outro.hidden = !endedLyrics;
  const label = endedLyrics ? 'Outro' : cues[center]?.section || 'Intro';
  if (section.textContent !== label) section.textContent = label;
  // Count in from the audio playhead; never light a lyric before its scored onset.
  const dots = lead > 0 && lead <= entryMs && (!live.size || lead <= 600)
    ? Math.min(3, 1 + Math.floor((entryMs - lead) / (entryMs / 3))) : 0;
  if (dots !== dotCount) {
    entry.classList.toggle('visible', dots > 0);
    [...entry.children].forEach((el, j) => el.classList.toggle('lit', j < dots));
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
    span.textContent = w.text;
    button.append(span);
    return [w, span];
  });
  button.addEventListener('click', () => { setFollow(true, false); moveTo(cue.start_ms / 1000); });
  li.append(button);
  nodes[i] = { button, words };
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
  for (const event of ['loadedmetadata', 'seeking', 'seeked', 'timeupdate']) audio.addEventListener(event, schedule);
  audio.addEventListener('error', () => { status.textContent = 'The backing track could not load.'; });
  reduce.addEventListener('change', () => paint(true));
  addEventListener('resize', () => paint(true));
  const downloads = $('downloads');
  document.addEventListener('click', (e) => { if (downloads.open && !downloads.contains(e.target)) downloads.open = false; });
  downloads.addEventListener('keydown', (e) => { if (e.key === 'Escape') { downloads.open = false; downloads.querySelector('summary').focus(); } });
  paint(true);
  try {
    const result = await fetch('./cues.json');
    if (!result.ok) throw new Error(`Lyrics HTTP ${result.status}`);
    const data = await result.json();
    if (!Array.isArray(data) || !data.length) throw new Error('Missing lyric cues');
    cues = data;
    list.replaceChildren(...cues.map(addCue));
    paint(true);
  } catch (error) {
    status.textContent = 'The lyric cues could not load.';
    console.error(error);
  }
}
install();
