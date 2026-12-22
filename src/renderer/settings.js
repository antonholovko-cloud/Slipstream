(function () {
  const R = window.Registry;
  const api = window.api;
  let cfg = null;
  let status = {};
  let hotkeyErrors = [];
  let displays = [];
  let page = new URLSearchParams(location.search).get('page') || 'home';
  let localEchoes = 0;
  let update = null; // updater state from the main process

  const $ = (s, el = document) => el.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const profile = () => cfg.profiles[cfg.activeProfile];
  const ov = (id) => profile().overlays[id];
  const keyLabel = (acc) => String(acc || '').replace(/CommandOrControl/g, 'Ctrl');

  function setOverlay(id, patch) { localEchoes++; Object.assign(ov(id), patch); return api.invoke('settings:setOverlay', id, patch); }
  function setGlobal(patch) { localEchoes++; Object.assign(cfg.global, patch); return api.invoke('settings:setGlobal', patch); }

  // ---------------- nav ----------------
  function renderNav() {
    $('#profile-name').textContent = (appVersion ? `v${appVersion} · ` : '') + 'Profile: ' + profile().name;
    const main = [['home', '▦', 'Overview'], ['appearance', '🎨', 'Appearance'], ['general', '⚙', 'General & hotkeys'], ['classes', '🏷', 'Class splits'], ['profiles', '💾', 'Layouts & profiles'], ['stats', '⏱', 'Lap stats']];
    $('#nav-main').innerHTML = main.map(([id, ico, label]) => `<a data-page="${id}" class="${page === id ? 'active' : ''}"><span class="ico">${ico}</span><span class="grow">${label}</span></a>`).join('');
    $('#nav-overlays').innerHTML = R.OVERLAYS.map((d) => {
      const on = ov(d.id).enabled;
      return `<a data-page="ov:${d.id}" class="${page === 'ov:' + d.id ? 'active' : ''} ${on ? '' : 'off'}"><span class="ico">${d.icon}</span><span class="grow">${d.name}</span>
        <label class="sw" data-toggle="${d.id}"><input type="checkbox" ${on ? 'checked' : ''}><span></span></label></a>`;
    }).join('');
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('.nonav')) return;
    const tg = e.target.closest('[data-toggle]');
    if (tg) {
      if (e.target.tagName === 'INPUT') {
        const id = tg.dataset.toggle;
        setOverlay(id, { enabled: e.target.checked }).then(() => { renderNav(); if (page === 'home' || page === 'ov:' + id) renderPage(); });
      }
      return;
    }
    const a = e.target.closest('[data-page]');
    if (a) { page = a.dataset.page; renderNav(); renderPage(); }
  });

  // Demo preview on = data source "auto" (simulated race while iRacing isn't running);
  // off = "iracing" only, so overlays never show fake data.
  function renderDemoToggle() {
    const el = $('#demo-toggle');
    if (el && cfg) el.checked = cfg.global.dataSource !== 'iracing';
  }
  $('#demo-toggle').onchange = (e) => {
    setGlobal({ dataSource: e.target.checked ? 'auto' : 'iracing' });
    if (page === 'general') renderPage();
  };

  function renderStatus() {
    renderDemoToggle();
    const s = status;
    const el = $('#status');
    el.className = 'pill ' + (s.source === 'iracing' ? 'live' : s.source === 'demo' ? 'demo' : '');
    el.innerHTML = `<i></i>${s.source === 'iracing' ? `Connected to iRacing${s.track ? ' · ' + esc(s.track) : ''}${s.session ? ' · ' + esc(s.session) : ''}` : s.source === 'demo' ? 'Demo data (iRacing not running)' : 'Waiting for iRacing…'}`;
    const be = $('#btn-edit');
    be.textContent = s.editMode ? '✓ Done editing' : '✥ Edit layout';
    be.classList.toggle('on', !!s.editMode);
    $('#btn-hide').textContent = s.hidden ? '👁 Show overlays' : '🙈 Hide overlays';
  }

  function renderSaved() {
    const el = $('#saved');
    if (!lastSaved) { el.textContent = '✓ Changes save automatically'; return; }
    el.textContent = '✓ Saved ' + new Date(lastSaved).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    el.classList.remove('pulse');
    void el.offsetWidth;
    el.classList.add('pulse');
  }
  $('#btn-edit').onclick = () => api.invoke('settings:setEditMode', !status.editMode);
  $('#btn-hide').onclick = () => api.invoke('settings:setHidden', !status.hidden);

  // ---------------- field builders ----------------
  function field(f, value, onChange) {
    const wrap = h(`<div class="field"><label>${esc(f.label)}</label><div class="ctl"></div></div>`);
    const ctl = $('.ctl', wrap);
    switch (f.type) {
      case 'bool': {
        const el = h(`<label class="sw"><input type="checkbox" ${value ? 'checked' : ''}><span></span></label>`);
        $('input', el).onchange = (e) => onChange(e.target.checked);
        ctl.append(el);
        break;
      }
      case 'number': {
        const el = h(`<input type="number" min="${f.min ?? ''}" max="${f.max ?? ''}" step="${f.step ?? 1}" value="${value}">`);
        el.oninput = () => { const v = parseFloat(el.value); if (Number.isFinite(v)) onChange(Math.max(f.min ?? -Infinity, Math.min(f.max ?? Infinity, v))); };
        ctl.append(el);
        break;
      }
      case 'range': {
        // slider plus an editable number box, kept in sync
        const el = h(`<input type="range" min="${f.min}" max="${f.max}" step="${f.step ?? 1}" value="${value}">`);
        const box = h(`<input type="number" class="rangebox" min="${f.min}" max="${f.max}" step="${f.step ?? 1}" value="${value}">`);
        el.oninput = () => { box.value = el.value; onChange(parseFloat(el.value)); };
        box.oninput = () => {
          const v = parseFloat(box.value);
          if (!Number.isFinite(v)) return;
          const c = Math.max(f.min, Math.min(f.max, v));
          el.value = c;
          onChange(c);
        };
        box.onblur = () => { box.value = el.value; };
        ctl.append(el, box);
        break;
      }
      case 'color': {
        const el = h(`<input type="color" value="${value || '#e11d48'}">`);
        el.oninput = () => onChange(el.value);
        ctl.append(el);
        if (f.allowEmpty) {
          const clr = h(`<button class="btn small ghost" title="Use theme color">${value ? 'Reset' : 'Theme'}</button>`);
          clr.onclick = () => { onChange(''); clr.textContent = 'Theme'; };
          el.addEventListener('input', () => { clr.textContent = 'Reset'; });
          ctl.append(clr);
        }
        break;
      }
      case 'select': {
        const el = h(`<select>${f.options.map((o) => `<option value="${esc(o.value)}" ${o.value === value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`);
        el.onchange = () => onChange(el.value);
        ctl.append(el);
        break;
      }
      case 'text': {
        const el = h(`<input type="text" value="${esc(value)}">`);
        el.oninput = () => onChange(el.value);
        ctl.append(el);
        break;
      }
      case 'columns':
        return columnsEditor(f, value, onChange);
      default: break;
    }
    return wrap;
  }

  // Drag-and-drop reorderable column list with toggles.
  function columnsEditor(f, value, onChange) {
    const wrap = h(`<div class="field" style="flex-direction:column;align-items:stretch"><label>${esc(f.label)} <span style="color:var(--dim);font-size:12px">— drag to reorder</span></label><div class="cols"></div></div>`);
    const list = $('.cols', wrap);
    let cols = value.map((c) => ({ ...c }));
    const label = (id) => (f.columns.find((c) => c.id === id) || {}).label || id;
    const commit = () => { onChange(cols.map((c) => ({ ...c }))); draw(); };
    let dragFrom = -1;
    function draw() {
      list.innerHTML = '';
      cols.forEach((c, i) => {
        const it = h(`<div class="col-item ${c.on ? '' : 'off'}" draggable="true">
          <span class="handle">⋮⋮</span>
          <label class="sw"><input type="checkbox" ${c.on ? 'checked' : ''}><span></span></label>
          <span class="grow">${esc(label(c.id))}</span>
          <button title="Move up">▲</button><button title="Move down">▼</button></div>`);
        $('input', it).onchange = (e) => { c.on = e.target.checked; commit(); };
        const [up, down] = it.querySelectorAll('button');
        up.onclick = () => { if (i > 0) { [cols[i - 1], cols[i]] = [cols[i], cols[i - 1]]; commit(); } };
        down.onclick = () => { if (i < cols.length - 1) { [cols[i + 1], cols[i]] = [cols[i], cols[i + 1]]; commit(); } };
        it.addEventListener('dragstart', () => { dragFrom = i; it.classList.add('dragging'); });
        it.addEventListener('dragend', () => it.classList.remove('dragging'));
        it.addEventListener('dragover', (e) => { e.preventDefault(); it.classList.add('over'); });
        it.addEventListener('dragleave', () => it.classList.remove('over'));
        it.addEventListener('drop', (e) => {
          e.preventDefault();
          if (dragFrom < 0 || dragFrom === i) return;
          const [m] = cols.splice(dragFrom, 1);
          cols.splice(i, 0, m);
          dragFrom = -1;
          commit();
        });
        list.append(it);
      });
    }
    draw();
    return wrap;
  }

  function card(title, children, grid = true) {
    const c = h(`<div class="card">${title ? `<h2>${esc(title)}</h2>` : ''}<div class="${grid ? 'grid2' : ''}"></div></div>`);
    const body = c.lastElementChild;
    for (const ch of children) if (ch) body.append(ch);
    return c;
  }

  // ---------------- pages ----------------
  function renderPage() {
    const el = $('#page');
    const scroll = el.scrollTop;
    el.innerHTML = '';
    if (page === 'home') pageHome(el);
    else if (page === 'appearance') pageAppearance(el);
    else if (page === 'general') pageGeneral(el);
    else if (page === 'profiles') pageProfiles(el);
    else if (page === 'classes') pageClasses(el);
    else if (page === 'stats') pageStats(el);
    else if (page.startsWith('ov:')) pageOverlay(el, page.slice(3));
    el.scrollTop = scroll;
  }

  function screenMap() {
    const all = displays.length ? displays : [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }];
    const minX = Math.min(...all.map((d) => d.bounds.x)), minY = Math.min(...all.map((d) => d.bounds.y));
    const maxX = Math.max(...all.map((d) => d.bounds.x + d.bounds.width)), maxY = Math.max(...all.map((d) => d.bounds.y + d.bounds.height));
    const W = maxX - minX, H = maxY - minY;
    const scr = h(`<div class="screen" style="aspect-ratio:${W}/${H}"></div>`);
    for (const d of all) {
      scr.append(h(`<div style="position:absolute;border:1px dashed #1e293b;left:${((d.bounds.x - minX) / W) * 100}%;top:${((d.bounds.y - minY) / H) * 100}%;width:${(d.bounds.width / W) * 100}%;height:${(d.bounds.height / H) * 100}%"></div>`));
    }
    for (const d of R.OVERLAYS) {
      const s = ov(d.id), b = s.bounds;
      const box = h(`<div class="box ${s.enabled ? '' : 'off'}" data-page="ov:${d.id}" title="${esc(d.name)}" style="left:${((b.x - minX) / W) * 100}%;top:${((b.y - minY) / H) * 100}%;width:${(b.width / W) * 100}%;height:${(b.height / H) * 100}%">${d.icon} ${esc(d.name)}</div>`);
      scr.append(box);
    }
    return scr;
  }

  function pageHome(el) {
    el.append(h(`<div><h1>Overview</h1><p class="lead">Turn overlays on, then press <b>Edit layout</b> (or <kbd>${esc(keyLabel(cfg.global.hotkeys.toggleEdit))}</kbd>) to drag and resize them on screen. Arrow keys nudge the focused overlay, <kbd>Shift</kbd> for 10px, <kbd>Ctrl</kbd> to resize.</p></div>`));
    const ub = updateBanner();
    if (ub) el.append(ub);
    el.append(h(`<div class="tip">💡 Run iRacing in <b>Borderless / Windowed</b> mode — overlays can't be drawn over exclusive fullscreen. While iRacing isn't running, overlays show a demo race whenever this window is open or edit mode is on. Turn off <b>Demo preview</b> at the top to never see demo data.</div>`));
    el.append(screenMap());
    const grid = h('<div class="overview"></div>');
    for (const d of R.OVERLAYS) {
      const s = ov(d.id);
      const card = h(`<div class="ov" data-page="ov:${d.id}"><div class="t"><span>${d.icon}</span><span class="grow">${esc(d.name)}</span>
        <label class="sw" data-toggle="${d.id}"><input type="checkbox" ${s.enabled ? 'checked' : ''}><span></span></label></div><p>${esc(d.description)}</p>
        <div class="quick nonav">
          <label>Opacity</label><input type="range" min="10" max="100" step="1" data-k="opacity" value="${s.opacity ?? 100}"><span>${s.opacity ?? 100}%</span>
          <label>Background</label><input type="range" min="0" max="100" step="1" data-k="bgOpacity" value="${s.bgOpacity ?? 85}"><span>${s.bgOpacity ?? 85}%</span>
        </div></div>`);
      for (const r of card.querySelectorAll('.quick input')) {
        r.oninput = () => { r.nextElementSibling.textContent = r.value + '%'; setOverlay(d.id, { [r.dataset.k]: +r.value }); };
      }
      grid.append(card);
    }
    el.append(grid);
  }

  // ---------------- updates ----------------
  const UPDATE_WHY = 'Slipstream asks GitHub, where it is published, whether a newer version exists: once at start and every 6 hours. Nothing about you or your PC is sent.';

  function updateText(u) {
    if (!u) return '';
    switch (u.status) {
      case 'checking': return 'Checking for updates…';
      case 'none': return `You have the latest version (${esc(u.current)}).`;
      case 'downloading': return `Downloading version ${esc(u.version)}… ${u.percent || 0}%`;
      case 'ready': return `Version <b>${esc(u.version)}</b> is downloaded and installs when you quit Slipstream.`;
      case 'available': return `Version <b>${esc(u.version)}</b> is available.`;
      case 'error': return `Couldn't check for updates: ${esc(u.error)}`;
      default: return `Version ${esc(u.current)}.`;
    }
  }

  function updateAction(u) {
    if (!u) return null;
    if (u.status === 'ready') return ['Restart and update now', 'install'];
    if (u.status === 'available') return ['Download ' + u.version, 'install'];
    if (['idle', 'none', 'error'].includes(u.status)) return ['Check now', 'check'];
    return null;
  }

  function actionButton(u, cls) {
    const a = updateAction(u);
    if (!a) return null;
    const b = h(`<button class="btn ${cls}">${esc(a[0])}</button>`);
    b.onclick = () => api.invoke('settings:update', a[1]);
    return b;
  }

  // Overview: ask once whether to check automatically; later, show a ready/available update.
  function updateBanner() {
    if (cfg.global.autoUpdate === null || cfg.global.autoUpdate === undefined) {
      const box = h(`<div class="tip update"><b>Keep Slipstream up to date?</b><br>${UPDATE_WHY}
        You can change this any time in <i>General &amp; hotkeys</i>.<div class="row"></div></div>`);
      const yes = h('<button class="btn primary small">Yes, check for updates</button>');
      const no = h('<button class="btn small">No thanks</button>');
      yes.onclick = () => setGlobal({ autoUpdate: true }).then(renderPage);
      no.onclick = () => setGlobal({ autoUpdate: false }).then(renderPage);
      $('.row', box).append(yes, no);
      return box;
    }
    if (update && (update.status === 'ready' || update.status === 'available')) {
      const box = h(`<div class="tip update">⬆ ${updateText(update)}<div class="row"></div></div>`);
      const b = actionButton(update, 'primary small');
      if (b) $('.row', box).append(b);
      return box;
    }
    return null;
  }

  function updatesCard() {
    const g = cfg.global;
    const u = update;
    const kindNote = !u ? '' : u.kind === 'portable'
      ? 'You are using the portable version: Slipstream tells you when an update is out, and you download it yourself.'
      : u.kind === 'dev' ? 'Running from source: updates are only checked, never installed.'
      : 'Updates download in the background and install when you quit Slipstream.';
    const info = h(`<div class="updinfo"><p>${updateText(u)}</p><p class="dim">${kindNote} ${UPDATE_WHY}</p><div class="row"></div></div>`);
    const b = actionButton(u, 'small');
    if (b) $('.row', info).append(b);
    const rel = h('<button class="btn small ghost">Release notes</button>');
    rel.onclick = () => api.invoke('settings:update', 'notes');
    $('.row', info).append(rel);
    return card('Updates', [
      field({ label: 'Check for updates automatically', type: 'bool' }, g.autoUpdate === true, (v) => setGlobal({ autoUpdate: v })),
      info,
    ], false);
  }

  // ---------------- iRacing monitor ----------------
  const displayName = (d, i) => `${i + 1}: ${d.label || 'Display ' + (i + 1)} (${(d.physical || d.bounds).width}×${(d.physical || d.bounds).height}${d.primary ? ', main' : ''})`;
  let monitorMove = true; // "move overlays too", remembered while the window is open

  function simStatusText(st) {
    if (!st) return 'Checking iRacing\'s display settings…';
    if (!st.exists) return `iRacing's display settings weren't found (${esc(st.file)}). Start iRacing once so it creates them.`;
    const i = displays.findIndex((d) => d.id === st.displayId);
    const where = i >= 0 ? ` on monitor <b>${esc(displayName(displays[i], i))}</b>` : '';
    if (st.mode === 'fullscreen') return 'iRacing currently runs in <b>exclusive fullscreen</b> (overlays can\'t be drawn over it).';
    if (st.mode === 'bordered') return `iRacing currently runs in a <b>window with a title bar</b>${where}.`;
    return `iRacing currently runs as a <b>borderless window</b>${where}.`;
  }

  function monitorCard() {
    const body = h(`<div class="updinfo"><p class="sim-status">${simStatusText(null)}</p><div class="sim-fields grid2"></div><div class="row"></div><p class="sim-result"></p>
      <p class="dim">Slipstream sets iRacing to a borderless window that fills the monitor you pick. Close iRacing first: it rewrites these settings when it quits.
      The first change keeps a backup of iRacing's original file next to it.</p></div>`);
    let pick = (displays.find((d) => !d.primary) || displays[0] || {}).id;
    const opts = displays.map((d, i) => ({ value: String(d.id), label: displayName(d, i) }));
    const sel = field({ label: 'Run iRacing on', type: 'select', options: opts }, String(pick), (v) => { pick = Number(v); });
    const mv = field({ label: 'Move overlays to this monitor too (all profiles)', type: 'bool' }, monitorMove, (v) => { monitorMove = v; });
    $('.sim-fields', body).append(sel, mv);
    const btn = h('<button class="btn small primary">Put iRacing on this monitor</button>');
    const result = $('.sim-result', body);
    const show = (st) => { $('.sim-status', body).innerHTML = simStatusText(st); };
    btn.onclick = async () => {
      btn.disabled = true;
      const move = monitorMove;
      if (move) localEchoes++; // moved overlays come back as a config push; keep this page (and its message) as is
      const r = await api.invoke('settings:setSimDisplay', pick, move);
      if (move && !(r && r.ok) && localEchoes > 0) localEchoes--;
      btn.disabled = false;
      if (!r || !r.ok) { result.className = 'sim-result warnbox'; result.textContent = '⚠ ' + ((r && r.error) || 'Could not change iRacing\'s settings.'); return; }
      result.className = 'sim-result ok';
      result.textContent = 'Done. iRacing opens on this monitor next time you start it.' + (r.moved ? ` Moved ${r.moved} overlay position${r.moved === 1 ? '' : 's'}.` : '');
      show(r.status);
    };
    if (!displays.length) btn.disabled = true;
    $('.row', body).append(btn);
    api.invoke('settings:simDisplay').then((st) => {
      show(st);
      if (st && st.exists === false) btn.disabled = true;
    });
    return card('iRacing monitor', [body], false);
  }

  function pageOverlay(el, id) {
    const d = R.byId(id);
    const s = ov(id);
    const head = h(`<div><h1>${d.icon} ${esc(d.name)} <label class="sw" data-toggle="${id}"><input type="checkbox" ${s.enabled ? 'checked' : ''}><span></span></label></h1><p class="lead">${esc(d.description)}</p></div>`);
    el.append(head);

    // layout
    const b = s.bounds;
    const setB = (k) => (v) => { const nb = { ...ov(id).bounds, [k]: Math.round(v) }; setOverlay(id, { bounds: nb }); };
    const layout = card('Position & size', [
      field({ label: 'X', type: 'number', step: 1 }, b.x, setB('x')),
      field({ label: 'Y', type: 'number', step: 1 }, b.y, setB('y')),
      field({ label: 'Width', type: 'number', min: 60, max: 4000 }, b.width, setB('width')),
      field({ label: 'Height', type: 'number', min: 30, max: 3000 }, b.height, setB('height')),
    ]);
    const tools = h('<div class="row" style="padding:6px 0 12px"></div>');
    const center = h('<button class="btn small">Center on primary screen</button>');
    center.onclick = () => {
      const p = displays.find((x) => x.primary) || { bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
      const cur = ov(id).bounds;
      setOverlay(id, { bounds: { ...cur, x: Math.round(p.bounds.x + (p.bounds.width - cur.width) / 2), y: Math.round(p.bounds.y + (p.bounds.height - cur.height) / 2) } }).then(renderPage);
    };
    const def = h('<button class="btn small">Default size & position</button>');
    def.onclick = () => setOverlay(id, { bounds: { ...d.bounds } }).then(renderPage);
    const reset = h('<button class="btn small danger">Reset all settings</button>');
    reset.onclick = () => { if (confirm(`Reset ${d.name} to defaults?`)) { localEchoes++; api.invoke('settings:resetOverlay', id).then(reload); } };
    tools.append(center, def, reset);
    layout.append(tools);
    el.append(layout);

    const specific = d.schema.filter((f) => f.type !== 'columns');
    const cols = d.schema.filter((f) => f.type === 'columns');
    for (const f of cols) el.append(card('', [field(f, s[f.key], (v) => setOverlay(id, { [f.key]: v }))], false));
    if (specific.length) el.append(card('Options', specific.map((f) => field(f, s[f.key], (v) => setOverlay(id, { [f.key]: v })))));
    el.append(card('Appearance & visibility', R.COMMON_SCHEMA.map((f) => field(f, s[f.key], (v) => setOverlay(id, { [f.key]: v })))));
  }

  function pageAppearance(el) {
    const g = cfg.global;
    el.append(h('<div><h1>Appearance</h1><p class="lead">Pick a theme, then fine-tune any color. Changes apply to all overlays live; per-overlay scale, opacity and accent are on each overlay\'s page.</p></div>'));
    const themes = h('<div class="themes"></div>');
    for (const [key, t] of Object.entries(R.THEMES)) {
      const el2 = h(`<div class="theme ${g.theme === key ? 'active' : ''}"><div class="sw8">${['bg', 'header', 'accent', 'player', 'purple', 'green', 'red', 'text'].map((k) => `<i style="background:${t[k]}"></i>`).join('')}</div><b style="font-family:${t.font}">${esc(t.name)}</b></div>`);
      el2.onclick = () => setGlobal({ theme: key, themeOverrides: {} }).then(() => renderPage());
      themes.append(el2);
    }
    el.append(card('Theme', [themes], false));

    const base = R.THEMES[g.theme] || R.THEMES.carbon;
    const ovr = g.themeOverrides || {};
    const colorKeys = [['bg', 'Background'], ['bgAlt', 'Alternate row'], ['header', 'Header'], ['text', 'Text'], ['dim', 'Secondary text'], ['accent', 'Accent'], ['player', 'My car highlight'], ['purple', 'Fastest lap'], ['green', 'Positive / gain'], ['red', 'Negative / loss'], ['yellow', 'Warning'], ['blue', 'Info']];
    const setO = (k) => (v) => { const o = { ...(cfg.global.themeOverrides || {}), [k]: v }; setGlobal({ themeOverrides: o }); };
    el.append(card('Colors', colorKeys.map(([k, label]) => field({ label, type: 'color' }, ovr[k] || base[k], setO(k)))));
    el.append(card('Transparency', [
      field({ label: 'Master opacity (%): applies to all overlays on top of their own setting', type: 'range', min: 10, max: 100, step: 1 }, g.masterOpacity ?? 100, (v) => setGlobal({ masterOpacity: v })),
    ]));
    el.append(card('Typography & shape', [
      field({ label: 'Font', type: 'select', options: [{ value: '', label: `Theme default (${base.font})` }].concat(R.FONTS.map((f) => ({ value: f, label: f }))) }, g.font || '', (v) => setGlobal({ font: v })),
      field({ label: 'Corner radius', type: 'range', min: 0, max: 20, step: 1 }, ovr.radius ?? base.radius, setO('radius')),
    ]));
    const rst = h('<button class="btn small danger">Reset color overrides</button>');
    rst.onclick = () => setGlobal({ themeOverrides: {} }).then(renderPage);
    el.append(rst);
  }

  function hotkeyField(label, key) {
    const wrap = h(`<div class="field"><label>${esc(label)}</label><div class="ctl"><button class="btn hk"></button><button class="btn small ghost" title="Clear">✕</button></div></div>`);
    const [btn, clr] = wrap.querySelectorAll('button');
    btn.textContent = keyLabel(cfg.global.hotkeys[key]) || '— none —';
    btn.onclick = () => {
      btn.classList.add('rec');
      btn.textContent = 'Press keys… (Esc to cancel)';
      const onKey = (e) => {
        e.preventDefault();
        if (e.key === 'Escape') { done(); return; }
        if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
        const parts = [];
        if (e.ctrlKey) parts.push('CommandOrControl');
        if (e.altKey) parts.push('Alt');
        if (e.shiftKey) parts.push('Shift');
        let k = e.code.startsWith('Key') ? e.code.slice(3) : e.code.startsWith('Digit') ? e.code.slice(5) : e.code.startsWith('Numpad') ? 'num' + e.code.slice(6).toLowerCase() : e.key.length === 1 ? e.key.toUpperCase() : e.key;
        if (k === ' ') k = 'Space';
        parts.push(k);
        setGlobal({ hotkeys: { ...cfg.global.hotkeys, [key]: parts.join('+') } });
        done();
      };
      const done = () => { window.removeEventListener('keydown', onKey, true); btn.classList.remove('rec'); btn.textContent = keyLabel(cfg.global.hotkeys[key]) || '— none —'; };
      window.addEventListener('keydown', onKey, true);
    };
    clr.onclick = () => { setGlobal({ hotkeys: { ...cfg.global.hotkeys, [key]: '' } }).then(renderPage); };
    return wrap;
  }

  function pageGeneral(el) {
    const g = cfg.global;
    el.append(h('<div><h1>General</h1><p class="lead">Data source, units and global hotkeys.</p></div>'));
    el.append(updatesCard());
    el.append(card('Data', [
      field({ label: 'Data source', type: 'select', options: [{ value: 'auto', label: 'Auto (iRacing, demo while editing)' }, { value: 'iracing', label: 'iRacing only' }, { value: 'demo', label: 'Demo data always' }] }, g.dataSource, (v) => setGlobal({ dataSource: v })),
      field({ label: 'Units (fuel, temperatures)', type: 'select', options: [{ value: 'auto', label: 'Follow iRacing setting' }, { value: 'metric', label: 'Metric' }, { value: 'imperial', label: 'Imperial' }] }, g.units, (v) => setGlobal({ units: v })),
      field({ label: 'Speed unit (all overlays)', type: 'select', options: [{ value: 'auto', label: 'Same as units above' }, { value: 'kmh', label: 'km/h' }, { value: 'mph', label: 'mph' }] }, g.speedUnit || 'auto', (v) => setGlobal({ speedUnit: v })),
      field({ label: 'Hide overlays when not driving (garage, setup screen, menus)', type: 'bool' }, g.hideWhenNotDriving, (v) => setGlobal({ hideWhenNotDriving: v })),
      field({ label: 'Hide overlays when stopped in the pits (each overlay can override this on its own page)', type: 'bool' }, g.hideWhenStoppedInPits, (v) => setGlobal({ hideWhenStoppedInPits: v })),
      field({ label: 'Show overlays while watching replays / spectating', type: 'bool' }, g.showInReplays, (v) => setGlobal({ showInReplays: v })),
      field({ label: 'Follow camera car in replays / spectating', type: 'bool' }, g.focusCamCar, (v) => setGlobal({ focusCamCar: v })),
      field({ label: 'Snap to grid while dragging (px, 0 = off)', type: 'number', min: 0, max: 50 }, g.snapToGrid, (v) => setGlobal({ snapToGrid: v })),
    ]));
    const hk = card('Hotkeys (global)', [
      hotkeyField('Toggle edit layout', 'toggleEdit'),
      hotkeyField('Show / hide all overlays', 'toggleVisible'),
      hotkeyField('Open settings', 'openSettings'),
      hotkeyField('Next profile', 'nextProfile'),
      hotkeyField('Switch km/h / mph', 'toggleSpeedUnit'),
    ]);
    if (hotkeyErrors.length) hk.append(h(`<div class="warnbox">⚠ ${hotkeyErrors.map(esc).join('<br>')}</div>`));
    el.append(hk);
    el.append(monitorCard());
    const maps = Object.keys(cfg.trackMaps || {});
    const tm = card('Learned track maps', [h(`<div style="padding:10px 0;color:var(--dim)">${maps.length} track(s) learned. The map is recorded automatically during your first clean lap on a track.</div>`)], false);
    const forget = h('<button class="btn small danger" style="margin-bottom:12px">Forget all track maps</button>');
    forget.onclick = () => { if (confirm('Forget all learned track maps?')) api.invoke('settings:forgetTrack', '*').then(reload); };
    tm.append(forget);
    el.append(tm);
    el.append(h(`<p style="color:var(--dim);font-size:12px">Settings file: ${esc(cfgPath)}</p>`));
  }

  // League class splits, e.g. GT3 -> GT3 Pro / GT3 Am (rules are applied in src/main/classes.js).
  const MATCH_OPTS = [
    { value: 'numbers', label: 'Car number range' },
    { value: 'drivers', label: 'Driver list' },
    { value: 'irating', label: 'iRating range' },
    { value: 'rest', label: 'All other cars' },
  ];
  const SPLIT_COLORS = ['#f97316', '#a855f7', '#22c55e', '#ec4899', '#38bdf8', '#eab308'];
  const newRule = (patch) => ({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), on: true, name: '', color: SPLIT_COLORS[(cfg.global.classSplits || []).length % SPLIT_COLORS.length], from: '', league: '', match: 'numbers', numbers: '', drivers: '', irMin: '', irMax: '', ...patch });

  function pageClasses(el) {
    const rules = () => cfg.global.classSplits || [];
    const save = (list) => setGlobal({ classSplits: list.map((r) => ({ ...r })) }).then(refreshPreview);
    const saveRule = (i, patch) => save(rules().map((r, n) => (n === i ? { ...r, ...patch } : r)));
    const redraw = (p) => p.then(renderPage);

    el.append(h(`<div><h1>Class splits</h1><p class="lead">For leagues that run sub-classes inside one iRacing class, e.g. <b>GT3 Pro</b> and <b>GT3 Am</b>.
      iRacing only knows the car class, so tell Slipstream who belongs where. The Relative, Standings, Delta and Track Map then show positions, gaps, SOF and colors per sub-class.
      Rules are checked from top to bottom and the first match wins; cars that match nothing keep their iRacing class.</p></div>`));

    const list = rules();
    list.forEach((r, i) => {
      const c = h(`<div class="card split ${r.on === false ? 'off' : ''}"><div class="split-head">
        <label class="sw" title="Use this rule"><input type="checkbox" ${r.on !== false ? 'checked' : ''}><span></span></label>
        <input type="color" class="sc" value="${esc(r.color || '#f97316')}" title="Sub-class color">
        <input type="text" class="sn" value="${esc(r.name)}" placeholder="Sub-class name, e.g. GT3 Am">
        <span class="grow"></span>
        <button class="btn small ghost up" title="Check earlier">▲</button><button class="btn small ghost down" title="Check later">▼</button>
        <button class="btn small danger del">Delete</button></div><div class="grid2"></div></div>`);
      $('.split-head input[type=checkbox]', c).onchange = (e) => redraw(saveRule(i, { on: e.target.checked }));
      $('.sc', c).oninput = (e) => saveRule(i, { color: e.target.value });
      $('.sn', c).oninput = (e) => saveRule(i, { name: e.target.value });
      $('.up', c).onclick = () => { if (i > 0) { const l = rules().slice(); [l[i - 1], l[i]] = [l[i], l[i - 1]]; redraw(save(l)); } };
      $('.down', c).onclick = () => { if (i < rules().length - 1) { const l = rules().slice(); [l[i + 1], l[i]] = [l[i], l[i + 1]]; redraw(save(l)); } };
      $('.del', c).onclick = () => { if (confirm(`Delete the sub-class "${r.name || 'unnamed'}"?`)) redraw(save(rules().filter((_, n) => n !== i))); };
      const grid = $('.grid2', c);
      const from = field({ label: 'Split from iRacing class (empty = any class)', type: 'text' }, r.from, (v) => saveRule(i, { from: v }));
      $('input', from).setAttribute('list', 'class-names');
      $('input', from).placeholder = 'e.g. GT3';
      grid.append(from);
      const lg = field({ label: 'Only in league ID (empty = every session)', type: 'text' }, r.league, (v) => saveRule(i, { league: v.trim() }));
      $('input', lg).placeholder = 'any';
      grid.append(lg);
      grid.append(field({ label: 'Car goes in when', type: 'select', options: MATCH_OPTS }, r.match, (v) => redraw(saveRule(i, { match: v }))));
      if (r.match === 'numbers') {
        const f = field({ label: 'Car numbers', type: 'text' }, r.numbers, (v) => saveRule(i, { numbers: v }));
        $('input', f).placeholder = 'e.g. 100-199, 7';
        $('input', f).style.width = '190px';
        grid.append(f);
      } else if (r.match === 'irating') {
        grid.append(field({ label: 'iRating from (empty = no minimum)', type: 'text' }, r.irMin, (v) => saveRule(i, { irMin: v.trim() })));
        grid.append(field({ label: 'iRating below (empty = no maximum)', type: 'text' }, r.irMax, (v) => saveRule(i, { irMax: v.trim() })));
      }
      if (r.match === 'drivers') {
        const f = h(`<div class="field" style="flex-direction:column;align-items:stretch"><label>Drivers: names exactly as in iRacing, customer IDs or team names, one per line</label>
          <textarea rows="5" placeholder="Max Verstappen&#10;123456"></textarea></div>`);
        const ta = $('textarea', f);
        ta.value = r.drivers || '';
        ta.oninput = () => saveRule(i, { drivers: ta.value });
        c.append(f);
      }
      el.append(c);
    });
    if (!list.length) el.append(h('<div class="card"><div style="padding:14px 0;color:var(--dim)">No sub-classes yet. Add one, or start from the Pro / Am preset.</div></div>'));

    const actions = h('<div class="row" style="margin-bottom:18px"></div>');
    const add = h('<button class="btn primary">+ Add sub-class</button>');
    add.onclick = () => redraw(save(rules().concat([newRule()])));
    const preset = h('<button class="btn">Preset: GT3 Pro / Am by car number</button>');
    preset.onclick = () => redraw(save(rules().concat([
      newRule({ name: 'GT3 Pro', color: '#f97316', from: 'GT3', match: 'numbers', numbers: '1-99' }),
      newRule({ name: 'GT3 Am', color: '#a855f7', from: 'GT3', match: 'rest' }),
    ])));
    actions.append(add, preset);
    el.append(actions);

    const pv = h('<div class="card"><h2>Who goes where (current session)</h2><div class="preview"></div></div>');
    el.append(pv);
    el.append(h('<datalist id="class-names"></datalist>'));
    refreshPreview();
  }

  let previewTimer = null;
  function refreshPreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(async () => {
      const box = $('.preview');
      if (!box || page !== 'classes') return;
      const d = await api.invoke('settings:classes', cfg.global.classSplits || []);
      if (!d || !d.drivers.length) {
        box.innerHTML = '<div style="padding:10px 0 14px;color:var(--dim)">Join a session in iRacing (or turn on Demo preview) to see which sub-class every driver lands in.</div>';
        return;
      }
      const names = [...new Set(d.drivers.map((x) => x.baseClass))];
      const dl = $('#class-names');
      if (dl) dl.innerHTML = names.map((n) => `<option value="${esc(n)}">`).join('');
      const sw = (color, name) => `<span class="tagc" style="background:${esc(color)}"></span>${esc(name)}`;
      const rows = d.drivers.slice().sort((a, b) => (parseInt(a.number, 10) || 0) - (parseInt(b.number, 10) || 0)).map((x) => `<tr>
        <td>#${esc(x.number)}</td><td>${esc(x.name)}</td><td class="dim">${esc(x.userId)}</td><td class="dim">${x.irating}</td>
        <td>${sw(x.baseColor, x.baseClass)}</td><td>${x.split ? sw(x.splitColor, x.split) : '<span class="dim">stays</span>'}</td></tr>`).join('');
      const counts = {};
      for (const x of d.drivers) { const k = x.split || x.baseClass; counts[k] = (counts[k] || 0) + 1; }
      box.innerHTML = `<p style="color:var(--dim);font-size:13px;margin:2px 0 8px">League ID of this session: <b>${d.leagueId || 'none (not a league session)'}</b> ·
        ${Object.entries(counts).map(([k, n]) => `${esc(k)}: <b>${n}</b>`).join(' · ')}</p>
        <table class="ptable"><tr><th>No.</th><th>Driver</th><th>Customer ID</th><th>iR</th><th>iRacing class</th><th>Sub-class</th></tr>${rows}</table>`;
    }, 250);
  }

  function pageProfiles(el) {
    el.append(h(`<div><h1>Layouts & profiles</h1><p class="lead">Everything you change (positions, sizes, options, theme) is <b>saved automatically</b> and restored the next time Slipstream starts, including after updates. Each profile is a complete layout: switch with the tray menu or <kbd>${esc(keyLabel(cfg.global.hotkeys.nextProfile))}</kbd>.</p></div>`));

    const cars = h('<div class="card" id="carcard"></div>');
    el.append(cars);
    renderCarCard(cars);

    // save the current layout under a name
    const snap = h(`<div class="card"><h2>Save current layout</h2><div class="row" style="padding:6px 0 14px">
      <input type="text" class="snapname" placeholder="Layout name, e.g. Road race" style="background:var(--panel2);border:1px solid var(--line);border-radius:7px;padding:7px 10px;width:280px">
      <button class="btn primary">💾 Save layout as new profile</button><span class="snapmsg" style="color:var(--dim);font-size:13px"></span></div></div>`);
    const nameIn = $('.snapname', snap);
    const doSnap = () => {
      const name = nameIn.value.trim() || `${profile().name} ${new Date().toLocaleDateString()}`;
      api.invoke('settings:profile', 'snapshot', name).then(() => { $('.snapmsg', snap).textContent = `Saved “${name}”`; });
    };
    $('button', snap).onclick = doSnap;
    nameIn.onkeydown = (e) => { if (e.key === 'Enter') doSnap(); };
    el.append(snap);

    const list = h('<div class="card profiles"></div>');
    for (const [key, p] of Object.entries(cfg.profiles)) {
      const active = key === cfg.activeProfile;
      const row = h(`<div class="prof"><div class="grow"><input value="${esc(p.name)}"></div>${active ? '<span class="badge">Active</span>' : '<button class="btn small sel">Activate</button>'}
        <button class="btn small dup">Duplicate</button><button class="btn small exp">Export</button><button class="btn small danger del">Delete</button></div>`);
      const inp = $('input', row);
      inp.onchange = () => api.invoke('settings:profile', 'rename', key, inp.value);
      const sel = $('.sel', row); if (sel) sel.onclick = () => api.invoke('settings:profile', 'select', key);
      $('.dup', row).onclick = () => api.invoke('settings:profile', 'create', p.name + ' (copy)', key);
      $('.exp', row).onclick = () => api.invoke('settings:profile', 'export', key);
      $('.del', row).onclick = () => { if (Object.keys(cfg.profiles).length > 1 && confirm(`Delete profile "${p.name}"?`)) api.invoke('settings:profile', 'delete', key); };
      list.append(row);
    }
    el.append(list);
    const actions = h('<div class="row"></div>');
    const nw = h('<button class="btn primary">+ New profile</button>');
    nw.onclick = () => api.invoke('settings:profile', 'create', 'Profile ' + (Object.keys(cfg.profiles).length + 1));
    const imp = h('<button class="btn">Import profile…</button>');
    imp.onclick = () => api.invoke('settings:profile', 'import').catch((e) => alert('Import failed: ' + e.message));
    actions.append(nw, imp);
    el.append(actions);

    // full backup / restore
    const bk = h(`<div class="card" style="margin-top:18px"><h2>Backup & restore</h2>
      <p style="color:var(--dim);margin:4px 0 10px;font-size:13px">A backup of your settings is taken automatically every time Slipstream starts (the last 15 are kept).
      You can also export everything (all profiles, theme, hotkeys, learned track maps) to move to another PC.</p>
      <div class="row" style="padding-bottom:10px"><button class="btn exp-all">⬆ Export all settings…</button><button class="btn imp-all">⬇ Import all settings…</button></div>
      <div class="backups"></div></div>`);
    $('.exp-all', bk).onclick = () => api.invoke('settings:profile', 'exportAll');
    $('.imp-all', bk).onclick = () => {
      if (confirm('Replace ALL current settings with the imported file? (A backup of the current settings is taken first.)')) api.invoke('settings:profile', 'importAll').catch((e) => alert('Import failed: ' + e.message));
    };
    const list2 = $('.backups', bk);
    if (!backups.length) list2.append(h('<div style="color:var(--dim);font-size:13px;padding-bottom:10px">No backups yet.</div>'));
    for (const b of backups) {
      const reason = (b.name.match(/-([a-z-]+)\.json$/) || [, ''])[1];
      const row = h(`<div class="prof"><div class="grow" style="font-size:13px">${esc(new Date(b.time).toLocaleString())} <span style="color:var(--dim)">· ${esc(reason)}</span></div><button class="btn small">Restore</button></div>`);
      $('button', row).onclick = () => { if (confirm(`Restore settings from ${new Date(b.time).toLocaleString()}? Your current settings are backed up first.`)) api.invoke('settings:profile', 'restore', b.name); };
      list2.append(row);
    }
    el.append(bk);
    el.append(h(`<p style="color:var(--dim);font-size:12px">Settings file: ${esc(cfgFile)}</p>`));
  }

  // Per-car profiles: the car iRacing reports now, which profile it uses, and every linked car.
  function renderCarCard(el) {
    const name = (key) => (cfg.profiles[key] || {}).name || '?';
    const options = (sel) => Object.entries(cfg.profiles).map(([k, p]) => `<option value="${esc(k)}" ${k === sel ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
    const car = status.car, live = status.source === 'iracing', pick = status.carProfile;
    const linked = Object.entries(cfg.cars || {}).sort((a, b) => a[1].name.localeCompare(b[1].name));
    const fallback = cfg.profiles[cfg.carFallback] ? cfg.carFallback : Object.keys(cfg.profiles)[0];
    let now;
    if (!car) now = 'No car yet: get in a car in iRacing.';
    else {
      const uses = !pick ? 'no car has its own profile yet, so it uses the active one'
        : pick.linked ? `its profile is <b>${esc(name(pick.key))}</b>` : `no profile linked, so it uses the default, <b>${esc(name(pick.key))}</b>`;
      now = `<b>${esc(car.name)}</b>${live ? '' : ' (demo data, never switches)'}: ${uses}.`;
    }
    const mine = car && cfg.cars && cfg.cars[car.id];
    el.innerHTML = `<h2>Per-car profiles</h2>
      <p style="color:var(--dim);margin:4px 0 10px;font-size:13px">Slipstream switches to a car's profile when you get in that car in iRacing.
      A car without one uses the default profile, and ${cfg.global.autoCarProfiles !== false ? 'the first change you make in it (moving, resizing or setting up an overlay) creates a profile for that car, so the default stays as it is' : 'you can link it to the active profile below'}.
      A profile you pick by hand stays until you change car, and takes your changes itself.</p>
      <label class="row" style="gap:8px;font-size:13px;padding-bottom:10px;cursor:pointer"><input type="checkbox" class="auto" ${cfg.global.autoCarProfiles !== false ? 'checked' : ''}>
        Create a profile for a car automatically when I change something in it</label>
      <div class="row" style="padding-bottom:10px;align-items:center;gap:10px;flex-wrap:wrap"><span style="font-size:13px">Current car: ${now}</span>
        ${car && live && !(mine && mine.profile === cfg.activeProfile) ? `<button class="btn small primary link">Use “${esc(profile().name)}” for this car</button>` : ''}</div>
      <table class="ptable cars">${linked.length ? '<tr><th>Car</th><th>Profile</th><th></th></tr>' : ''}
        ${linked.map(([id, c]) => `<tr data-car="${esc(id)}"><td>${esc(c.name)}${car && car.id === id ? ' <span class="badge">Now</span>' : ''}</td>
          <td><select class="prof-sel">${options(c.profile)}</select></td><td><button class="btn small danger unlink">Unlink</button></td></tr>`).join('')}</table>
      ${linked.length ? '' : '<div style="color:var(--dim);font-size:13px;padding-bottom:6px">No cars linked yet.</div>'}
      <div class="row" style="padding:10px 0;align-items:center;gap:10px"><span style="font-size:13px">Default profile for other cars</span><select class="fallback">${options(fallback)}</select></div>`;
    $('.auto', el).onchange = (e) => { setGlobal({ autoCarProfiles: e.target.checked }); renderCarCard(el); };
    const link = $('.link', el);
    if (link) link.onclick = () => api.invoke('settings:profile', 'linkCar', cfg.activeProfile);
    for (const row of el.querySelectorAll('tr[data-car]')) {
      const id = row.dataset.car;
      $('.prof-sel', row).onchange = (e) => api.invoke('settings:profile', 'carProfile', id, e.target.value);
      $('.unlink', row).onclick = () => api.invoke('settings:profile', 'unlinkCar', id);
    }
    $('.fallback', el).onchange = (e) => api.invoke('settings:profile', 'carFallback', e.target.value);
  }

  // ---------------- lap stats ----------------
  // Every session driven in iRacing, from src/main/stats.js. Fastest and average count clean laps only.
  const statsFilter = { track: '', car: '' };
  let statsOpen = null; // the session whose laps are shown
  const SKIES = ['Clear', 'Partly cloudy', 'Mostly cloudy', 'Overcast'];
  const WET = ['', 'Dry', 'Mostly dry', 'Very lightly wet', 'Lightly wet', 'Moderately wet', 'Very wet', 'Extremely wet'];
  function lapStr(t) {
    if (!(t > 0)) return '–';
    const m = Math.floor(t / 60), s = t - m * 60;
    return `${m}:${s.toFixed(3).padStart(6, '0')}`;
  }
  function tempStr(c) {
    if (!Number.isFinite(c)) return '–';
    return cfg.global.units === 'imperial' ? `${Math.round(c * 9 / 5 + 32)}°F` : `${Math.round(c)}°C`;
  }
  const tempRange = (r) => (Math.round(r[0]) === Math.round(r[1]) ? tempStr(r[0]) : `${tempStr(r[0])}–${tempStr(r[1])}`);
  const trackName = (t) => t.name + (t.config ? ` – ${t.config}` : '');
  const row = (html) => h(`<table><tbody>${html}</tbody></table>`).querySelector('tr');
  function conditions(r) {
    const c = r.conditions || {}, sm = r.summary;
    const sky = [SKIES[c.skies], c.wetness > 1 ? WET[c.wetness] : ''].filter(Boolean).join(', ');
    return `Air ${sm.air ? tempRange(sm.air) : tempStr(c.air)} · Track ${sm.trk ? tempRange(sm.trk) : tempStr(c.trk)}${sky ? ` · ${esc(sky)}` : ''}`;
  }

  // drawn from the last list right away (no flicker, scroll kept), then refreshed from main
  let statsCache = null;
  function pageStats(el) {
    api.invoke('stats:list').then((list) => {
      const fresh = list || [];
      if (statsCache && JSON.stringify(fresh) === JSON.stringify(statsCache)) return;
      statsCache = fresh;
      if (page === 'stats') renderPage();
    });
    el.append(h('<div><h1>Lap stats</h1><p class="lead">Every session you drive in iRacing is saved with its track, car, date, conditions and laps. Fastest and average count clean laps only (no off-track, no pit lane). Click a session to see its laps.</p></div>'));
    if (!statsCache) return;
    const all = statsCache;
    if (!all.length) {
      el.append(h('<div class="tip">No laps recorded yet. Drive a lap in iRacing and it shows up here.</div>'));
      return;
    }
    const opts = (key, label) => {
      const seen = new Map();
      for (const r of all) seen.set(r[key].id, key === 'track' ? trackName(r.track) : r.car.name);
      const list = [...seen].sort((a, b) => a[1].localeCompare(b[1]));
      return `<select data-f="${key}"><option value="">All ${label}</option>${list.map(([id, n]) => `<option value="${esc(id)}" ${statsFilter[key] === id ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
    };
    const bar = h(`<div class="statsbar">${opts('track', 'tracks')}${opts('car', 'cars')}<span class="grow"></span><button class="btn small danger" data-del="*">Delete all</button></div>`);
    el.append(bar);
    const rows = all.filter((r) => (!statsFilter.track || r.track.id === statsFilter.track) && (!statsFilter.car || r.car.id === statsFilter.car));

    // personal bests: the fastest clean lap per track and car
    const best = new Map();
    for (const r of rows) {
      if (!(r.summary.fastest > 0)) continue;
      const k = r.track.id + '|' + r.car.id, b = best.get(k);
      if (!b || r.summary.fastest < b.summary.fastest) best.set(k, r);
    }
    if (best.size) {
      const pb = h('<div class="card"><h2>Personal bests</h2><table class="stats"><thead><tr><th>Track</th><th>Car</th><th class="num">Fastest</th><th>Set on</th><th>Conditions</th></tr></thead><tbody></tbody></table></div>');
      const tb = pb.querySelector('tbody');
      for (const r of [...best.values()].sort((a, b) => trackName(a.track).localeCompare(trackName(b.track)))) {
        tb.append(row(`<tr><td>${esc(trackName(r.track))}</td><td>${esc(r.car.name)}</td><td class="num"><b>${lapStr(r.summary.fastest)}</b></td><td>${esc(new Date(r.date).toLocaleDateString())}</td><td class="dim">${conditions(r)}</td></tr>`));
      }
      el.append(pb);
    }

    const sc = h(`<div class="card"><h2>Sessions (${rows.length})</h2><table class="stats"><thead><tr><th>Date</th><th>Track</th><th>Car</th><th>Session</th><th>Conditions</th><th class="num">Laps</th><th class="num">Fastest</th><th class="num">Average</th><th></th></tr></thead><tbody></tbody></table></div>`);
    const tb = sc.querySelector('tbody');
    for (const r of rows) {
      const sm = r.summary, d = new Date(r.date);
      tb.append(row(`<tr class="sess ${statsOpen === r.id ? 'open' : ''}" data-open="${esc(r.id)}">
        <td>${esc(d.toLocaleDateString())} <span class="dim">${esc(d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</span></td>
        <td>${esc(trackName(r.track))}</td><td>${esc(r.car.name)}</td><td>${esc(r.name || r.type)}</td><td class="dim">${conditions(r)}</td>
        <td class="num" title="clean / all laps">${sm.clean}<span class="dim">/${sm.laps}</span></td><td class="num"><b>${lapStr(sm.fastest)}</b></td><td class="num">${lapStr(sm.avg)}</td>
        <td><button class="btn small ghost danger" data-del="${esc(r.id)}" title="Delete this session">✕</button></td></tr>`));
      if (statsOpen === r.id) {
        const laps = r.laps.map((l) => {
          const clean = !l.off && !l.pit;
          return `<span class="${clean ? '' : 'dim'} ${clean && l.time === sm.fastest ? 'pb' : ''}">L${l.lap} ${lapStr(l.time)}${l.off ? ' off' : ''}${l.pit ? ' pit' : ''}</span>`;
        }).join('');
        tb.append(row(`<tr class="laps"><td colspan="9">${laps}</td></tr>`));
      }
    }
    el.append(sc);

    bar.onchange = (e) => { const f = e.target.dataset.f; if (f) { statsFilter[f] = e.target.value; renderPage(); } };
    bar.onclick = sc.onclick = async (e) => {
      const del = e.target.closest('[data-del]');
      if (del) {
        const id = del.dataset.del;
        if (!confirm(id === '*' ? 'Delete all lap stats?' : 'Delete this session from your lap stats?')) return;
        await api.invoke('stats:delete', id);
        statsCache = null;
        renderPage();
        return;
      }
      const tr = e.target.closest('[data-open]');
      if (tr) { statsOpen = statsOpen === tr.dataset.open ? null : tr.dataset.open; renderPage(); }
    };
  }

  // ---------------- data ----------------
  let cfgPath = '';
  let cfgFile = '';
  let appVersion = '';
  let lastSaved = null;
  let backups = [];
  async function reload() {
    const d = await api.invoke('settings:get');
    update = d.update;
    cfg = d.config;
    cfgFile = d.file;
    appVersion = d.version || '';
    lastSaved = d.lastSaved;
    backups = d.backups || [];
    status = d.status;
    hotkeyErrors = d.hotkeyErrors;
    cfgPath = d.userData;
    displays = await api.invoke('settings:displays');
    renderNav();
    renderStatus();
    renderSaved();
    renderPage();
  }

  api.on('settings:saved', (d) => { lastSaved = d.lastSaved; renderSaved(); });
  api.on('settings:config', (d) => {
    cfg = d.config;
    renderDemoToggle();
    backups = d.backups || backups;
    hotkeyErrors = d.hotkeyErrors;
    if (localEchoes > 0) { localEchoes--; renderNav(); return; }
    if (!R.byId(page.slice(3)) && page.startsWith('ov:')) page = 'home';
    renderNav();
    renderPage();
  });
  api.on('settings:status', (s) => {
    status = s;
    renderStatus();
    const cc = $('#carcard');
    if (cc && !cc.contains(document.activeElement)) renderCarCard(cc); // don't close an open dropdown
  });
  api.on('stats:changed', () => { if (page === 'stats') renderPage(); });
  api.on('settings:update', (u) => {
    const was = update && update.status + update.percent;
    update = u;
    if (was !== u.status + u.percent && (page === 'home' || page === 'general')) renderPage();
  });

  reload();
})();
