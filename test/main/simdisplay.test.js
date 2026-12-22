const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { SimDisplay, parseWindow, setWindow, displayAt, moveBounds, describe } = require('../../src/main/simdisplay');

// a trimmed copy of a real rendererDX11Monitor.ini (CRLF, aligned comments)
const INI = [
  '[Graphics Options]',
  'ShadowQuality=2                                 \t; unrelated',
  '',
  '[Display]',
  'windowedYPos=0                                  \t; Window top left corner in windowed mode',
  'windowedXPos=0                                  \t; Window top left corner in windowed mode',
  'windowedWidth=1920                              \t; windowed mode width',
  'windowedMaximized=0                             \t; Window is maximized in windowed mode',
  'windowedHeight=1080                             \t; windowed mode height',
  'fullScreenWidth=1920                            \t; full screen Window\'s width',
  'fullScreen=1                                    \t; fullscreen?',
  'border=1                                        \t; window border?',
  '',
  '[MonitorSetup]',
  'NumMonitors=1                                   \t; 1 or 3',
  '',
].join('\r\n');

const MAIN = { id: 1, bounds: { x: 0, y: 0, width: 2560, height: 1440 }, physical: { x: 0, y: 0, width: 3840, height: 2160 }, primary: true };
const SIDE = { id: 2, bounds: { x: 3840, y: 0, width: 1920, height: 1080 }, physical: { x: 3840, y: 0, width: 1920, height: 1080 }, primary: false };

test('parseWindow reads the window keys from [Display]', () => {
  assert.deepEqual(parseWindow(INI), { fullScreen: 1, border: 1, x: 0, y: 0, width: 1920, height: 1080, maximized: 0 });
  assert.equal(parseWindow('[Other]\nfoo=1'), null);
  // found by its keys, whatever the section is called
  assert.equal(parseWindow('[Window]\nfullScreen=0\nborder=0\n').border, 0);
});

test('setWindow makes a borderless window over the rect and keeps everything else', () => {
  const out = setWindow(INI, SIDE.physical);
  assert.deepEqual(parseWindow(out), { fullScreen: 0, border: 0, x: 3840, y: 0, width: 1920, height: 1080, maximized: 0 });
  const a = INI.split('\r\n'), b = out.split('\r\n');
  assert.equal(b.length, a.length, 'same lines, CRLF kept');
  assert.ok(b.includes('fullScreenWidth=1920                            \t; full screen Window\'s width'));
  assert.ok(b.includes('NumMonitors=1                                   \t; 1 or 3'));
  // comments stay in their column
  const col = (l) => l.indexOf('\t;');
  assert.equal(col(b.find((l) => l.startsWith('windowedXPos='))), col(a.find((l) => l.startsWith('windowedXPos='))));
});

test('setWindow adds missing keys, and a [Display] section when there is none', () => {
  const out = setWindow('[Display]\nfullScreen=1\n[Next]\nx=1\n', { x: 10, y: 20, width: 800, height: 600 });
  assert.deepEqual(parseWindow(out), { fullScreen: 0, border: 0, x: 10, y: 20, width: 800, height: 600, maximized: 0 });
  assert.match(out, /\[Next\]\nx=1/);
  const fresh = setWindow('[Other]\na=1\n', { x: 0, y: 0, width: 1, height: 1 });
  assert.match(fresh, /^\[Other\]\na=1\n\n\[Display\]\n/);
  assert.equal(parseWindow(fresh).border, 0);
});

test('displayAt picks the display holding the center, else the nearest', () => {
  const ds = [MAIN, SIDE];
  assert.equal(displayAt({ x: 4000, y: 100, width: 300, height: 200 }, ds).id, 2);
  assert.equal(displayAt({ x: 2500, y: 100, width: 100, height: 100 }, ds).id, 1);
  assert.equal(displayAt({ x: 9000, y: 0, width: 10, height: 10 }, ds).id, 2);
  assert.equal(displayAt({ x: 3900, y: 0, width: 10, height: 10 }, ds, 'physical').id, 2);
});

test('moveBounds keeps size and the position relative to the free space', () => {
  const from = MAIN.bounds, to = SIDE.bounds;
  assert.deepEqual(moveBounds({ x: 0, y: 0, width: 400, height: 300 }, from, to), { x: 3840, y: 0, width: 400, height: 300 });
  // hugging the bottom-right corner stays there on the smaller screen
  assert.deepEqual(moveBounds({ x: 2160, y: 1140, width: 400, height: 300 }, from, to), { x: 5360, y: 780, width: 400, height: 300 });
  // centered stays centered
  assert.deepEqual(moveBounds({ x: 1080, y: 570, width: 400, height: 300 }, from, to), { x: 4600, y: 390, width: 400, height: 300 });
  // bigger than the target: pinned to its top-left
  assert.equal(moveBounds({ x: 500, y: 0, width: 2000, height: 100 }, from, to).x, 3840);
});

test('describe reports fullscreen / bordered / borderless and the monitor', () => {
  const ds = [MAIN, SIDE];
  assert.deepEqual(describe(null, ds), { mode: 'missing', displayId: null });
  assert.deepEqual(describe(parseWindow(INI), ds), { mode: 'fullscreen', displayId: null });
  assert.deepEqual(describe(parseWindow(setWindow(INI, SIDE.physical)), ds), { mode: 'borderless', displayId: 2 });
  assert.deepEqual(describe({ fullScreen: 0, border: 1, x: 0, y: 0, width: 1920, height: 1080, maximized: 0 }, ds), { mode: 'bordered', displayId: 1 });
});

test('SimDisplay.apply writes the ini and backs up the original once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slipstream-simdisplay-'));
  const sd = new SimDisplay(dir);
  assert.equal(sd.status([MAIN, SIDE]).exists, false);
  assert.throws(() => sd.apply(SIDE), /Start iRacing once/);
  fs.writeFileSync(sd.file, INI);
  sd.apply(SIDE);
  assert.deepEqual(sd.status([MAIN, SIDE]), { file: sd.file, exists: true, mode: 'borderless', displayId: 2 });
  sd.apply(MAIN);
  assert.equal(fs.readFileSync(sd.backupFile, 'utf8'), INI, 'backup is the untouched original');
  assert.equal(sd.status([MAIN, SIDE]).displayId, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});
