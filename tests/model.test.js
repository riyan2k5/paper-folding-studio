/* Geometry + model tests. Run with:  node tests/model.test.js */
'use strict';
require('../js/geom.js');
require('../js/model.js');
const { G, Model } = globalThis.PF;

let passed = 0, failed = 0;
function ok(cond, msg) {
  if (cond) passed++;
  else { failed++; console.error('  FAIL: ' + msg); }
}
function section(name) { console.log('\n' + name); }

function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/** Structural invariants that must hold after every operation. */
function checkInvariants(m, label) {
  let area = 0;
  const folded = new Map();
  for (const f of m.facets) {
    ok(f.poly.length >= 3, `${label}: facet ${f.id} has < 3 vertices`);
    ok(f.edges.length === f.poly.length, `${label}: facet ${f.id} edge count`);
    const a = G.area(f.poly);
    ok(a > 1e-9, `${label}: facet ${f.id} area ${a}`);
    ok(Math.abs(Math.abs(G.det(f.xf)) - 1) < 1e-9, `${label}: facet ${f.id} not isometry`);
    area += a;
    folded.set(f.id, f.poly.map(p => G.apply(f.xf, p)));
    for (let i = 0; i < f.poly.length; i++) {
      const p = f.poly[i], q = f.poly[(i + 1) % f.poly.length], r = f.poly[(i + 2) % f.poly.length];
      const cr = (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0]);
      ok(cr > -1e-9, `${label}: facet ${f.id} not convex at vertex ${i} (${cr})`);
    }
  }
  ok(Math.abs(area - 4) < 1e-7, `${label}: total area ${area}`);

  const adj = m.adjacency();
  let joins = 0;
  for (const f of m.facets) {
    for (let i = 0; i < f.poly.length; i++) {
      const gid = adj[f.id][i];
      if (gid < 0) {
        ok(f.edges[i].f.length === 0, `${label}: facet ${f.id} edge ${i} on the sheet boundary is marked as a crease`);
        continue;
      }
      joins++;
      const g = m.facet(gid);
      for (const p of [f.poly[i], f.poly[(i + 1) % f.poly.length]]) {
        const x = G.apply(f.xf, p), y = G.apply(g.xf, p);
        ok(Math.hypot(x[0] - y[0], x[1] - y[1]) < 1e-6, `${label}: tear between facets ${f.id} and ${gid}`);
      }
    }
  }
  ok(joins > 0 || m.facets.length === 1, `${label}: no joins`);

  // Stacked facets must have distinct layers.
  const fs = m.facets;
  for (let i = 0; i < fs.length; i++) {
    for (let j = i + 1; j < fs.length; j++) {
      if (fs[i].layer === fs[j].layer && G.overlap(folded.get(fs[i].id), folded.get(fs[j].id))) {
        ok(false, `${label}: facets ${fs[i].id}/${fs[j].id} overlap on layer ${fs[i].layer}`);
      }
    }
  }
  // Height must follow the paper: a facet sits on the table (0) or directly
  // on some overlapping facet one level lower, and overlapping facets differ.
  const H = m.heights();
  for (const f of fs) {
    const h = H.get(f.id);
    let support = h === 0;
    for (const g of fs) {
      if (g === f) continue;
      const hg = H.get(g.id);
      if (G.overlap(folded.get(f.id), folded.get(g.id))) {
        ok(h !== hg, `${label}: overlapping facets ${f.id}/${g.id} share height ${h}`);
        if (hg === h - 1) support = true;
      }
    }
    ok(support, `${label}: facet ${f.id} floats at height ${h}`);
  }
  for (const k of m.folds) {
    ok(m.facets.some(f => f.creases[k.id]), `${label}: fold ${k.id} has no facets`);
  }
}

function foldX(x, moveRight) { return { px: x, py: 0, nx: moveRight ? 1 : -1, ny: 0 }; }
function foldY(y, moveUp) { return { px: 0, py: y, nx: 0, ny: moveUp ? 1 : -1 }; }

/* ------------------------------------------------------------------ */
section('Fold in half, unfold, refold');
{
  const m = new Model();
  const r = m.applyFold(foldX(0, true), 1);
  ok(!!r, 'fold applied');
  checkInvariants(m, 'half');
  ok(m.facets.length === 2, 'two facets');
  const flap = m.facet(r.movingIds[0]);
  ok(flap.layer === 1 && G.det(flap.xf) < 0, 'flap on top, back side up');
  ok(r.fold.type === 1, 'valley fold');
  ok(Math.abs(G.centroid(flap.poly)[0] - 0.5) < 1e-9, 'flap is the right half of the sheet');
  ok(Math.abs(G.apply(flap.xf, [1, 0])[0] + 1) < 1e-9, 'right edge lands on the left edge');

  const off = m.toggleFold(r.fold.id, false);
  ok(off.ok && !off.under, 'unfold allowed, over the top');
  checkInvariants(m, 'unfolded');
  ok(m.folds.length === 1 && !m.folds[0].active, 'fold kept, inactive');
  ok(m.facets.length === 2, 'crease remains in the partition');
  ok(m.facets.every(f => G.det(f.xf) > 0), 'sheet flat, front up');

  const on = m.toggleFold(r.fold.id, true);
  ok(on.ok, 'refold allowed');
  checkInvariants(m, 'refolded');
  ok(m.facet(r.movingIds[0]).layer === 1, 'flap back on top');
  ok(!m.toggleFold(r.fold.id, true).ok, 'cannot refold twice');
}

