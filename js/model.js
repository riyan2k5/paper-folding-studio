/* model.js — the folded sheet: facets, folds, layers.
 *
 * The sheet is a partition of the square [-1,1]² into convex facets. Every
 * facet carries
 *   poly     – its outline in *paper* coordinates (counter-clockwise)
 *   edges    – per edge: the folds that creased it ([] = sheet boundary) and
 *              the crease type (+1 valley / -1 mountain, seen from the front)
 *   creases  – fold id → the facet's own crease line in paper coordinates
 *   xf       – the isometry taking paper coordinates to the folded plane
 *   layer    – stack order; larger lies closer to the viewer
 *
 * A fold is a reflection of every facet on one side of a line. Because each
 * facet remembers its crease in paper coordinates, the reflection is defined
 * on the paper itself and stays valid however other folds change. Folds can
 * be switched off again (the flap opens, the crease stays) as long as the
 * sheet would remain in one piece and nothing lies in the flap's way.
 */
(function (root) {
  'use strict';
  const PF = root.PF, G = PF.G;

  const SPLIT_EPS = 1e-9;  // vertex classification when cutting a facet
  const ON_LINE = 1e-7;    // "lies on the fold line"
  const JOIN = 1e-6;       // continuity between neighbouring facets
  const IDENT = G.identity();

  function copyFacet(f) {
    const creases = {};
    for (const k in f.creases) creases[k] = { ...f.creases[k] };
    return {
      id: f.id,
      poly: f.poly.map(p => [p[0], p[1]]),
      edges: f.edges.map(e => ({ f: e.f.slice(), t: e.t })),
      creases,
      xf: f.xf.slice(),
      layer: f.layer,
      hFrom: f.hFrom
    };
  }

  /** Do two lines coincide? (Normals may point either way.) */
  function sameLine(a, b) {
    if (Math.abs(Math.abs(a.nx * b.nx + a.ny * b.ny) - 1) > 1e-6) return false;
    const da = a.nx * a.px + a.ny * a.py, db = b.nx * b.px + b.ny * b.py;
    return Math.abs(Math.abs(da) - Math.abs(db)) < 1e-6;
  }

  /**
   * Work out, for every facet of a flap, the line it has to turn about in the
   * current frame. A flap is a set of flat pieces; a piece that touches the
   * crease hinges on it, a piece that hangs off another piece goes with it.
   */
  function computeHinge(model, foldId, moving) {
    const mset = new Set(moving.map(f => f.id));
    const adj = model.adjacency();
    const near = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= JOIN;
    const flat = (f, g, p, q) => Math.abs(G.det(f.xf) - G.det(g.xf)) < 0.5
      && near(G.apply(f.xf, p), G.apply(g.xf, p)) && near(G.apply(f.xf, q), G.apply(g.xf, q));

    const pieceOf = new Map(), pieces = [];
    for (const f of moving) {
      if (pieceOf.has(f.id)) continue;
      const idx = pieces.length, members = [f];
      pieceOf.set(f.id, idx);
      for (let h = 0; h < members.length; h++) {
        const a = members[h], n = a.poly.length;
        for (let i = 0; i < n; i++) {
          const gid = adj[a.id][i];
          if (gid < 0 || !mset.has(gid) || pieceOf.has(gid)) continue;
          if (flat(a, model.facet(gid), a.poly[i], a.poly[(i + 1) % n])) {
            pieceOf.set(gid, idx);
            members.push(model.facet(gid));
          }
        }
      }
      pieces.push({ members, line: null });
    }

    for (const P of pieces) {
      for (const f of P.members) {
        const n = f.poly.length;
        for (let i = 0; i < n; i++) {
          if (f.edges[i].f.indexOf(foldId) < 0) continue;
          const L = G.lineThrough(G.apply(f.xf, f.poly[i]), G.apply(f.xf, f.poly[(i + 1) % n]));
          if (!L) continue;
          if (P.line && !sameLine(P.line, L)) return { ok: false, reason: 'line' };
          P.line = L;
        }
      }
    }

    let pending = pieces.filter(P => !P.line);
    while (pending.length) {
      const next = [];
      for (const P of pending) {
        const found = [];
        for (const f of P.members) {
          for (let i = 0; i < f.poly.length; i++) {
            const gid = adj[f.id][i];
            if (gid < 0 || !mset.has(gid)) continue;
            const Q = pieces[pieceOf.get(gid)];
            if (Q !== P && Q.line && !found.some(L => sameLine(L, Q.line))) found.push(Q.line);
          }
        }
        if (found.length === 1) P.line = found[0];
        else if (found.length > 1) return { ok: false, reason: 'line' };
        else next.push(P);
      }
      if (next.length === pending.length) return { ok: false, reason: 'line' };
      pending = next;
    }

    const lines = new Map(), refl = new Map();
    for (const f of moving) {
      const L = pieces[pieceOf.get(f.id)].line;
      lines.set(f.id, L);
      refl.set(f.id, G.reflect(L));
    }
    return { ok: true, moving, lines, refl };
  }

  class Model {
    constructor() {
      this.facets = [];
      this.folds = [];
      this._nextFacet = 1;
      this._nextFold = 1;
      this._adj = null;
      this._map = null;
      this._hinge = null;
      this._h = null;
      this._seq = 0;             // counts operations, so the last one is known
      this._last = 0;
      this.reset();
    }

    /** A fresh, unfolded square. */
    reset() {
      this.facets = [{
        id: this._nextFacet++,
        poly: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
        edges: [{ f: [], t: 0 }, { f: [], t: 0 }, { f: [], t: 0 }, { f: [], t: 0 }],
        creases: {},
        xf: G.identity(),
        layer: 0,
        hFrom: null
      }];
      this.folds = [];
      this._invalidate();
    }

    clone() {
      const m = Object.create(Model.prototype);
      m.facets = this.facets.map(copyFacet);
      m.folds = this.folds.map(k => ({ ...k }));
      m._nextFacet = this._nextFacet;
      m._nextFold = this._nextFold;
      m._adj = null;
      m._map = null;
      m._hinge = null;
      m._h = null;
      m._seq = this._seq;
      m._last = this._last;
      return m;
    }

    _invalidate() { this._adj = null; this._map = null; this._hinge = null; this._h = null; }

    facet(id) {
      if (!this._map) {
        this._map = new Map();
        for (const f of this.facets) this._map.set(f.id, f);
      }
      return this._map.get(id);
    }

    fold(id) {
      for (const k of this.folds) if (k.id === id) return k;
      return null;
    }

    /** Bounding box of the folded model in the plane. */
    bounds() {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const f of this.facets) {
        for (const p of f.poly) {
          const q = G.apply(f.xf, p);
          if (q[0] < minX) minX = q[0];
          if (q[0] > maxX) maxX = q[0];
          if (q[1] < minY) minY = q[1];
          if (q[1] > maxY) maxY = q[1];
        }
      }
      return { minX, minY, maxX, maxY };
    }

    /** Topmost facet covering a point of the folded plane, or null. */
    facetAt(p, tol) {
      let best = null;
      for (const f of this.facets) {
        if (best && f.layer <= best.layer) continue;
        if (G.contains(f.poly, G.apply(G.inverse(f.xf), p), tol)) best = f;
      }
      return best;
    }

    /** Every facet covering p that lies in the topmost layer there. */
    facetsAt(p, tol) {
      let top = -Infinity;
      const out = [];
      for (const f of this.facets) {
        if (f.layer < top) continue;
        if (G.contains(f.poly, G.apply(G.inverse(f.xf), p), tol)) {
          if (f.layer > top) { top = f.layer; out.length = 0; }
          out.push(f);
        }
      }
      return out;
    }

    /**
     * Nearest facet within `maxDist` of a point, with the closest point on
     * it: lets a grab that lands just outside the paper's edge still catch it.
     */
    nearestFacet(p, maxDist) {
      let best = null, bd = maxDist;
      for (const f of this.facets) {
        const q = G.apply(G.inverse(f.xf), p);
        const c = G.closest(f.poly, q);
        const d = Math.hypot(c[0] - q[0], c[1] - q[1]);
        if (d < bd - 1e-12 || (best && Math.abs(d - bd) <= 1e-12 && f.layer > best.facet.layer)) {
          bd = Math.min(bd, d);
          best = { facet: f, point: G.apply(f.xf, c), dist: d };
        }
      }
      return best;
    }

    /** adj[facetId][edgeIndex] = id of the facet across that edge, or -1. */
    adjacency() {
      if (this._adj) return this._adj;
      const E = [];
      const adj = {};
      for (const f of this.facets) {
        const n = f.poly.length;
        adj[f.id] = new Array(n).fill(-1);
        for (let i = 0; i < n; i++) {
          const a = f.poly[i], b = f.poly[(i + 1) % n];
          const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
          if (len < 1e-12) continue;
          let ang = Math.atan2(dy, dx);
          if (ang < 0) ang += Math.PI;
          if (ang >= Math.PI) ang -= Math.PI;
          E.push({ f: f.id, i, ax: a[0], ay: a[1], ux: dx / len, uy: dy / len, len, ang, best: 0 });
        }
      }
      const A = 1e-6;   // edges can only be neighbours when their directions agree
      const P = 1e-7;
      const test = (e, g) => {
        if (g.f === e.f) return;
        if (Math.abs((g.ax - e.ax) * e.uy - (g.ay - e.ay) * e.ux) > P) return;   // not on e's line
        const t = (g.ax - e.ax) * e.ux + (g.ay - e.ay) * e.uy;
        const forward = e.ux * g.ux + e.uy * g.uy > 0;
        const g0 = forward ? t : t - g.len, g1 = forward ? t + g.len : t;
        const ov = Math.min(e.len, g1) - Math.max(0, g0);
        if (ov <= P) return;
        if (ov > e.best) { e.best = ov; adj[e.f][e.i] = g.f; }
        if (ov > g.best) { g.best = ov; adj[g.f][g.i] = e.f; }
      };
      E.sort((p, q) => p.ang - q.ang);
      for (let p = 0; p < E.length; p++) {
        const e = E[p];
        for (let q = p + 1; q < E.length && E[q].ang - e.ang < A; q++) test(e, E[q]);
      }
      // directions just below 0 and just below π are the same direction
      let lo = 0, hi = E.length - 1;
      while (lo < E.length && E[lo].ang < A) lo++;
      while (hi >= 0 && E[hi].ang > Math.PI - A) hi--;
      for (let p = 0; p < lo; p++) for (let q = hi + 1; q < E.length; q++) test(E[p], E[q]);
      this._adj = adj;
      return adj;
    }

    /**
     * Fold every facet on the side of `line` where the normal points
     * (mv < 0 flips the side) over onto the rest — or, with `under`, tuck it
     * underneath. Returns { fold, movingIds, h, under } or null when the line
     * does not cross the model. `h` is the hinge height in layer units.
     */
    applyFold(line, mv, under) {
      const L = mv >= 0
        ? { px: line.px, py: line.py, nx: line.nx, ny: line.ny }
        : { px: line.px, py: line.py, nx: -line.nx, ny: -line.ny };

      // The line has to cut the model: paper on both sides.
      let pos = false, neg = false;
      for (const f of this.facets) {
        for (const p of f.poly) {
          const s = G.side(L, G.apply(f.xf, p));
          if (s > SPLIT_EPS) pos = true; else if (s < -SPLIT_EPS) neg = true;
        }
      }
      if (!pos || !neg) return null;

      const foldId = this._nextFold++;
      const R = G.reflect(L);
      const hb = this.heights();          // how high every facet sits before the fold
      const moving = [], stationary = [], info = [];

      for (const f of this.facets) {
        const isMoving = G.side(L, G.apply(f.xf, G.centroid(f.poly))) > 0;
        // The same line pulled back into paper coordinates.
        const inv = G.inverse(f.xf);
        const p0 = G.apply(inv, [L.px, L.py]);
        const nl = G.applyVec(inv, [L.nx, L.ny]);
        const c = { px: p0[0], py: p0[1], nx: nl[0], ny: nl[1] };
        const sp = G.split(f.poly, c, SPLIT_EPS);
        if (!sp) {
          if (isMoving) { moving.push(f); info.push({ c, type: this._creaseType(f, under) }); }
          else stationary.push(f);
          continue;
        }
        const type = this._creaseType(f, under);
        const keep = e => ({ f: e.f.slice(), t: e.t });
        const cut = () => ({ f: [foldId], t: type });
        const rest = {
          id: this._nextFacet++,
          poly: sp.neg.poly,
          edges: sp.neg.src.map(i => (i < 0 ? cut() : keep(f.edges[i]))),
          creases: { ...f.creases },
          xf: f.xf.slice(),
          layer: f.layer,
          hFrom: f.hFrom
        };
        f.poly = sp.pos.poly;
        f.edges = sp.pos.src.map(i => (i < 0 ? cut() : keep(f.edges[i])));
        stationary.push(rest);
        moving.push(f);
        info.push({ c, type });
      }
      this.facets = stationary.concat(moving);

      let maxStat = -Infinity, minStat = Infinity, maxMov = -Infinity, minMov = Infinity;
      for (const f of stationary) {
        if (f.layer > maxStat) maxStat = f.layer;
        if (f.layer < minStat) minStat = f.layer;
      }
      const fromLayer = new Map();
      for (const f of moving) {
        fromLayer.set(f.id, f.layer);
        f.hFrom = hb.get(f.id);
        if (f.layer > maxMov) maxMov = f.layer;
        if (f.layer < minMov) minMov = f.layer;
      }
      for (const f of moving) f.xf = G.compose(R, f.xf);
      for (let m = 0; m < moving.length; m++) moving[m].creases[foldId] = info[m].c;
      this._invalidate();

      // Creases that end up lying on the fold line belong to this fold now
      // (both sides of the paper), e.g. when folding back along an old crease.
      const adj = this.adjacency();
      for (let m = 0; m < moving.length; m++) {
        const f = moving[m], n = f.poly.length, type = info[m].type;
        for (let i = 0; i < n; i++) {
          const a = f.poly[i], b = f.poly[(i + 1) % n];
          if (Math.abs(G.side(L, G.apply(f.xf, a))) > ON_LINE) continue;
          if (Math.abs(G.side(L, G.apply(f.xf, b))) > ON_LINE) continue;
          const e = f.edges[i];
          if (!e.f.length) continue;
          if (e.f[e.f.length - 1] !== foldId) e.f.push(foldId);
          e.t = type;
          const gid = adj[f.id][i];
          if (gid < 0) continue;
          const g = this.facet(gid);
          for (let j = 0; j < g.poly.length; j++) {
            const ge = g.edges[j];
            if (adj[gid][j] === f.id && ge.f.length) {
              if (ge.f[ge.f.length - 1] !== foldId) ge.f.push(foldId);
              ge.t = type;
            }
          }
        }
      }

      const ids = [];
      for (const f of moving) {
        const l0 = fromLayer.get(f.id);
        f.layer = under ? minStat - 1 - (l0 - minMov) : maxStat + 1 + (maxMov - l0);
        ids.push(f.id);
      }

      const t0 = info[0].type;
      const fold = {
        id: foldId,
        active: true,
        type: info.every(t => t.type === t0) ? t0 : 0,   // 0 = mixed valley/mountain
        n: moving.length,
        index: this.folds.length,
        prev: this._last,
        seq: ++this._seq
      };
      this._last = fold.seq;
      this.folds.push(fold);
      return { fold, movingIds: ids, under: !!under };
    }

    /** Front up + folded over → the fronts meet: valley. */
    _creaseType(f, under) {
      return (G.det(f.xf) > 0) !== !!under ? 1 : -1;
    }

    /** Hinge lines of a fold's flap in the current frame. */
    hinge(foldId) {
      if (!this._hinge || this._hinge.fold !== foldId) {
        const moving = this.facets.filter(f => f.creases[foldId]);
        this._hinge = moving.length
          ? { fold: foldId, ...computeHinge(this, foldId, moving) }
          : { fold: foldId, ok: false, reason: 'missing' };
      }
      return this._hinge;
    }

    /**
     * Would switching fold `foldId` on/off keep the sheet in one piece?
     * Fails when another fold pins the flap down ('held').
     * With `under` the flap swings down instead of up.
     */
    checkToggle(foldId, on, under) {
      const fold = this.fold(foldId);
      if (!fold) return { ok: false, reason: 'missing' };
      if (fold.active === on) return { ok: false, reason: 'state' };
      const h = this.hinge(foldId);
      if (!h.ok) return { ok: false, reason: h.reason };
      const { moving, refl } = h;
      const mset = new Set(moving.map(f => f.id));

      // The flap must stay attached to everything around it.
      const adj = this.adjacency();
      const polys = new Map();
      for (const f of moving) {
        const Rf = refl.get(f.id), n = f.poly.length;
        polys.set(f.id, f.poly.map(p => G.apply(f.xf, p)));
        for (let i = 0; i < n; i++) {
          const gid = adj[f.id][i];
          if (gid < 0) continue;
          const Rg = refl.get(gid) || IDENT;
          if (Rg === Rf) continue;
          const g = this.facet(gid);
          for (const p of [f.poly[i], f.poly[(i + 1) % n]]) {
            const a = G.apply(Rf, G.apply(f.xf, p)), b = G.apply(Rg, G.apply(g.xf, p));
            if (Math.hypot(a[0] - b[0], a[1] - b[1]) > JOIN) return { ok: false, reason: 'tear' };
          }
        }
      }

      // Nothing may lie on the side the flap has to swing through.
      let maxStat = -Infinity, minStat = Infinity, maxMov = -Infinity, minMov = Infinity;
      for (const f of moving) {
        if (f.layer > maxMov) maxMov = f.layer;
        if (f.layer < minMov) minMov = f.layer;
      }
      for (const g of this.facets) {
        if (mset.has(g.id)) continue;
        if (g.layer > maxStat) maxStat = g.layer;
        if (g.layer < minStat) minStat = g.layer;
        // skip facets that cannot be in the way of any part of the flap
        if (under ? g.layer >= maxMov : g.layer <= minMov) continue;
        const gp = g.poly.map(p => G.apply(g.xf, p));
        for (const f of moving) {
          const blocked = under ? g.layer < f.layer : g.layer > f.layer;
          if (blocked && G.overlap(polys.get(f.id), gp)) return { ok: false, reason: under ? 'blocked' : 'covered' };
        }
      }

      const layers = new Map();
      for (const f of moving) {
        layers.set(f.id, under ? minStat - 1 - (f.layer - minMov) : maxStat + 1 + (maxMov - f.layer));
      }
      return {
        ok: true, fold, moving, layers, refl: h.refl, lines: h.lines, under: !!under
      };
    }

    /** Switch a fold on (refold) or off (unfold), without looking further ahead. */
    _toggle(foldId, on) {
      let chk = this.checkToggle(foldId, on, false);
      if (!chk.ok && chk.reason === 'covered') {
        const alt = this.checkToggle(foldId, on, true);
        if (alt.ok) chk = alt;
      }
      if (!chk.ok) return chk;
      const hb = this.heights();
      const ids = [];
      for (const f of chk.moving) {
        f.xf = G.compose(chk.refl.get(f.id), f.xf);   // turn about this facet's hinge
        f.hFrom = hb.get(f.id);
        f.layer = chk.layers.get(f.id);
        ids.push(f.id);
      }
      chk.fold.active = on;
      // remember where this fold sits in the history of the model
      if (on) { chk.fold.prev = this._last; chk.fold.seq = ++this._seq; this._last = chk.fold.seq; }
      else this._last = chk.fold.prev;
      this._invalidate();
      return { ok: true, fold: chk.fold, movingIds: ids, under: chk.under };
    }

    /**
     * Switch a fold on (refold) or off (unfold). Prefers folding over; a flap
     * that is covered opens downwards instead. Refused with 'deadend' when the
     * result could no longer be opened up completely, e.g. a flap tucked under
     * the layer it is attached to.
     */
    toggleFold(foldId, on) {
      const fold = this.fold(foldId);
      if (!fold) return { ok: false, reason: 'missing' };
      // Opening the fold that was applied last just restores the state before
      // it, which was openable; anything else needs the look-ahead.
      if (on || fold.seq !== this._last) {
        const probe = this.clone();
        const res = probe._toggle(foldId, on);
        if (!res.ok) return res;
        if (!probe.canUnfoldAll(400)) return { ok: false, reason: 'deadend' };
      }
      return this._toggle(foldId, on);
    }

    /**
     * Can every fold be opened again from here? Tries newest folds first.
     * With a budget (ms) it gives up on very intricate models and says yes.
     */
    canUnfoldAll(budget) {
      const probe = this.clone();
      const t0 = Date.now();
      for (let guard = 0; guard < 2000; guard++) {
        let opened = false;
        for (let i = probe.folds.length - 1; i >= 0; i--) {
          const k = probe.folds[i];
          if (!k.active) continue;
          if (probe._toggle(k.id, false).ok) { opened = true; break; }
        }
        if (!opened) break;
        if (budget && Date.now() - t0 > budget) return true;
      }
      return probe.folds.every(k => !k.active);
    }

    /**
     * How many layers of paper lie beneath each facet where it sits
     * (0 = directly on the table). Stack order is kept in `layer`, which only
     * says which of two overlapping facets is on top and may contain large
     * gaps; height is worked out from what actually overlaps, so an unfolded
     * sheet is perfectly flat and a stack is only as tall as its layers.
     */
    heights() {
      if (this._h) return this._h;
      const fs = this.facets.slice().sort((a, b) => a.layer - b.layer);
      const box = new Map(), poly = new Map(), h = new Map();
      for (const f of fs) {
        const p = f.poly.map(q => G.apply(f.xf, q));
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const q of p) {
          if (q[0] < minX) minX = q[0];
          if (q[0] > maxX) maxX = q[0];
          if (q[1] < minY) minY = q[1];
          if (q[1] > maxY) maxY = q[1];
        }
        poly.set(f.id, p);
        box.set(f.id, [minX, minY, maxX, maxY]);
      }
      const levels = [];           // levels[k]: ids of the facets lying at height k so far
      for (let i = 0; i < fs.length; i++) {
        const f = fs[i], b = box.get(f.id), p = poly.get(f.id);
        // look for something to lie on, highest first, and stop at the first hit
        let top = -1;
        for (let k = levels.length - 1; k >= 0 && top < 0; k--) {
          for (const id of levels[k]) {
            const c = box.get(id);
            if (c[0] >= b[2] || c[2] <= b[0] || c[1] >= b[3] || c[3] <= b[1]) continue;
            if (G.overlap(p, poly.get(id))) { top = k; break; }
          }
        }
        h.set(f.id, top + 1);
        (levels[top + 1] || (levels[top + 1] = [])).push(f.id);
      }
      this._h = h;
      return h;
    }

    /** Turn the whole model over, left to right, about its own centre. */
    flip() {
      const b = this.bounds();
      const L = { px: (b.minX + b.maxX) / 2, py: 0, nx: 1, ny: 0 };
      const R = G.reflect(L);
      const hb = this.heights();
      let maxL = 0;
      for (const f of this.facets) if (f.layer > maxL) maxL = f.layer;
      const ids = [];
      for (const f of this.facets) {
        f.xf = G.compose(R, f.xf);
        f.hFrom = hb.get(f.id);
        f.layer = maxL - f.layer;
        ids.push(f.id);
      }
      this._last = ++this._seq;
      this._invalidate();
      return { line: L, movingIds: ids, half: (b.maxX - b.minX) / 2 };
    }

    /** Corners and edge midpoints that are not hidden under another layer. */
    notablePoints() {
      const pts = [], seen = new Set();
      const add = (q, f, kind) => {
        const key = Math.round(q[0] * 1e6) + ',' + Math.round(q[1] * 1e6);
        if (seen.has(key)) return;
        seen.add(key);
        const top = this.facetAt(q, 1e-7);
        if (!top || top.layer !== f.layer) return;
        pts.push({ p: q, facet: f.id, kind });
      };
      for (const f of this.facets) {
        const n = f.poly.length;
        for (let i = 0; i < n; i++) {
          const a = G.apply(f.xf, f.poly[i]);
          const b = G.apply(f.xf, f.poly[(i + 1) % n]);
          add(a, f, 'corner');
          add([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], f, 'mid');
        }
      }
      const c = this.facetAt([0, 0], 1e-7);
      if (c) pts.push({ p: [0, 0], facet: c.id, kind: 'centre' });
      return pts;
    }

    /** Every crease edge in the folded plane. */
    creaseSegments() {
      const out = [];
      for (const f of this.facets) {
        const n = f.poly.length;
        for (let i = 0; i < n; i++) {
          const e = f.edges[i];
          if (!e.f.length) continue;
          out.push({
            a: G.apply(f.xf, f.poly[i]),
            b: G.apply(f.xf, f.poly[(i + 1) % n]),
            fold: e.f[e.f.length - 1], folds: e.f, type: e.t, facet: f.id, edge: i, layer: f.layer
          });
        }
      }
      return out;
    }

    /** Ids of the folds currently folded, oldest first. */
    activeFoldIds() {
      return this.folds.filter(k => k.active).map(k => k.id);
    }
  }

  PF.Model = Model;
})(typeof window !== 'undefined' ? window : globalThis);
