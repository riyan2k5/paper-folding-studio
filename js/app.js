/* app.js — state, history, animation, pointer gestures and the frame loop. */
(function () {
  'use strict';
  const PF = window.PF, G = PF.G, Model = PF.Model;

  const LIFT_DISTANCE = 0.85;                 // drag length at which a new flap lies flat
  const SNAP_PX = 14;                         // snapping radius on screen
  const DECIDE_PX = 14;                       // drag length before fold/unfold is decided
  const MIN_FOLD = 0.05;                      // shorter drags are not folds
  const HINGE_COS = Math.cos(34 * Math.PI / 180);
  const GRID_STEP = 0.25;
  const MAX_FACETS = 1200;                     // beyond this the engine gets too slow to stay fluid
  const MAX_LAYERS = 64;                       // paper this thick cannot be folded again
  const STORAGE = 'kami.settings.v1';
  const VIEWS = { persp: { el: 0.98, dist: 6.6 }, top: { el: Math.PI / 2 - 0.002, dist: 6.9 } };

  const clamp01 = v => Math.min(1, Math.max(0, v));
  const smooth = x => { x = clamp01(x); return x * x * (3 - 2 * x); };
  const easeOut = k => 1 - Math.pow(1 - k, 3);
  const easeInOut = k => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

  const canvas = document.getElementById('scene');
  const overlay = document.getElementById('overlay');
  const cam = new PF.Camera();
  let renderer;
  try {
    renderer = new PF.Renderer(canvas);
  } catch (err) {
    document.getElementById('nogl').hidden = false;
    console.error(err);
    return;
  }

  const S = {
    model: new Model(),
    past: [],
    future: [],
    anim: null,            // { model, kind, foldId, moving, under, h, lift, line, theta, … }
    queue: [],             // actions to run one after another
    gesture: null,
    hover: null,           // ids of the flap under the pointer
    dirty: true,
    opacity: 1,
    settings: { snap: true, grid: false, diagram: false, sound: true, color: '#d9412f', view: 'persp' }
  };
  const goal = { el: VIEWS.persp.el, az: 0, dist: VIEWS.persp.dist, tx: 0, ty: 0 };

  /* ---------------------------------------------------------------- settings */
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE) || 'null');
    if (saved && typeof saved === 'object') Object.assign(S.settings, saved);
  } catch (e) { /* private mode etc. */ }

  function saveSettings() {
    try { localStorage.setItem(STORAGE, JSON.stringify(S.settings)); } catch (e) { /* ignore */ }
  }

  function applySettings() {
    renderer.setPaper(S.settings.color);
    renderer.diagram = S.settings.diagram ? 1 : 0;
    renderer.grid = 1;
    PF.audio.setEnabled(S.settings.sound);
    S.dirty = true;
  }

  /* ------------------------------------------------------------------ camera */
  let camMoving = false;
  function setView(name) {
    S.settings.view = name;
    goal.el = VIEWS[name].el;
    goal.az = 0;
    goal.dist = VIEWS[name].dist;
    saveSettings();
    S.dirty = true;
  }

  function recentre() {
    const b = S.model.bounds();
    const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    // only when the model has drifted noticeably, so the view stays calm
    if (Math.hypot(cx - goal.tx, cy - goal.ty) > 0.3) { goal.tx = cx; goal.ty = cy; }
  }

  function tickCamera(dt) {
    const k = 1 - Math.exp(-dt * 9);
    const dEl = goal.el - cam.el, dAz = goal.az - cam.az, dD = goal.dist - cam.dist;
    const dTx = goal.tx - cam.target[0], dTy = goal.ty - cam.target[1];
    camMoving = Math.abs(dEl) + Math.abs(dAz) + Math.abs(dD) * 0.05 + Math.abs(dTx) + Math.abs(dTy) > 2e-4;
    if (!camMoving) return;
    cam.el += dEl * k; cam.az += dAz * k; cam.dist += dD * k;
    cam.target[0] += dTx * k; cam.target[1] += dTy * k;
    cam.update();
  }

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    renderer.resize(w, h, dpr);
    cam.w = w; cam.h = h; cam.aspect = w / Math.max(1, h);
    cam.update();
    overlay.setAttribute('viewBox', `0 0 ${w} ${h}`);
    S.dirty = true;
  }

  /* --------------------------------------------------------------- animation */
  const busy = () => (S.anim && !S.anim.live) || S.queue.length > 0;

  function startAnim(a) {
    S.anim = Object.assign({ t0: performance.now(), ease: easeOut }, a);
    S.dirty = true;
  }

  /** Let the animation that a drag was driving finish on its own. */
  function settle(theta, to, dur) {
    const a = S.anim;
    if (!a) return;
    a.live = false;
    if (!a.ease) a.ease = easeOut;
    a.from = theta; a.to = to; a.dur = Math.max(60, dur); a.t0 = performance.now();
  }

  function tickAnim(now) {
    const a = S.anim;
    if (!a || a.live) return;
    const k = clamp01((now - a.t0) / a.dur);
    a.theta = a.from + (a.to - a.from) * a.ease(k);
    S.dirty = true;
    if (k >= 1) {
      S.anim = null;
      if (a.onDone) a.onDone();
      runQueue();
    }
  }

  function runQueue() {
    if (S.anim || S.gesture) return;
    const next = S.queue.shift();
    if (next) next();
  }

  /** How far the flap of a fold reaches from its hinges (for lifting the
   *  whole model out of the way when a flap opens downwards). */
  function flapReach(model, foldId, ids) {
    const h = model.hinge(foldId);
    let reach = 0;
    if (!h.ok) return 0;
    for (const f of model.facets) {
      if (ids.indexOf(f.id) < 0) continue;
      const L = h.lines.get(f.id);
      for (const p of f.poly) reach = Math.max(reach, Math.abs(G.side(L, G.apply(f.xf, p))));
    }
    return reach;
  }

  /* ----------------------------------------------------------------- history */
  function commit(next, op) {
    S.past.push({ before: S.model, after: next, op });
    if (S.past.length > 150) S.past.shift();
    S.future.length = 0;
    S.model = next;
    changed();
  }

  function changed() {
    S.hover = null;
    S.dirty = true;
    recentre();
    if (PF.ui) PF.ui.refresh();
  }

  function opAnim(op, model, from, to, dur, ease) {
    if (!op || op.kind === 'none') return false;
    startAnim({
      model, kind: op.kind, foldId: op.foldId, moving: new Set(op.movingIds),
      under: !!op.under, lift: op.lift || 0, line: op.line,
      theta: from, from, to, dur, ease: ease || easeInOut
    });
    return true;
  }

  function undo() {
    if (busy() || !S.past.length) return;
    const e = S.past.pop();
    S.future.push(e);
    const shown = S.model;
    S.model = e.before;
    changed();
    if (!opAnim(e.op, shown, Math.PI, 0, 300)) { /* nothing to animate */ }
    PF.audio.unfold();
  }

  function redo() {
    if (busy() || !S.future.length) return;
    const e = S.future.pop();
    S.past.push(e);
    S.model = e.after;
    changed();
    opAnim(e.op, e.after, 0, Math.PI, 300);
    PF.audio.fold();
  }

  /* ----------------------------------------------------------------- actions */
  function reasonText(reason) {
    switch (reason) {
      case 'covered': return 'That flap is held down by another fold. Unfold that one first.';
      case 'blocked': return 'That flap cannot open downwards: another layer lies beneath it.';
      case 'deadend': return 'Not yet — another flap would be trapped. Unfold the most recent fold first.';
      case 'tear':
      case 'line': return 'That flap is held in place by a later fold.';
      case 'complex': return 'This model is already very intricate. Open a few folds before adding more.';
      case 'thick': return 'Too many layers here to fold. Open something first.';
      default: return 'That fold cannot be changed right now.';
    }
  }

  function toggleFold(foldId, on) {
    if (busy()) return false;
    const next = S.model.clone();
    const r = next.toggleFold(foldId, on);
    if (!r.ok) {
      PF.ui.toast(reasonText(r.reason));
      PF.ui.nudge(foldId);
      return false;
    }
    const op = {
      kind: 'fold', foldId, movingIds: r.movingIds, under: r.under,
      lift: r.under ? flapReach(next, foldId, r.movingIds) + 0.06 : 0
    };
    commit(next, op);
    opAnim(op, next, 0, Math.PI, r.under ? 520 : 340);
    if (on) PF.audio.fold(); else PF.audio.unfold();
    return true;
  }

  /** Open the newest fold that can be opened, upwards or downwards. */
  function unfoldNext() {
    for (let i = S.model.folds.length - 1; i >= 0; i--) {
      const k = S.model.folds[i];
      if (!k.active) continue;
      if (S.model.checkToggle(k.id, false).ok || S.model.checkToggle(k.id, false, true).ok) {
        return toggleFold(k.id, false);
      }
    }
    return false;
  }

  function unfoldLast() {
    if (busy()) return;
    if (!S.model.folds.some(k => k.active)) { PF.ui.toast('The sheet is already flat.'); return; }
    if (!unfoldNext()) PF.ui.toast('No flap can be opened right now.');
  }

  function unfoldAll() {
    if (busy()) return;
    if (!S.model.folds.some(k => k.active)) { PF.ui.toast('The sheet is already flat.'); return; }
    S.queue.push(function step() {
      if (!unfoldNext()) S.queue.length = 0;
      else if (S.model.folds.some(k => k.active)) S.queue.push(step);
    });
    runQueue();
  }

  function flip() {
    if (busy()) return;
    const next = S.model.clone();
    const r = next.flip();
    const op = { kind: 'flip', movingIds: r.movingIds, lift: r.half + 0.14, line: r.line };
    commit(next, op);
    opAnim(op, next, 0, Math.PI, 560);
    PF.audio.flip();
  }

  function reset() {
    if (busy()) return;
    const flat = S.model.folds.length === 0;
    if (flat) { PF.ui.toast('This is a fresh sheet already.'); return; }
    const old = S.model;
    const fresh = new Model();
    fresh._nextFacet = old._nextFacet;
    fresh._nextFold = old._nextFold;
    S.queue.length = 0;
    commit(fresh, { kind: 'none' });
    const t0 = performance.now(), dur = 220;
    const fade = now => {
      const k = clamp01((now - t0) / dur);
      S.opacity = k < 0.5 ? 1 - k * 2 : (k - 0.5) * 2;
      S.dirty = true;
      if (k < 1) requestAnimationFrame(fade); else S.opacity = 1;
    };
    requestAnimationFrame(fade);
    PF.audio.unfold();
  }

  /* ----------------------------------------------------------------- overlay */
  const NS = 'http://www.w3.org/2000/svg';
  const mk = (tag, cls) => { const e = document.createElementNS(NS, tag); e.setAttribute('class', cls); overlay.appendChild(e); return e; };
  const ov = { guide: mk('line', 'guide'), link: mk('line', 'link'), dest: mk('circle', 'dest'), grab: mk('circle', 'grab'), target: mk('circle', 'target') };
  ov.dest.setAttribute('r', 6);
  ov.grab.setAttribute('r', 5);
  ov.target.setAttribute('r', 7);

  function updateOverlay() {
    const g = S.gesture;
    const on = !!g && (g.mode === 'new' || g.mode === 'hinge');
    overlay.classList.toggle('active', !!g);
    if (!on) return;
    const p = cam.project([g.P[0], g.P[1], 0.01]);
    ov.grab.setAttribute('cx', p[0]); ov.grab.setAttribute('cy', p[1]);
    if (g.mode === 'new') {
      const b = S.model.bounds(), pad = 0.12;
      let seg = null;
      if (g.line) seg = G.lineClipBox(g.line, b.minX - pad, b.minY - pad, b.maxX + pad, b.maxY + pad);
      if (seg) {
        const a = cam.project([seg[0][0], seg[0][1], 0.01]), c = cam.project([seg[1][0], seg[1][1], 0.01]);
        ov.guide.setAttribute('x1', a[0]); ov.guide.setAttribute('y1', a[1]);
        ov.guide.setAttribute('x2', c[0]); ov.guide.setAttribute('y2', c[1]);
      }
      ov.guide.style.display = seg ? '' : 'none';
      ov.guide.classList.toggle('invalid', !g.valid);
      if (g.Q) {
        const q = cam.project([g.Q[0], g.Q[1], 0.01]);
        ov.link.setAttribute('x1', p[0]); ov.link.setAttribute('y1', p[1]);
        ov.link.setAttribute('x2', q[0]); ov.link.setAttribute('y2', q[1]);
        ov.target.setAttribute('cx', q[0]); ov.target.setAttribute('cy', q[1]);
      }
      ov.link.style.display = ov.target.style.display = g.Q ? '' : 'none';
      ov.target.classList.toggle('snapped', !!g.snapped);
      ov.dest.style.display = 'none';
    } else {
      const d = cam.project([g.P[0] + g.u[0], g.P[1] + g.u[1], 0.01]);
      ov.dest.setAttribute('cx', d[0]); ov.dest.setAttribute('cy', d[1]);
      ov.dest.style.display = '';
      ov.guide.style.display = ov.link.style.display = ov.target.style.display = 'none';
    }
  }

  /* ----------------------------------------------------------------- folding */
  function local(ev) {
    const r = canvas.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  function snapLineToVertices(line, model) {
    let best = 0;
    for (const f of model.facets) {
      for (const p of f.poly) {
        const s = G.side(line, G.apply(f.xf, p));
        if (Math.abs(s) < 1e-5 && Math.abs(s) > Math.abs(best)) best = s;
      }
    }
    if (best) { line.px += line.nx * best; line.py += line.ny * best; }
  }

  function sameLine(a, b) {
    if (Math.abs(Math.abs(a.nx * b.nx + a.ny * b.ny) - 1) > 1e-6) return false;
    return Math.abs(Math.abs(a.nx * a.px + a.ny * a.py) - Math.abs(b.nx * b.px + b.ny * b.py)) < 1e-6;
  }

  /**
   * Folding along a crease that already exists is the same as switching the
   * fold that made it: returns that fold when it would move exactly the same
   * facets along exactly the same line.
   */
  function matchingFold(model, line, movingIds) {
    const set = new Set(movingIds);
    for (const k of model.folds) {
      const h = model.hinge(k.id);
      if (!h.ok || h.moving.length !== set.size) continue;
      if (!h.moving.every(f => set.has(f.id))) continue;
      if (!h.moving.every(f => sameLine(h.lines.get(f.id), line))) continue;
      return k;
    }
    return null;
  }

  function beginFold(ev, pt, g, facet, shift) {
    const model = S.model;
    let P = g, grabbed = model.facetsAt(g, 1e-6);
    if (S.settings.snap) {
      const r = SNAP_PX * cam.pixelSize([g[0], g[1], 0]);
      let best = null, bd = r;
      for (const c of model.notablePoints()) {
        const d = Math.hypot(c.p[0] - g[0], c.p[1] - g[1]);
        if (d < bd) { bd = d; best = c; }
      }
      if (best) { P = best.p; grabbed = model.facetsAt(P, 1e-6); }
    }
    if (!grabbed.length) grabbed = [facet];
    S.gesture = { type: 'fold', id: ev.pointerId, sx: pt.x, sy: pt.y, P, grabbed, mode: null, shift: !!shift };
    canvas.classList.add('grabbing');
    PF.audio.unlock();
  }

  function decideMode(gst, g) {
    const model = S.model;
    const vx = g[0] - gst.P[0], vy = g[1] - gst.P[1], len = Math.hypot(vx, vy);
    const seen = new Set(), cands = [];
    for (const f of gst.grabbed) {
      for (const key of Object.keys(f.creases)) {
        const id = +key, k = model.fold(id);
        if (!k || !k.active || seen.has(id)) continue;
        seen.add(id);
        const h = model.hinge(id);
        if (!h.ok) continue;
        const L = h.lines.get(f.id);
        const q = G.reflectPoint(L, gst.P);
        const u = [q[0] - gst.P[0], q[1] - gst.P[1]], ul = Math.hypot(u[0], u[1]);
        if (ul < 0.06) continue;
        cands.push({ fold: k, u, ul, cos: (vx * u[0] + vy * u[1]) / (len * ul) });
      }
    }
    cands.sort((a, b) => b.cos - a.cos);
    const best = cands[0];
    // Pulling a flap back the way it came opens it — unless Shift is held,
    // which asks for a new fold through every layer instead.
    if (best && best.cos > HINGE_COS && !gst.shift) {
      const probe = model.clone();
      const r = probe.toggleFold(best.fold.id, false);
      if (!r.ok) {
        gst.mode = 'locked';
        PF.ui.toast(reasonText(r.reason));
        PF.ui.setHint('locked');
        return;
      }
      gst.mode = 'hinge';
      gst.fold = best.fold; gst.u = best.u; gst.ul = best.ul; gst.t = 0;
      gst.target = probe;
      gst.op = {
        kind: 'fold', foldId: best.fold.id, movingIds: r.movingIds, under: r.under,
        lift: r.under ? flapReach(probe, best.fold.id, r.movingIds) + 0.06 : 0
      };
      S.anim = Object.assign({ live: true, model: probe, theta: 0, moving: new Set(r.movingIds) }, gst.op);
      PF.ui.setHint('unfold');
      return;
    }
    gst.mode = 'new';
    gst.cands = model.notablePoints().map(c => c.p);
    gst.mirrors = model.creaseSegments().map(s => G.lineThrough(s.a, s.b)).filter(Boolean);
    gst.key = ''; gst.preview = null; gst.valid = false; gst.phi = 0;
    PF.ui.setHint('fold');
  }

  function updateNew(gst, g) {
    const model = S.model;
    let Q = g;
    gst.snapped = false;
    if (S.settings.snap) {
      const r = SNAP_PX * cam.pixelSize([g[0], g[1], 0]);
      let best = null, bd = r;
      for (const c of gst.cands) {
        const d = Math.hypot(c[0] - g[0], c[1] - g[1]);
        if (d < bd) { bd = d; best = c; }
      }
      for (const L of gst.mirrors) {
        const q = G.reflectPoint(L, gst.P);
        const d = Math.hypot(q[0] - g[0], q[1] - g[1]) * 0.6;   // prefer exact refolds
        if (d < bd) { bd = d; best = q; }
      }
      if (best) { Q = best; gst.snapped = true; }
    }
    if (S.settings.grid) {
      const q = [Math.round(g[0] / GRID_STEP) * GRID_STEP, Math.round(g[1] / GRID_STEP) * GRID_STEP];
      if (!gst.snapped && Math.hypot(q[0] - g[0], q[1] - g[1]) < SNAP_PX * cam.pixelSize([g[0], g[1], 0])) { Q = q; gst.snapped = true; }
    }
    gst.Q = Q;
    const line = G.bisector(gst.P, Q);
    gst.line = line;
    if (line) snapLineToVertices(line, model);
    const key = line ? [line.px, line.py, line.nx, line.ny].map(v => v.toFixed(6)).join(',') : '';
    if (key !== gst.key) {
      gst.key = key;
      gst.preview = null; gst.valid = false; gst.op = null; gst.why = null;
      if (model.facets.length > MAX_FACETS) {
        gst.why = 'complex';
      } else if (line) {
        let preview = model.clone();
        // the bisector's normal points from the grab towards the cursor, so the
        // flap is the side it came from: the negative one
        let r = preview.applyFold(line, -1, false);
        let same = null;
        if (r) {
          same = matchingFold(model, line, r.movingIds);
          if (same) {
            // this is an existing fold being opened or closed again
            preview = model.clone();
            r = preview.toggleFold(same.id, !same.active);
            if (r.ok) {
              r.foldId = same.id;
              r.lift = r.under ? flapReach(preview, same.id, r.movingIds) + 0.06 : 0;
            }
          } else if (Math.max(...preview.heights().values()) > MAX_LAYERS) {
            r = { ok: false, reason: 'thick' };
          }
        }
        if (r && r.ok !== false) {
          gst.preview = preview; gst.valid = true;
          gst.op = {
            kind: 'fold', foldId: r.foldId || r.fold.id, movingIds: r.movingIds, under: r.under,
            lift: r.lift || 0, opens: !!same && same.active
          };
        } else if (r && r.reason) {
          gst.why = r.reason;
        }
      }
    }
    const d = Math.hypot(Q[0] - gst.P[0], Q[1] - gst.P[1]);
    gst.phi = Math.PI * smooth(d / LIFT_DISTANCE);
    if (gst.preview) {
      S.anim = Object.assign({ live: true, model: gst.preview, theta: gst.phi, moving: new Set(gst.op.movingIds) }, gst.op);
    } else {
      S.anim = null;
    }
    PF.ui.setHint(gst.valid ? (gst.op.opens ? 'unfold' : 'fold') : (gst.why === 'complex' || gst.why === 'thick' ? gst.why : (gst.why ? 'locked' : 'invalid')));
    S.dirty = true;
  }

  function updateHinge(gst, g) {
    const t = clamp01(((g[0] - gst.P[0]) * gst.u[0] + (g[1] - gst.P[1]) * gst.u[1]) / (gst.ul * gst.ul));
    gst.t = t;
    S.anim.theta = Math.acos(1 - 2 * t);
    PF.audio.rustle(Math.abs(t - (gst.lastT || 0)) * 6);
    PF.ui.setHint(t >= 0.5 ? 'unfold' : 'unfold-more');
    gst.lastT = t;
    S.dirty = true;
  }

  function endFold(cancel) {
    const gst = S.gesture;
    S.gesture = null;
    canvas.classList.remove('grabbing');
    PF.audio.rustle(0);
    PF.ui.setHint('idle');
    if (!gst || !gst.mode || gst.mode === 'locked') { S.anim = null; S.dirty = true; return; }

    if (gst.mode === 'hinge') {
      if (!cancel && gst.t >= 0.5) {
        commit(gst.target, gst.op);
        settle(S.anim.theta, Math.PI, 140 + 200 * (1 - gst.t));
        PF.audio.unfold();
      } else {
        settle(S.anim.theta, 0, 180);
      }
      return;
    }
    // new fold
    if (!cancel && gst.preview && Math.hypot(gst.Q[0] - gst.P[0], gst.Q[1] - gst.P[1]) >= MIN_FOLD) {
      const op = gst.op;
      commit(gst.preview, op);
      settle(gst.phi, Math.PI, 120 + 160 * (1 - gst.phi / Math.PI));
      if (op.opens) PF.audio.unfold(); else PF.audio.fold();
    } else if (gst.preview) {
      settle(gst.phi, 0, 160);
    } else {
      S.anim = null;
      S.dirty = true;
    }
  }

  /* ------------------------------------------------------------------ orbit */
  const pointers = new Map();
  let pinch = null;

  function beginOrbit(ev, pt) {
    S.gesture = { type: 'orbit', id: ev.pointerId, x: pt.x, y: pt.y };
    canvas.classList.add('orbiting');
  }

  function orbitBy(gst, pt) {
    cam.orbit(pt.x - gst.x, pt.y - gst.y);
    gst.x = pt.x; gst.y = pt.y;
    goal.el = cam.el; goal.az = cam.az;
    if (S.settings.view !== 'free') { S.settings.view = 'free'; PF.ui.refresh(); }
    cam.update();
    S.dirty = true;
  }

  /** Advance a fold gesture to the ground point g (force: skip the drag threshold). */
  function foldMove(gst, g, pt, force) {
    if (!gst.mode) {
      if (!force && Math.hypot(pt.x - gst.sx, pt.y - gst.sy) < DECIDE_PX) return;
      decideMode(gst, g);
      if (!gst.mode || gst.mode === 'locked') return;
    }
    if (gst.mode === 'new') updateNew(gst, g);
    else if (gst.mode === 'hinge') updateHinge(gst, g);
  }

  /* ---------------------------------------------------------------- pointers */
  canvas.addEventListener('pointerdown', ev => {
    if (ev.pointerType === 'mouse' && ev.button !== 0 && ev.button !== 1 && ev.button !== 2) return;
    try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* synthetic pointers cannot be captured */ }
    pointers.set(ev.pointerId, local(ev));
    const pt = local(ev);
    PF.audio.unlock();

    if (S.playing) { stopExample(); return; }
    // another button pressed mid-drag abandons the fold
    if (S.gesture && S.gesture.type === 'fold' && ev.button !== 0) { endFold(true); return; }
    if (pointers.size === 2) {
      // second finger: turn the gesture into a pinch/orbit
      if (S.gesture && S.gesture.type === 'fold') endFold(true);
      S.gesture = null;
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      return;
    }
    if (ev.button === 2 || ev.button === 1 || ev.altKey) { beginOrbit(ev, pt); return; }
    if (ev.button !== 0) return;
    if (busy()) return;
    const g = cam.ground(pt.x, pt.y, 0);
    let facet = g ? S.model.facetAt(g, 1e-6) : null;
    let grabAt = g;
    if (g && !facet) {
      // a grab that lands just outside the paper's edge still catches it
      const near = S.model.nearestFacet(g, 10 * cam.pixelSize([g[0], g[1], 0]));
      if (near) { facet = near.facet; grabAt = near.point; }
    }
    if (!facet) { beginOrbit(ev, pt); return; }
    beginFold(ev, pt, grabAt, facet, ev.shiftKey);
  });

  canvas.addEventListener('pointermove', ev => {
    const pt = local(ev);
    if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, pt);
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      if (d > 0 && pinch.d > 0) { cam.zoom(pinch.d / d); goal.dist = cam.dist; }
      cam.orbit(cx - pinch.cx, cy - pinch.cy);
      goal.el = cam.el; goal.az = cam.az;
      pinch = { d, cx, cy };
      cam.update();
      S.dirty = true;
      return;
    }
    const gst = S.gesture;
    if (!gst) { if (ev.pointerType === 'mouse') hoverAt(pt); return; }
    if (gst.id !== ev.pointerId) return;
    if (gst.type === 'orbit') { orbitBy(gst, pt); return; }
    gst.shift = ev.shiftKey;
    const g = cam.ground(pt.x, pt.y, 0);
    if (!g) return;
    foldMove(gst, g, pt, false);
  });

  function pointerEnd(ev, cancelled) {
    pointers.delete(ev.pointerId);
    if (pointers.size < 2) pinch = null;
    const gst = S.gesture;
    if (!gst || gst.id !== ev.pointerId) return;
    if (gst.type === 'orbit') { S.gesture = null; canvas.classList.remove('orbiting'); return; }
    endFold(cancelled);
  }
  canvas.addEventListener('pointerup', ev => pointerEnd(ev, false));
  canvas.addEventListener('pointercancel', ev => pointerEnd(ev, true));
  canvas.addEventListener('pointerleave', ev => { if (!S.gesture) setHover(null); });
  canvas.addEventListener('contextmenu', ev => {
    ev.preventDefault();
    if (S.gesture && S.gesture.type === 'fold') endFold(true);
  });

  canvas.addEventListener('wheel', ev => {
    ev.preventDefault();
    const k = Math.exp(ev.deltaY * (ev.deltaMode === 1 ? 0.05 : 0.0012));
    goal.dist = Math.min(16, Math.max(2.2, goal.dist * k));
    S.dirty = true;
  }, { passive: false });

  canvas.addEventListener('dblclick', ev => {
    const pt = local(ev), g = cam.ground(pt.x, pt.y, 0);
    if (g && S.model.facetAt(g, 1e-6)) return;      // double-clicking the table resets the view
    setView(S.settings.view === 'top' ? 'persp' : 'top');
    PF.ui.refresh();
  });

  /* ------------------------------------------------------------------- hover */
  function setHover(ids) {
    const had = !!S.hover;
    S.hover = ids && ids.length ? new Set(ids) : null;
    if (had !== !!S.hover || S.hover) S.dirty = true;
    canvas.classList.toggle('over-paper', !!S.hover);
  }

  /** Highlight the flap that a drag from this point would open. */
  function hoverAt(pt) {
    if (busy()) { setHover(null); return; }
    const g = cam.ground(pt.x, pt.y, 0);
    const f = g ? S.model.facetAt(g, 1e-6) : null;
    if (!f) { setHover(null); return; }
    let top = null;
    for (const key of Object.keys(f.creases)) {
      const k = S.model.fold(+key);
      if (k && k.active && (!top || k.index > top.index)) top = k;
    }
    if (!top) { setHover(null); return; }
    const ids = [];
    for (const q of S.model.facets) if (q.creases[top.id]) ids.push(q.id);
    setHover(ids);
  }

  /* --------------------------------------------------------------- examples */
  // Each step is a drag from one point of the folded model to another (in
  // table coordinates), a turn of the sheet, or the opening of the last fold.
  const EXAMPLES = {
    boat: {
      name: 'Sailboat',
      steps: [
        { flip: true },
        { fold: [1, 0], to: [-1, 0] },
        { unfold: true },
        { fold: [-1, 1], to: [0, 0] },
        { fold: [1, 1], to: [0, 0] },
        { fold: [0, -1], to: [0, 0] }
      ]
    },
    helmet: {
      name: 'Helmet',
      steps: [
        { fold: [0, 1], to: [0, -1] },
        { fold: [-1, 0], to: [0, -1] },
        { fold: [1, 0], to: [0, -1] },
        { fold: [-1, -1], to: [-0.5, 0] },
        { fold: [1, -1], to: [0.5, 0] },
        { fold: [0, 0], to: [0, -0.25] }
      ]
    },
    envelope: {
      name: 'Envelope',
      steps: [
        { fold: [-1, 1], to: [0, 0] },
        { fold: [1, 1], to: [0, 0] },
        { fold: [1, -1], to: [0, 0] },
        { fold: [-1, -1], to: [0, 0] }
      ]
    },
    kite: {
      name: 'Kite',
      steps: [
        { fold: [1, -1], to: [-1, 1] },
        { unfold: true },
        { fold: [-1, 1], to: [0, 0] },
        { fold: [1, -1], to: [0, 0] }
      ]
    }
  };

  const nextFrame = () => new Promise(r => requestAnimationFrame(r));
  const wait = ms => new Promise(r => setTimeout(r, ms));
  async function waitIdle(extra) {
    for (let i = 0; i < 900 && busy(); i++) await nextFrame();
    if (extra) await wait(extra);
  }

  /** Perform one example fold as a slow, visible drag. */
  async function demoFold(st) {
    const model = S.model, P = st.fold;
    let facet = model.facetAt(P, 1e-6), grab = P;
    if (!facet) {
      const near = model.nearestFacet(P, 0.25);
      if (!near) return;
      facet = near.facet; grab = near.point;
    }
    beginFold({ pointerId: 'demo', shiftKey: !!st.shift }, { x: 0, y: 0 }, grab, facet, !!st.shift);
    const gst = S.gesture, N = 46;
    for (let k = 1; k <= N; k++) {
      if (!S.playing) { endFold(true); return; }
      await nextFrame();
      const t = easeInOut(k / N);
      gst.shift = !!st.shift;
      foldMove(gst, [P[0] + (st.to[0] - P[0]) * t, P[1] + (st.to[1] - P[1]) * t], null, true);
      PF.audio.rustle(0.5);
    }
    endFold(false);
  }

  async function playExample(id) {
    const ex = EXAMPLES[id];
    if (!ex || S.playing || busy()) return;
    S.playing = { id, name: ex.name, i: 0, n: ex.steps.length };
    PF.audio.unlock();
    PF.ui.refresh();
    if (S.model.folds.length) { reset(); await waitIdle(380); }
    if (S.settings.view !== 'persp') setView('persp');
    for (let i = 0; i < ex.steps.length && S.playing; i++) {
      S.playing.i = i;
      PF.ui.refresh();
      await wait(140);
      if (!S.playing) break;
      const st = ex.steps[i];
      if (st.flip) flip();
      else if (st.unfold) unfoldLast();
      else await demoFold(st);
      await waitIdle(200);
    }
    S.playing = null;
    PF.ui.refresh();
  }

  function stopExample() {
    if (!S.playing) return;
    S.playing = null;
    S.queue.length = 0;
    if (S.gesture && S.gesture.id === 'demo') endFold(true);
    PF.ui.refresh();
  }

  /* ---------------------------------------------------------------- keyboard */
  window.addEventListener('keydown', ev => {
    const t = ev.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    const key = ev.key.toLowerCase();
    const mod = ev.ctrlKey || ev.metaKey;
    if (S.playing) {
      // an example owns the sheet until it is stopped
      if (key === 'escape') stopExample();
      return;
    }
    if (key === 'escape') {
      if (S.gesture && S.gesture.type === 'fold') endFold(true);
      else PF.ui.closeModals();
      return;
    }
    if (mod && key === 'z') { ev.preventDefault(); if (ev.shiftKey) redo(); else undo(); return; }
    if (mod && key === 'y') { ev.preventDefault(); redo(); return; }
    if (mod) return;
    if (key === 'u') { ev.shiftKey ? unfoldAll() : unfoldLast(); }
    else if (key === 'f') flip();
    else if (key === 't') { setView(S.settings.view === 'top' ? 'persp' : 'top'); PF.ui.refresh(); }
    else if (key === 'g') { S.settings.grid = !S.settings.grid; saveSettings(); PF.ui.refresh(); S.dirty = true; }
    else if (key === 's') { S.settings.snap = !S.settings.snap; saveSettings(); PF.ui.refresh(); }
    else if (key === 'c') { S.settings.diagram = !S.settings.diagram; saveSettings(); applySettings(); PF.ui.refresh(); }
    else if (key === 'p') PF.ui.showPattern();
    else if (key === '?' || key === 'h') PF.ui.showHelp();
    else if (key === 'n') reset();
  });

  /* -------------------------------------------------------------------- loop */
  let last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    tickCamera(dt);
    tickAnim(now);
    if (S.dirty || camMoving) {
      const a = S.anim;
      renderer.draw(a ? a.model : S.model, a, cam, { hover: S.hover, opacity: S.opacity });
      S.dirty = false;
    }
    updateOverlay();
  }

  window.addEventListener('resize', resize);

  /* --------------------------------------------------------------------- api */
  PF.app = {
    state: S,
    cam,
    renderer,
    goal,
    undo, redo, toggleFold, unfoldLast, unfoldAll, flip, reset, setView, saveSettings, applySettings,
    playExample, stopExample, examples: EXAMPLES,
    busy
  };

  goal.el = cam.el = (VIEWS[S.settings.view] || VIEWS.persp).el;
  goal.dist = cam.dist = (VIEWS[S.settings.view] || VIEWS.persp).dist;
  applySettings();
  resize();
  if (PF.ui) PF.ui.init();
  requestAnimationFrame(frame);
})();