/* ------------------------------------------------------------------ */
section('Quarter fold: four layers');
{
  const m = new Model();
  m.applyFold(foldX(0, true), 1);
  const r = m.applyFold(foldY(0, true), 1);
  ok(!!r, 'second fold applied');
  checkInvariants(m, 'quarter');
  ok(m.facets.length === 4, 'four facets');
  const layers = m.facets.map(f => f.layer).sort((a, b) => a - b);
  ok(layers.join(',') === '0,1,2,3', 'layers 0..3, got ' + layers.join(','));
  const heights = m.facets.map(f => m.heights().get(f.id)).sort((a, b) => a - b);
  ok(heights.join(',') === '0,1,2,3', 'heights 0..3, got ' + heights.join(','));
}

/* ------------------------------------------------------------------ */
section('Height follows the paper, not the history');
{
  const m = new Model();
  ok(m.heights().get(m.facets[0].id) === 0, 'fresh sheet lies on the table');
  const a = m.applyFold(foldX(0, true), 1);
  ok(m.facets.map(f => m.heights().get(f.id)).sort().join(',') === '0,1', 'half fold is two layers thick');
  const b = m.applyFold(foldY(0, true), 1);
  ok(Math.max(...m.facets.map(f => m.heights().get(f.id))) === 3, 'quarter fold is four layers thick');
  m.toggleFold(b.fold.id, false);
  m.toggleFold(a.fold.id, false);
  ok(m.facets.every(f => m.heights().get(f.id) === 0), 'unfolded sheet is flat again');
  checkInvariants(m, 'flat again');

  // many folds and unfoldings must not leave the sheet hovering
  for (let i = 0; i < 30; i++) {
    m.applyFold(foldX(0.15 * (1 + (i % 3)), i % 2 === 0), 1);
    if (i % 4 === 3) m.toggleFold(m.folds[m.folds.length - 1].id, false);
  }
  const maxLayer = Math.max(...m.facets.map(f => f.layer));
  const maxHeight = Math.max(...m.facets.map(f => m.heights().get(f.id)));
  ok(maxLayer > maxHeight + 10, `stack order numbers (${maxLayer}) outgrow the stack itself (${maxHeight})`);
  for (let i = m.folds.length - 1; i >= 0; i--) if (m.folds[i].active) m.toggleFold(m.folds[i].id, false);
  ok(Math.max(...m.facets.map(f => f.layer)) > 20, 'order numbers are still large');
  ok(m.facets.every(f => m.heights().get(f.id) === 0), 'but the unfolded sheet lies flat on the table');
  checkInvariants(m, 'flat after many folds');
}

/* ------------------------------------------------------------------ */
section('Flaps that do not overlap unfold in any order');
{
  const m = new Model();
  const a = m.applyFold(G.bisector([-1, 1], [-0.5, 0.5]), -1);     // top-left corner
  const b = m.applyFold(G.bisector([1, -1], [0.5, -0.5]), -1);    // bottom-right corner
  ok(!!a && !!b, 'both folds applied');
  checkInvariants(m, 'two corners');
  const off = m.toggleFold(a.fold.id, false);
  ok(off.ok, 'older flap opens while the newer stays folded');
  checkInvariants(m, 'one corner opened');
  ok(!m.fold(a.fold.id).active && m.fold(b.fold.id).active, 'states');
  const tl = m.facet(a.movingIds[0]);
  ok(Math.abs(G.apply(tl.xf, [-1, 1])[0] + 1) < 1e-9 && G.det(tl.xf) > 0, 'corner back in place, front up');
  ok(m.toggleFold(a.fold.id, true).ok, 'and closes again');
  checkInvariants(m, 'both corners');
}

