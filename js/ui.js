/* ui.js — toolbar, fold list, palette, hints, toasts and dialogs. */
(function () {
  'use strict';
  const PF = window.PF;
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];

  const COLORS = [
    { name: 'Shu — vermilion', hex: '#d9412f' },
    { name: 'Kaki — persimmon', hex: '#ef7b2e' },
    { name: 'Yamabuki — gold', hex: '#f2c12e' },
    { name: 'Matcha — green', hex: '#7a9a3a' },
    { name: 'Asagi — teal', hex: '#2f9c95' },
    { name: 'Ruri — blue', hex: '#2f5fb3' },
    { name: 'Fuji — violet', hex: '#7a5bb5' },
    { name: 'Sakura — pink', hex: '#e79ab0' },
    { name: 'Sumi — ink', hex: '#2b2b30' },
    { name: 'Kraft — brown', hex: '#c49a6c' }
  ];

  const HINTS = {
    idle: 'Drag the paper to fold · drag a flap back to unfold',
    fold: 'Release to fold',
    unfold: 'Release to unfold',
    'unfold-more': 'Drag further to unfold · Shift-drag to fold the stack instead',
    invalid: 'Bring the fold line across the paper',
    locked: 'Held by another fold',
    complex: 'Very intricate model — open a few folds before adding more',
    thick: 'Too many layers here to fold — open something first'
  };

  const typeName = t => (t > 0 ? 'Valley' : t < 0 ? 'Mountain' : 'Mixed');

  function kindGlyph(t) {
    const v = '<svg viewBox="0 0 28 10" class="glyph valley"><path d="M1 5h5M9 5h5M17 5h5M25 5h2"/></svg>';
    const m = '<svg viewBox="0 0 28 10" class="glyph mountain"><path d="M1 5h9M13 5h2M18 5h9"/></svg>';
    return t > 0 ? v : t < 0 ? m : v + m;
  }

  /* ------------------------------------------------------------------ toast */
  function toast(msg) {
    const box = $('#toasts');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    box.appendChild(el);
    while (box.children.length > 3) box.firstChild.remove();
    requestAnimationFrame(() => el.classList.add('in'));
    setTimeout(() => {
      el.classList.remove('in');
      setTimeout(() => el.remove(), 350);
    }, 3800);
  }

  function setHint(kind) {
    const hint = $('#hint');
    if (PF.app && PF.app.state.playing) return;   // the example banner owns the hint
    const text = HINTS[kind] || HINTS.idle;
    const label = $('#hint-text');
    if (label.textContent !== text) label.textContent = text;
    hint.dataset.kind = HINTS[kind] ? kind : 'idle';
  }

  function nudge(foldId) {
    const li = $(`.step[data-fold="${foldId}"]`);
    if (!li) return;
    li.classList.remove('shake');
    void li.offsetWidth;
    li.classList.add('shake');
  }

  /* ------------------------------------------------------------------ steps */
  function renderSteps() {
    const m = PF.app.state.model;
    const list = $('#step-list');
    list.textContent = '';
    $('#steps-empty').hidden = m.folds.length > 0;
    $('#fold-count').textContent = m.folds.length;
    m.folds.forEach((k, i) => {
      const can = m.checkToggle(k.id, !k.active).ok || m.checkToggle(k.id, !k.active, true).ok;
      const li = document.createElement('li');
      li.className = 'step ' + (k.active ? 'is-on' : 'is-off') + (can ? '' : ' is-locked');
      li.dataset.fold = k.id;
      li.innerHTML =
        `<button class="step-toggle" role="switch" aria-checked="${k.active}" data-fold="${k.id}"` +
        ` aria-label="Fold ${i + 1}, ${typeName(k.type)}, ${k.active ? 'folded' : 'unfolded'}"` +
        ` data-tip="${can ? (k.active ? 'Unfold this flap' : 'Fold it again') : 'Held by another fold'}">` +
        `<span class="step-num">${i + 1}</span>` +
        `<span class="step-kind">${kindGlyph(k.type)}</span>` +
        `<span class="step-label">${typeName(k.type)}</span>` +
        '<span class="switch" aria-hidden="true"></span></button>';
      list.appendChild(li);
    });
  }

  /* ---------------------------------------------------------------- palette */
  function renderPalette() {
    const S = PF.app.state;
    const box = $('#swatches');
    if (!box.childElementCount) {
      for (const c of COLORS) {
        const b = document.createElement('button');
        b.className = 'swatch';
        b.type = 'button';
        b.dataset.color = c.hex;
        b.style.setProperty('--c', c.hex);
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-label', c.name);
        b.dataset.tip = c.name;
        box.appendChild(b);
      }
    }
    for (const b of box.children) {
      const on = b.dataset.color === S.settings.color;
      b.classList.toggle('on', on);
      b.setAttribute('aria-checked', on);
    }
  }

  /* ---------------------------------------------------------------- refresh */
  function setDisabled(sel, off) {
    const b = $(sel);
    if (b) b.disabled = !!off;
  }

  function setPressed(sel, on) {
    const b = $(sel);
    if (b) b.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  function refresh() {
    const app = PF.app;
    if (!app) return;
    const S = app.state, m = S.model, st = S.settings;
    const active = m.folds.some(k => k.active);
    setDisabled('[data-act="undo"]', !S.past.length);
    setDisabled('[data-act="redo"]', !S.future.length);
    setDisabled('[data-act="unfold"]', !active);
    setDisabled('[data-act="unfold-all"]', !active);
    setDisabled('[data-act="reset"]', m.folds.length === 0);
    document.body.dataset.view = st.view;
    $('[data-act="view"]').dataset.tip = st.view === 'top' ? 'Perspective view' : 'Top view';
    setPressed('[data-act="snap"]', st.snap);
    setPressed('[data-act="grid"]', st.grid);
    setPressed('[data-act="diagram"]', st.diagram);
    setPressed('[data-act="sound"]', st.sound);
    renderSteps();
    renderPalette();
    renderExamples();
    const hint = $('#hint');
    if (S.playing) {
      $('#hint-text').textContent = `Example: ${S.playing.name} · step ${S.playing.i + 1} of ${S.playing.n} · click the mat to stop`;
      hint.dataset.kind = 'demo';
    } else if (hint.dataset.kind === 'demo') {
      setHint('idle');
    }
    if (!$('#pattern').hidden) renderPattern();
  }

  function renderExamples() {
    const S = PF.app.state, box = $('#examples');
    if (!box.childElementCount) {
      for (const id of Object.keys(PF.app.examples)) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'chip';
        b.dataset.example = id;
        b.textContent = PF.app.examples[id].name;
        box.appendChild(b);
      }
    }
    for (const b of box.children) b.classList.toggle('on', !!S.playing && S.playing.id === b.dataset.example);
  }

  /* --------------------------------------------------------- crease pattern */
  function patternSVG(model) {
    const seen = new Set(), lines = [];
    const key = p => Math.round(p[0] * 1e6) + ',' + Math.round(p[1] * 1e6);
    let facets = 0;
    for (const f of model.facets) {
      facets++;
      for (let i = 0; i < f.poly.length; i++) {
        const e = f.edges[i];
        if (!e.f.length) continue;
        const a = f.poly[i], b = f.poly[(i + 1) % f.poly.length];
        const ka = key(a), kb = key(b), k = ka < kb ? ka + '|' + kb : kb + '|' + ka;
        if (seen.has(k)) continue;
        seen.add(k);
        lines.push({ a, b, t: e.t });
      }
    }
    const f3 = v => (Math.round(v * 1e4) / 1e4).toString();
    const body = lines.map(l => {
      const cls = l.t > 0 ? 'valley' : l.t < 0 ? 'mountain' : 'mixed';
      return `<line class="${cls}" x1="${f3(l.a[0])}" y1="${f3(-l.a[1])}" x2="${f3(l.b[0])}" y2="${f3(-l.b[1])}"/>`;
    }).join('');
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1.16 -1.16 2.32 2.32" class="cp">' +
      '<style>' +
      '.cp .sheet{fill:#fbf8f1;stroke:#1c2326;stroke-width:.016}' +
      '.cp line{fill:none;stroke-width:.014;stroke-linecap:butt}' +
      '.cp .valley{stroke:#2f6fde;stroke-dasharray:.085 .055}' +
      '.cp .mountain{stroke:#d8433b;stroke-dasharray:.15 .05 .03 .05}' +
      '.cp .mixed{stroke:#8a5fd0}' +
      '</style>' +
      '<rect class="sheet" x="-1" y="-1" width="2" height="2"/>' + body + '</svg>';
    return { svg, facets, creases: lines.length, valley: lines.filter(l => l.t > 0).length, mountain: lines.filter(l => l.t < 0).length };
  }

  function renderPattern() {
    const m = PF.app.state.model;
    const p = patternSVG(m);
    $('#pattern-sheet').innerHTML = p.svg;
    $('#pattern-stats').innerHTML =
      `<div><dt>Creases</dt><dd>${p.creases}</dd></div>` +
      `<div><dt>Valley</dt><dd>${p.valley}</dd></div>` +
      `<div><dt>Mountain</dt><dd>${p.mountain}</dd></div>` +
      `<div><dt>Facets</dt><dd>${p.facets}</dd></div>`;
    $('#pattern-unfold').disabled = !m.folds.some(k => k.active);
    $('#pattern-sheet').dataset.svg = p.svg;
  }

  let lastFocus = null;
  function openModal(id) {
    lastFocus = document.activeElement;
    $(id).hidden = false;
    const close = $(id).querySelector('[data-close]');
    if (close) close.focus();
  }

  function closeModals() {
    for (const m of $$('.modal')) m.hidden = true;
    if (lastFocus && lastFocus.focus) lastFocus.focus();
    lastFocus = null;
  }

  function showPattern() {
    renderPattern();
    openModal('#pattern');
  }

  function showHelp() { openModal('#help'); }

  function downloadPattern() {
    const svg = $('#pattern-sheet').dataset.svg;
    if (!svg) return;
    const blob = new Blob(['<?xml version="1.0" encoding="UTF-8"?>\n' + svg], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'kami-crease-pattern.svg';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ------------------------------------------------------------------ wiring */
  // While an example is playing, only harmless toggles are accepted; folding
  // actions have to wait until it is stopped (click the mat or press Esc).
  const FREE_DURING_EXAMPLE = ['help', 'pattern', 'sound', 'diagram', 'view', 'snap', 'grid'];
  const playing = () => !!(PF.app && PF.app.state.playing);

  function act(name) {
    const app = PF.app, S = app.state, st = S.settings;
    if (playing() && FREE_DURING_EXAMPLE.indexOf(name) < 0) {
      toast('An example is playing. Click the mat to stop it first.');
      return;
    }
    switch (name) {
      case 'undo': app.undo(); break;
      case 'redo': app.redo(); break;
      case 'unfold': app.unfoldLast(); break;
      case 'unfold-all': app.unfoldAll(); break;
      case 'flip': app.flip(); break;
      case 'reset': app.reset(); break;
      case 'view': app.setView(st.view === 'top' ? 'persp' : 'top'); break;
      case 'snap': st.snap = !st.snap; break;
      case 'grid': st.grid = !st.grid; break;
      case 'diagram': st.diagram = !st.diagram; break;
      case 'sound':
        st.sound = !st.sound;
        if (st.sound) { PF.audio.unlock(); PF.audio.tick(); }
        break;
      case 'pattern': showPattern(); return;
      case 'help': showHelp(); return;
      default: return;
    }
    app.applySettings();
    app.saveSettings();
    refresh();
  }

  function init() {
    document.addEventListener('click', ev => {
      const close = ev.target.closest('[data-close]');
      if (close || ev.target.classList.contains('modal')) { closeModals(); return; }
      const step = ev.target.closest('.step-toggle');
      if (step) {
        if (playing()) { toast('An example is playing. Click the mat to stop it first.'); return; }
        const k = PF.app.state.model.fold(+step.dataset.fold);
        if (k) PF.app.toggleFold(k.id, !k.active);
        return;
      }
      const sw = ev.target.closest('.swatch');
      if (sw) {
        PF.app.state.settings.color = sw.dataset.color;
        PF.app.applySettings();
        PF.app.saveSettings();
        PF.audio.tick();
        refresh();
        return;
      }
      const b = ev.target.closest('[data-act]');
      if (b && !b.disabled) act(b.dataset.act);
    });

    $('#examples').addEventListener('click', ev => {
      const b = ev.target.closest('[data-example]');
      if (!b) return;
      if (PF.app.state.playing && PF.app.state.playing.id === b.dataset.example) PF.app.stopExample();
      else PF.app.playExample(b.dataset.example);
    });

    $('#pattern-download').addEventListener('click', downloadPattern);
    $('#pattern-unfold').addEventListener('click', () => { closeModals(); PF.app.unfoldAll(); });

    // tooltips must not swallow the first click on a button
    document.addEventListener('pointerdown', ev => {
      const b = ev.target.closest('[data-tip]');
      for (const el of $$('[data-tip].tip-open')) if (el !== b) el.classList.remove('tip-open');
      if (b && ev.pointerType !== 'mouse') b.classList.add('tip-open');
    }, true);

    refresh();
  }

  PF.ui = { init, refresh, toast, setHint, nudge, showPattern, showHelp, closeModals };
})();
