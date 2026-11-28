const audio = document.querySelector('#track');
const section = document.querySelector('#section');
const lines = document.querySelector('#lines');
const next = document.querySelector('#next');
const status = document.querySelector('#status');
const full = document.querySelector('#all');
let cues = [], buttons = [], shown = '', visible = [], selected = [], frame = 0;

function atOrBefore(time) {
  let low = 0, high = cues.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (cues[mid].start_ms <= time) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

function setLines(active, preview) {
  const key = active.length ? active.map(c => c.line).join(',') : `preview:${preview?.line ?? 'end'}`;
  if (key === shown) return;
  shown = key;
  for (const line of selected) buttons[line - 1]?.removeAttribute('aria-current');
  selected = active.map(c => c.line);
  for (const line of selected) buttons[line - 1]?.setAttribute('aria-current', 'true');
  const displays = active.length ? active : preview ? [preview] : [];
  lines.replaceChildren();
  visible = [];
  for (const cue of displays) {
    const p = document.createElement('p');
    p.className = 'line';
    for (const [i, word] of cue.words.entries()) {
      if (i) p.append(' ');
      const span = document.createElement('span');
      span.className = 'word';
      span.textContent = word.text;
      p.append(span);
      visible.push([word, span]);
    }
    lines.append(p);
  }
  if (!displays.length) lines.textContent = 'Instrumental outro';
}

function paint() {
  if (!cues.length) return;
  const t = audio.currentTime * 1000;
  const index = atOrBefore(t);
  const active = [];
  if (index > 0 && t < cues[index - 1].end_ms) active.push(cues[index - 1]);
  if (index >= 0 && t < cues[index].end_ms) active.push(cues[index]);
  const upcoming = cues[index + 1];
  setLines(active, upcoming);
  const label = active[0]?.section ?? (index < 0 ? 'Ready' : upcoming ? 'Breath' : 'Outro');
  section.textContent = label.toUpperCase();
  next.textContent = active.length && upcoming ? `Next: ${upcoming.text}` : '';
  for (const [word, node] of visible) {
    const done = t >= word.end_ms;
    const current = !done && t >= word.start_ms;
    node.classList.toggle('done', done);
    node.classList.toggle('sweep', current);
    if (current) node.style.setProperty('--sweep', `${100 * (t - word.start_ms) / (word.end_ms - word.start_ms)}%`);
  }
}
function loop() {
  frame = 0;
  paint();
  if (!audio.paused && !audio.ended) frame = requestAnimationFrame(loop);
}
for (const ev of ['play', 'pause', 'seeking', 'seeked', 'timeupdate', 'ended', 'loadedmetadata']) {
  audio.addEventListener(ev, () => { if (frame === 0) frame = requestAnimationFrame(loop); });
}
audio.addEventListener('error', () => { status.textContent = 'Backing track could not load. Try refreshing the page.'; });

try {
  const response = await fetch('./cues.json');
  if (!response.ok) throw new Error(`Lyrics: HTTP ${response.status}`);
  cues = await response.json();
  for (const cue of cues) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = cue.text;
    button.addEventListener('click', () => {
      audio.currentTime = cue.start_ms / 1000;
      paint();
    });
    buttons.push(button);
    li.append(button);
    full.append(li);
  }
  if (!audio.error) status.textContent = 'Press play to follow the highlighted words.';
  paint();
} catch (error) {
  status.textContent = 'Lyric cues could not load. Try refreshing the page.';
  console.error(error);
}