/* ------------------------------------------------------------------ */
section('A flap lying under another flap is held');
{
  const m = new Model();
  const a = m.applyFold(foldX(-1 / 3, false), 1);   // left third over
  const b = m.applyFold(foldX(1 / 3, true), 1);     // right third over, on top of it
  ok(!!a && !!b, 'letter fold');
  checkInvariants(m, 'letter fold');
  const held = m.checkToggle(a.fold.id, false);
  ok(!held.ok && held.reason === 'covered', 'older flap is held by the newer one: ' + held.reason);
  ok(m.toggleFold(b.fold.id, false).ok, 'newer flap opens');
  ok(m.toggleFold(a.fold.id, false).ok, 'then the older one');
  checkInvariants(m, 'letter opened');
}

/* ------------------------------------------------------------------ */
section('A flap pinned by a later fold is held');
{
  const m = new Model();
  const a = m.applyFold(foldX(0, true), 1);          // right half over
  const b = m.applyFold(foldX(-0.5, false), 1);      // left part over, through both layers
  ok(!!b, 'second fold applied');
  checkInvariants(m, 'pinned');
  const held = m.checkToggle(a.fold.id, false);
  ok(!held.ok && held.reason === 'covered', 'unfolding the first flap is refused: ' + held.reason);
  ok(m.toggleFold(b.fold.id, false).ok, 'the newer fold opens');
  ok(m.toggleFold(a.fold.id, false).ok, 'then the older one does too');
  checkInvariants(m, 'all open');
}

/* ------------------------------------------------------------------ */
section('A flap folded onto a flap travels with it');
{
  // Fold most of the sheet over so that the flap sticks out past the edge,
  // then fold the overhanging tip: only the flap's layer is cut.
  const m = new Model();
  const a = m.applyFold({ px: 1, py: -1, nx: -0.8, ny: -0.6 }, 1);
  ok(!!a, 'big fold applied');
  const tipPos = G.apply(m.facet(a.movingIds[0]).xf, [-1, -1]);
  ok(Math.abs(tipPos[0] - 1.56) < 1e-9 && Math.abs(tipPos[1] - 0.92) < 1e-9, 'flap overhangs: ' + tipPos);
  const b = m.applyFold(G.bisector(tipPos, [1.2, 0.6]), -1);
  ok(!!b, 'tip fold applied');
  checkInvariants(m, 'tip');
  ok(b.movingIds.length === 1, 'only the flap layer moves');
  const tip = m.facet(b.movingIds[0]);
  ok(tip.creases[a.fold.id] && tip.creases[b.fold.id], 'tip belongs to both folds');
  ok(b.fold.type === -1, 'mountain fold on the back of the flap');
  const off = m.toggleFold(a.fold.id, false);
  ok(off.ok, 'big flap opens');
  checkInvariants(m, 'carried');
  const main = m.facets.find(f => f.creases[a.fold.id] && !f.creases[b.fold.id]);
  ok(tip.layer < main.layer, 'tip ends up underneath the flap');
  ok(G.det(tip.xf) < 0 && G.det(main.xf) > 0, 'tip shows its back, flap shows its front');
  const held = m.checkToggle(b.fold.id, false);
  ok(!held.ok && held.reason === 'covered', 'tip trapped under the flap: ' + held.reason);
  ok(m.toggleFold(a.fold.id, true).ok, 'flap closes again');
  ok(m.toggleFold(b.fold.id, false).ok, 'tip can then be opened');
  checkInvariants(m, 'tip opened');
}

/* ------------------------------------------------------------------ */
section('Folding under, and flipping');
{
  const m = new Model();
  const r = m.applyFold(foldX(0, true), 1, true);
  ok(!!r && r.under, 'under fold applied');
  checkInvariants(m, 'under');
  const flap = m.facet(r.movingIds[0]);
  ok(flap.layer === -1, 'flap underneath');
  ok(r.fold.type === -1, 'mountain fold');
  const off = m.toggleFold(r.fold.id, false);
  ok(off.ok && off.under, 'opens downwards');
  checkInvariants(m, 'under opened');
  ok(m.facets.every(f => G.det(f.xf) > 0), 'flat, front up');

  const s = Math.SQRT1_2;
  const d = new Model();
  const q = d.applyFold({ px: 0, py: 0, nx: s, ny: -s }, 1);
  ok(!!q, 'diagonal fold through two corners');
  checkInvariants(d, 'diagonal');
  ok(d.facets.length === 2, 'two triangles');
  const d2 = d.clone();
  const before = d2.facets.map(f => G.det(f.xf));
  const fl = d2.flip();
  checkInvariants(d2, 'flipped');
  ok(d2.facets.every((f, i) => G.det(f.xf) === -before[i]), 'orientation reversed');
  ok(fl.movingIds.length === 2, 'everything moves');
  const fo = d2.toggleFold(q.fold.id, false);
  ok(fo.ok && fo.under, 'flap is underneath after the flip, so it opens downwards');
  checkInvariants(d2, 'flipped + unfolded');
  ok(d2.facets.every(f => G.det(f.xf) < 0), 'back side up');
  const back = d2.flip();
  ok(back.ok !== false, 'flip back');
  ok(d2.facets.every(f => G.det(f.xf) > 0), 'front side up again');
}

