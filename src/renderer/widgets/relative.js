Host.register('relative', function (root) {
  root.innerHTML = '<div style="position:absolute;inset:0;display:flex;flex-direction:column"><div class="rows" style="flex:1;overflow:hidden"></div><div class="footer"></div></div>';
  const rowsEl = root.querySelector('.rows');
  const footer = root.querySelector('.footer');
  let last = '';
  let lastFooter = '';
  let multiClass = false;
  let grouped = false; // class blocks: rows no longer run top-to-bottom in track order, so gaps get an ahead/behind arrow

  // estimated iRating change if the race finished in the current order (races and qualifying only)
  const irCls = (d) => (d > 0 ? 'green' : d < 0 ? 'red' : 'dim');
  const irText = (d) => (d === null || d === undefined ? '' : `${d > 0 ? '+' : ''}${d}`);

  function row(c, r, s, cols, isRace) {
    const E = Fmt.esc;
    const cls = [];
    if (!c) return `<tr>${cols.map(() => '<td>&nbsp;</td>').join('')}</tr>`;
    if (c.isPlayer) cls.push('player');
    if (c.onPitRoad) cls.push('inpit');
    let nameCls = '';
    if (s.colorLapping && r && isRace) nameCls = r.lapDiff > 0 ? 'lapping' : r.lapDiff < 0 ? 'lapped' : '';
    const cells = cols.map((col) => {
      switch (col) {
        case 'pos': return `<td class="c-pos ${nameCls}">${c.classPosition || ''}</td>`;
        case 'number': return `<td class="c-number"><span class="classbar" style="background:${c.classColor}"></span><span class="num">#${E(c.number)}</span></td>`;
        case 'class': return `<td class="c-class">${multiClass ? `<span class="tag cls" style="background:${c.classColor};color:${Fmt.contrast(c.classColor)}">${E(c.className)}</span>` : ''}</td>`;
        case 'flag': return `<td class="c-flag">${c.flag ? `<img class="flag" src="flags/${E(c.flag)}.png" alt="" title="${E(c.country)}">` : ''}</td>`;
        case 'name': return `<td class="c-name ${nameCls}">${E(Fmt.driverName(c, s.nameFormat))}</td>`;
        case 'license': return `<td class="c-license">${Fmt.license(c)}</td>`;
        case 'irating': return `<td class="c-irating">${Fmt.irating(c.irating)}</td>`;
        case 'irDelta': return `<td class="c-irDelta ${irCls(c.irDelta)}">${irText(c.irDelta)}</td>`;
        case 'pit': return `<td class="c-pit">${c.onPitRoad ? '<span class="tag pit">PIT</span>' : ''}</td>`;
        case 'last': return `<td class="c-last">${c.lastLap > 0 ? Fmt.lapTime(c.lastLap) : ''}</td>`;
        case 'gap': return `<td class="c-gap ${nameCls}">${r ? (grouped && r.gap ? `<span class="dir">${r.gap > 0 ? '▲' : '▼'}</span>` : '') + Math.abs(r.gap).toFixed(s.gapDecimals) : ''}</td>`;
        default: return '<td></td>';
      }
    });
    return `<tr class="${cls.join(' ')}">${cells.join('')}</tr>`;
  }

  return {
    update(state, ctx) {
      const s = ctx.settings;
      let cols = s.columns.filter((c) => c.on).map((c) => c.id);
      const cars = new Map((state.cars || []).map((c) => [c.idx, c]));
      const me = (state.cars || []).find((c) => c.isPlayer);
      const isRace = state.session && state.session.isRace;
      multiClass = new Set((state.cars || []).map((c) => c.classId)).size > 1;
      let rel = state.relative || [];
      if (s.gapSource === 'measured') rel = rel.map((r) => (r.pace !== null && r.pace !== undefined ? { ...r, gap: r.pace } : r)).sort((a, b) => b.gap - a.gap);
      if (s.hidePitCars) rel = rel.filter((r) => !cars.get(r.idx).onPitRoad);
      const ahead = rel.filter((r) => r.gap >= 0).slice(-s.ahead);
      const behind = rel.filter((r) => r.gap < 0).slice(0, s.behind);
      let html = '<table class="board">';
      let list = me ? ahead.concat([{ idx: me.idx, gap: 0, lapDiff: 0 }], behind) : [];
      const heads = (l) => new Set(l.map((r) => cars.get(r.idx).classId)).size;
      grouped = !!(me && s.groupByClass && multiClass);
      if (grouped) {
        // Class headers take room too. Size them from the rows on screen (or count rows before the
        // first paint) and drop the farthest car on whichever side has more until it all fits, so the
        // nearest cars never fall off the bottom.
        const avail = rowsEl.clientHeight;
        const h = (sel) => { const el = rowsEl.querySelector(sel); return el ? el.offsetHeight : 0; };
        const hRow = h('table.board tr:not(.class-head)'), hHead = h('table.board tr.class-head') || hRow * 0.75;
        const fits = (l) => (avail > 0 && hRow > 0 ? l.length * hRow + heads(l) * hHead <= avail + 1 : l.length + heads(l) <= s.ahead + s.behind + 1);
        while (list.length > 1 && !fits(list)) {
          const nA = list.filter((r) => r.idx !== me.idx && r.gap >= 0).length, nB = list.length - 1 - nA;
          let far = -1;
          list.forEach((r, i) => {
            if (r.idx === me.idx || (nA > nB && r.gap < 0) || (nB > nA && r.gap >= 0)) return;
            if (far < 0 || Math.abs(r.gap) > Math.abs(list[far].gap)) far = i;
          });
          list = list.filter((_, i) => i !== far);
        }
        // same cars, but each class in its own block (my class first), still in track order inside a block
        cols = cols.filter((c) => c !== 'class'); // the block header names the class
        const order = [me.classId, ...(state.classes || []).map((k) => k.id)];
        for (const r of list) order.push(cars.get(r.idx).classId);
        for (const id of new Set(order)) {
          const rows = list.filter((r) => cars.get(r.idx).classId === id);
          if (!rows.length) continue;
          const c0 = cars.get(rows[0].idx);
          html += `<tr class="class-head"><td colspan="${cols.length}"><span class="bar" style="background:${c0.classColor}"></span>${Fmt.esc(c0.className)}</td></tr>`;
          for (const r of rows) html += row(cars.get(r.idx), r, s, cols, isRace);
        }
      } else {
        for (let i = 0; i < s.ahead - ahead.length; i++) html += row(null, null, s, cols);
        for (const r of ahead) html += row(cars.get(r.idx), r, s, cols, isRace);
        if (me) html += row(me, { gap: 0, lapDiff: 0 }, s, cols, isRace);
        for (const r of behind) html += row(cars.get(r.idx), r, s, cols, isRace);
        for (let i = 0; i < s.behind - behind.length; i++) html += row(null, null, s, cols);
      }
      html += '</table>';
      if (!me) html = '<div class="center-msg">Not on track</div>';
      if (html !== last) { rowsEl.innerHTML = html; last = html; }

      const ses = state.session || {};
      const p = state.player || {};
      ctx.setHeaderRight(`${Fmt.esc(ses.name || ses.type || '')}`);
      footer.style.display = s.header ? '' : 'none';
      if (s.header) {
        const inc = ses.incidentLimit ? `${p.incidents}/${ses.incidentLimit}x` : `${p.incidents ?? 0}x`;
        const rem = ses.timeRemain !== null && ses.timeRemain !== undefined ? Fmt.duration(ses.timeRemain) : ses.lapsRemain !== null ? `${ses.lapsRemain} laps` : '';
        const f = `<span>P<b>${p.classPosition || '–'}</b>/${p.classCount || '–'}</span><span>SOF <b>${ses.sof || '–'}</b></span><span>Inc <b>${inc}</b></span>`
          + (s.footerIr && me && me.irDelta !== null && me.irDelta !== undefined ? `<span class="f-ir">iR <b class="${irCls(me.irDelta)}">${irText(me.irDelta)}</b></span>` : '')
          + `<span><b>${rem}</b></span>`;
        if (f !== lastFooter) { footer.innerHTML = f; lastFooter = f; }
      }
    },
  };
});
