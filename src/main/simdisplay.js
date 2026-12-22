// Which monitor iRacing runs on. iRacing keeps its window in Documents\iRacing\rendererDX11Monitor.ini
// ([Display]: fullScreen, border, windowedXPos/YPos/Width/Height/Maximized, in physical pixels).
// Slipstream rewrites those keys so iRacing opens as a borderless window covering the chosen monitor,
// and can move the overlays onto that monitor as well.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const INI = 'rendererDX11Monitor.ini';
const SIM_EXE = 'iRacingSim64DX11.exe';
const KEYS = { fullScreen: 'fullScreen', border: 'border', x: 'windowedXPos', y: 'windowedYPos', width: 'windowedWidth', height: 'windowedHeight', maximized: 'windowedMaximized' };
const LINE = /^(\w+)=([^\s;]*)([ \t]*)(.*)$/;

// { start, end } line range (end exclusive) of the section holding the window keys: [Display] in
// current iRacing builds. Found by its keys, so a renamed section still works. null if none.
function windowSection(lines) {
  const isHead = (l) => /^\s*\[[^\]]*\]\s*$/.test(l);
  const range = (start) => { let end = start + 1; while (end < lines.length && !isHead(lines[end])) end++; return { start, end }; };
  const key = lines.findIndex((l) => /^(fullScreen|windowedXPos)=/.test(l));
  if (key >= 0) {
    let start = key;
    while (start >= 0 && !isHead(lines[start])) start--;
    if (start >= 0) return range(start);
  }
  const start = lines.findIndex((l) => /^\s*\[Display\]\s*$/i.test(l));
  return start < 0 ? null : range(start);
}

// The iRacing window as the ini describes it: { fullScreen, border, x, y, width, height, maximized }
// (numbers; null where a key is missing). null when there is no such section.
function parseWindow(text) {
  const lines = String(text || '').split(/\r?\n/);
  const sec = windowSection(lines);
  if (!sec) return null;
  const vals = {};
  for (let i = sec.start + 1; i < sec.end; i++) {
    const m = LINE.exec(lines[i]);
    if (m) vals[m[1]] = m[2];
  }
  const out = {};
  for (const [k, key] of Object.entries(KEYS)) {
    const n = Number(vals[key]);
    out[k] = vals[key] === undefined || vals[key] === '' || !Number.isFinite(n) ? null : n;
  }
  return out;
}

// Ini text with iRacing set to a borderless window covering `rect` (physical pixels).
// Keeps every other line, the line endings and the aligned comments as they were.
function setWindow(text, rect) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = String(text || '').split(/\r?\n/);
  const want = {
    fullScreen: 0, border: 0, windowedMaximized: 0,
    windowedXPos: Math.round(rect.x), windowedYPos: Math.round(rect.y),
    windowedWidth: Math.round(rect.width), windowedHeight: Math.round(rect.height),
  };
  let sec = windowSection(lines);
  if (!sec) {
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push('', '[Display]');
    sec = { start: lines.length - 1, end: lines.length };
    lines.push('');
  }
  const seen = new Set();
  for (let i = sec.start + 1; i < sec.end; i++) {
    const m = LINE.exec(lines[i]);
    if (!m || !(m[1] in want)) continue;
    const [, key, old, ws, rest] = m;
    const val = String(want[key]);
    const spaces = ws.match(/^ */)[0].length;
    const pad = ' '.repeat(Math.max(rest && spaces ? 1 : 0, spaces + old.length - val.length)) + ws.slice(spaces);
    lines[i] = key + '=' + val + (rest ? pad + rest : '');
    seen.add(key);
  }
  const missing = Object.keys(want).filter((k) => !seen.has(k)).map((k) => `${k}=${want[k]}`);
  lines.splice(sec.start + 1, 0, ...missing);
  return lines.join(eol);
}

const center = (b) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
const contains = (r, p) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

// The display a rectangle belongs to: the one holding its center, else the nearest one.
function displayAt(b, displays, key = 'bounds') {
  if (!displays.length) return null;
  const c = center(b);
  const hit = displays.find((d) => contains(d[key], c));
  if (hit) return hit;
  const dist = (d) => { const dc = center(d[key]); return (dc.x - c.x) ** 2 + (dc.y - c.y) ** 2; };
  return displays.reduce((a, d) => (dist(d) < dist(a) ? d : a));
}

// Overlay bounds moved from one display to another: same size, and the same place relative to the
// free space around it, so an overlay hugging the right edge still hugs it on a smaller screen.
function moveBounds(b, from, to) {
  const axis = (pos, size, f0, fs, t0, ts) => {
    const free = fs - size;
    const frac = free > 0 ? Math.min(1, Math.max(0, (pos - f0) / free)) : 0;
    return Math.round(t0 + frac * Math.max(0, ts - size));
  };
  return {
    ...b,
    x: axis(b.x, b.width, from.x, from.width, to.x, to.width),
    y: axis(b.y, b.height, from.y, from.height, to.y, to.height),
  };
}

// Where iRacing currently is: { mode: 'missing' | 'fullscreen' | 'bordered' | 'borderless', displayId }
function describe(win, displays) {
  if (!win) return { mode: 'missing', displayId: null };
  if (win.fullScreen === 1) return { mode: 'fullscreen', displayId: null };
  const mode = win.border === 0 ? 'borderless' : 'bordered';
  if ([win.x, win.y, win.width, win.height].some((v) => v === null) || win.maximized === 1) return { mode, displayId: null };
  const d = displayAt(win, displays, 'physical');
  return { mode, displayId: d ? d.id : null };
}

class SimDisplay {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, INI);
    this.backupFile = this.file + '.slipstream-backup';
  }

  read() {
    try { return fs.readFileSync(this.file, 'utf8'); } catch { return null; }
  }

  status(displays) {
    const text = this.read();
    return { file: this.file, exists: text !== null, ...describe(text === null ? null : parseWindow(text), displays) };
  }

  // Writes the ini for `display` (needs .physical). The first write keeps a backup of the original.
  apply(display) {
    const text = this.read();
    if (text === null) throw new Error(`${INI} not found in ${this.dir}. Start iRacing once so it creates it.`);
    if (!fs.existsSync(this.backupFile)) fs.writeFileSync(this.backupFile, text);
    fs.writeFileSync(this.file, setWindow(text, display.physical));
  }
}

// iRacing rewrites its ini when the sim quits, so changes only stick while it is closed.
function simRunning() {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `IMAGENAME eq ${SIM_EXE}`, '/NH'], { windowsHide: true }, (err, out) => {
      resolve(!err && String(out).toLowerCase().includes(SIM_EXE.toLowerCase()));
    });
  });
}

module.exports = { SimDisplay, parseWindow, setWindow, displayAt, moveBounds, describe, simRunning, INI };