/* ------------------------------------------------------------------ */
section('Folding back along an existing crease keeps the partition');
{
  const m = new Model();
  const a = m.applyFold(foldX(0, true), 1);
  m.toggleFold(a.fold.id, false);
  const b = m.applyFold(foldX(0, false), 1);         // fold the left half over instead
  ok(!!b, 'fold along the same line');
  ok(m.facets.length === 2, 'no new facets, got ' + m.facets.length);
  checkInvariants(m, 'refold other side');
  ok(b.movingIds.length === 1 && m.facet(b.movingIds[0]).poly.every(p => p[0] < 1e-9), 'left half moved');
  const e = m.facet(b.movingIds[0]).edges.find(x => x.f.length);
  ok(e.f.length === 2 && e.f[0] === a.fold.id && e.f[1] === b.fold.id, 'crease belongs to both folds');
  ok(m.toggleFold(b.fold.id, false).ok, 'newer fold opens');
  ok(m.toggleFold(a.fold.id, true).ok, 'older fold closes along the same crease');
  checkInvariants(m, 'older fold closed');
}

/* ------------------------------------------------------------------ */
section('Randomised folding, flipping and toggling');
{
  const rnd = mulberry32(+(process.argv[2] || 20240607));
  let folds = 0, toggles = 0, refused = 0, flips = 0, unders = 0;
  for (let trial = 0; trial < 80; trial++) {
    const m = new Model();
    let sign = 1;
    const steps = 4 + Math.floor(rnd() * 12);
    for (let s = 0; s < steps; s++) {
      const roll = rnd();
      if (roll < 0.08) {
        m.flip(); flips++; sign = -sign;
        checkInvariants(m, `trial ${trial} step ${s} flip`);
      } else if (roll < 0.74 || !m.folds.length) {
        // grab a random point of the model and move it somewhere
        let total = 0;
        for (const f of m.facets) total += G.area(f.poly);
        let pick = rnd() * total, fa = m.facets[0];
        for (const f of m.facets) { pick -= G.area(f.poly); if (pick <= 0) { fa = f; break; } }
        let u = rnd(), v = rnd();
        if (u + v > 1) { u = 1 - u; v = 1 - v; }
        const a = fa.poly[0], b = fa.poly[1], c = fa.poly[2];
        const P = G.apply(fa.xf, [a[0] + u * (b[0] - a[0]) + v * (c[0] - a[0]), a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1])]);
        const ang = rnd() * Math.PI * 2, len = 0.1 + rnd() * 2.6;
        const Q = [P[0] + Math.cos(ang) * len, P[1] + Math.sin(ang) * len];
        const line = G.bisector(P, Q);
        // snap the line onto nearby vertices, as the app does
        let best = 0;
        for (const f of m.facets) for (const p of f.poly) {
          const sd = G.side(line, G.apply(f.xf, p));
          if (Math.abs(sd) < 1e-5 && Math.abs(sd) > Math.abs(best)) best = sd;
        }
        line.px += line.nx * best; line.py += line.ny * best;
        const under = rnd() < 0.15;
        const r = m.applyFold(line, rnd() < 0.5 ? 1 : -1, under);
        if (r) { folds++; if (under) unders++; checkInvariants(m, `trial ${trial} step ${s} fold`); }
      } else {
        const k = m.folds[Math.floor(rnd() * m.folds.length)];
        const r = m.toggleFold(k.id, !k.active);
        if (r.ok) { toggles++; checkInvariants(m, `trial ${trial} step ${s} toggle`); }
        else refused++;
      }
    }
    // everything must be unfoldable: some active fold can always be opened
    let guard = 0;
    for (;;) {
      let opened = false;
      for (let i = m.folds.length - 1; i >= 0 && !opened; i--) {
        const k = m.folds[i];
        if (!k.active) continue;
        const r = m.toggleFold(k.id, false);
        if (!r.ok) continue;
        opened = true;
        checkInvariants(m, `trial ${trial} unfold all`);
        if (++guard > 300) opened = false;
      }
      if (!opened) break;
    }
    ok(m.folds.every(k => !k.active), `trial ${trial}: could not unfold everything`);
    ok(m.facets.every(f => Math.abs(G.det(f.xf) - sign) < 1e-9), `trial ${trial}: fully unfolded sheet is flat`);
    ok(m.facets.every(f => m.heights().get(f.id) === 0), `trial ${trial}: unfolded sheet lies on the table`);
  }
  console.log(`  ${folds} folds (${unders} under), ${toggles} toggles, ${flips} flips, ${refused} refused`);
  ok(folds > 200 && toggles > 40, 'fuzz exercised enough cases');
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
