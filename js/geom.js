/* geom.js — 2D geometry kernel: affine isometries, lines, convex polygons. */
(function (root) {
  'use strict';
  const PF = root.PF = root.PF || {};
  const G = {};

  /* ---------- affine maps ----------
     An isometry of the plane is stored as [a, b, c, d, tx, ty]:
       x' = a x + b y + tx
       y' = c x + d y + ty
     The linear part is orthogonal, so det = ±1 (sign = orientation). */
  G.identity = () => [1, 0, 0, 1, 0, 0];

  G.apply = (m, p) => [m[0] * p[0] + m[1] * p[1] + m[4], m[2] * p[0] + m[3] * p[1] + m[5]];

  G.applyVec = (m, v) => [m[0] * v[0] + m[1] * v[1], m[2] * v[0] + m[3] * v[1]];

  /** m ∘ n : apply n first, then m. */
  G.compose = (m, n) => [
    m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
    m[0] * n[4] + m[1] * n[5] + m[4], m[2] * n[4] + m[3] * n[5] + m[5]
  ];

  G.inverse = (m) => {
    const a = m[0], b = m[1], c = m[2], d = m[3], tx = m[4], ty = m[5];
    return [a, c, b, d, -(a * tx + c * ty), -(b * tx + d * ty)];
  };

  G.det = (m) => m[0] * m[3] - m[1] * m[2];

  /* ---------- lines ----------
     A line is { px, py, nx, ny }: a point on it and a unit normal. */
  G.side = (L, p) => (p[0] - L.px) * L.nx + (p[1] - L.py) * L.ny;

  G.reflectPoint = (L, p) => {
    const s = G.side(L, p);
    return [p[0] - 2 * s * L.nx, p[1] - 2 * s * L.ny];
  };

  G.reflect = (L) => {
    const k = 2 * (L.nx * L.px + L.ny * L.py);
    return [1 - 2 * L.nx * L.nx, -2 * L.nx * L.ny, -2 * L.nx * L.ny, 1 - 2 * L.ny * L.ny, k * L.nx, k * L.ny];
  };

  /** Perpendicular bisector of a→b; the normal points from a towards b. */
  G.bisector = (a, b) => {
    let dx = b[0] - a[0], dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-12) return null;
    dx /= len; dy /= len;
    return { px: (a[0] + b[0]) / 2, py: (a[1] + b[1]) / 2, nx: dx, ny: dy };
  };

  G.lineThrough = (p, q) => {
    let dx = q[0] - p[0], dy = q[1] - p[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-12) return null;
    dx /= len; dy /= len;
    return { px: p[0], py: p[1], nx: -dy, ny: dx };
  };

  /** Clip an infinite line against an axis-aligned box; returns [p, q] or null. */
  G.lineClipBox = (L, minX, minY, maxX, maxY) => {
    // P(t) = (px, py) + t · (−ny, nx) runs along the line
    const dx = -L.ny, dy = L.nx, o = [L.px, L.py], lo = [minX, minY], hi = [maxX, maxY];
    let t0 = -Infinity, t1 = Infinity;
    for (let i = 0; i < 2; i++) {
      const d = i === 0 ? dx : dy;
      if (Math.abs(d) < 1e-12) {
        if (o[i] < lo[i] || o[i] > hi[i]) return null;
        continue;
      }
      let a = (lo[i] - o[i]) / d, b = (hi[i] - o[i]) / d;
      if (a > b) { const s = a; a = b; b = s; }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
    }
    if (!(t1 > t0)) return null;
    return [[L.px + t0 * dx, L.py + t0 * dy], [L.px + t1 * dx, L.py + t1 * dy]];
  };

  /* ---------- convex polygons (counter-clockwise) ---------- */
  G.area = (poly) => {
    let a = 0;
    for (let i = 0, n = poly.length; i < n; i++) {
      const p = poly[i], q = poly[(i + 1) % n];
      a += p[0] * q[1] - q[0] * p[1];
    }
    return a / 2;
  };

  G.centroid = (poly) => {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0, n = poly.length; i < n; i++) {
      const p = poly[i], q = poly[(i + 1) % n];
      const w = p[0] * q[1] - q[0] * p[1];
      a += w; cx += (p[0] + q[0]) * w; cy += (p[1] + q[1]) * w;
    }
    if (Math.abs(a) < 1e-14) {
      let sx = 0, sy = 0;
      for (const p of poly) { sx += p[0]; sy += p[1]; }
      return [sx / poly.length, sy / poly.length];
    }
    return [cx / (3 * a), cy / (3 * a)];
  };

  G.contains = (poly, p, tol) => {
    tol = tol || 0;
    for (let i = 0, n = poly.length; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) < -tol) return false;
    }
    return true;
  };

  /** True when two convex polygons share interior area (touching does not count). */
  G.overlap = (A, B) => {
    const E = 1e-9;
    for (let pass = 0; pass < 2; pass++) {
      const P = pass ? B : A, Q = pass ? A : B;
      for (let i = 0, n = P.length; i < n; i++) {
        const a = P[i], b = P[(i + 1) % n];
        const ex = b[0] - a[0], ey = b[1] - a[1];
        const len = Math.hypot(ex, ey);
        if (len < 1e-12) continue;
        const nx = ey / len, ny = -ex / len;
        let pmin = Infinity, pmax = -Infinity, qmin = Infinity, qmax = -Infinity;
        for (let k = 0; k < P.length; k++) {
          const d = P[k][0] * nx + P[k][1] * ny;
          if (d < pmin) pmin = d;
          if (d > pmax) pmax = d;
        }
        for (let k = 0; k < Q.length; k++) {
          const d = Q[k][0] * nx + Q[k][1] * ny;
          if (d < qmin) qmin = d;
          if (d > qmax) qmax = d;
        }
        if (pmax <= qmin + E || qmax <= pmin + E) return false;
      }
    }
    return true;
  };

  /** Closest point of a convex polygon to p (p itself when inside). */
  G.closest = (poly, p) => {
    if (G.contains(poly, p, 0)) return p;
    let best = poly[0], bd = Infinity;
    for (let i = 0, n = poly.length; i < n; i++) {
      const a = poly[i], b = poly[(i + 1) % n];
      const ex = b[0] - a[0], ey = b[1] - a[1];
      const l2 = ex * ex + ey * ey;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / l2)) : 0;
      const q = [a[0] + t * ex, a[1] + t * ey];
      const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (d < bd) { bd = d; best = q; }
    }
    return best;
  };

  /**
   * Split a convex polygon by a line.
   * Returns null when the line misses the interior, otherwise
   * { pos: {poly, src}, neg: {poly, src} } where src[i] is the index of the
   * original edge that output edge i came from, or -1 for the new cut edge.
   */
  G.split = (poly, L, eps) => {
    const n = poly.length;
    const s = new Array(n), cls = new Array(n);
    let hasPos = false, hasNeg = false;
    for (let i = 0; i < n; i++) {
      const v = G.side(L, poly[i]);
      s[i] = v;
      cls[i] = v > eps ? 1 : (v < -eps ? -1 : 0);
      if (cls[i] > 0) hasPos = true; else if (cls[i] < 0) hasNeg = true;
    }
    if (!hasPos || !hasNeg) return null;

    const build = (sign) => {
      const out = [], tag = [];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ci = cls[i], cj = cls[j];
        if (ci * sign >= 0) { out.push(poly[i]); tag.push({ i, on: ci === 0 }); }
        if (ci * cj < 0) {
          const t = s[i] / (s[i] - s[j]);
          out.push([poly[i][0] + t * (poly[j][0] - poly[i][0]), poly[i][1] + t * (poly[j][1] - poly[i][1])]);
          tag.push({ i, on: true });
        }
      }
      const m = out.length, src = new Array(m);
      for (let k = 0; k < m; k++) {
        const a = tag[k], b = tag[(k + 1) % m];
        // Two consecutive vertices on the line: the edge between them is the cut.
        src[k] = (a.on && b.on) ? -1 : a.i;
      }
      return { poly: out, src };
    };
    const pos = build(1), neg = build(-1);
    // A sliver with no real area is not worth a facet of its own: the line is
    // effectively tangent there, so the polygon stays whole.
    if (Math.abs(G.area(pos.poly)) < 1e-10 || Math.abs(G.area(neg.poly)) < 1e-10) return null;
    return { pos, neg };
  };

  PF.G = G;
})(typeof window !== 'undefined' ? window : globalThis);
