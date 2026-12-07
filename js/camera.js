/* camera.js — orbit camera over the table plane, plus a few 4×4 helpers. */
(function (root) {
  'use strict';
  const PF = root.PF;

  const M4 = {
    perspective(out, fovy, aspect, near, far) {
      const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
      out.fill(0);
      out[0] = f / aspect; out[5] = f; out[10] = (far + near) * nf; out[11] = -1; out[14] = 2 * far * near * nf;
      return out;
    },
    lookAt(out, eye, center, up) {
      let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
      let l = Math.hypot(zx, zy, zz) || 1; zx /= l; zy /= l; zz /= l;
      let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
      l = Math.hypot(xx, xy, xz) || 1; xx /= l; xy /= l; xz /= l;
      const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
      out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
      out[4] = xy; out[5] = yy; out[6] = zy; out[7] = 0;
      out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
      out[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
      out[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
      out[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
      out[15] = 1;
      return out;
    },
    mul(out, a, b) {
      const r = new Float32Array(16);
      for (let c = 0; c < 4; c++) {
        for (let rw = 0; rw < 4; rw++) {
          r[c * 4 + rw] = a[rw] * b[c * 4] + a[4 + rw] * b[c * 4 + 1] + a[8 + rw] * b[c * 4 + 2] + a[12 + rw] * b[c * 4 + 3];
        }
      }
      out.set(r);
      return out;
    },
    invert(out, m) {
      const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3], a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
      const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11], a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
      const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
      const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
      const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
      const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
      let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
      det = det ? 1 / det : 0;
      out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
      out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
      out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
      out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
      out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
      out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
      out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
      out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
      out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
      out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
      out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
      out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
      out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
      out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
      out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
      out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
      return out;
    }
  };

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  class Camera {
    constructor() {
      this.target = [0, 0, 0];
      this.az = 0;                    // around the vertical axis
      this.el = 0.98;                 // elevation above the table (rad)
      this.dist = 6.6;
      this.fov = 30 * Math.PI / 180;
      this.aspect = 1;
      this.near = 0.3;
      this.far = 150;
      this.w = 1; this.h = 1;         // viewport in CSS pixels
      this.view = new Float32Array(16);
      this.proj = new Float32Array(16);
      this.viewProj = new Float32Array(16);
      this.invViewProj = new Float32Array(16);
      this.eye = [0, 0, 0];
      this.update();
    }

    update() {
      const ce = Math.cos(this.el), se = Math.sin(this.el), sa = Math.sin(this.az), ca = Math.cos(this.az);
      this.eye = [
        this.target[0] + this.dist * ce * sa,
        this.target[1] - this.dist * ce * ca,
        this.target[2] + this.dist * se
      ];
      M4.lookAt(this.view, this.eye, this.target, [-sa, ca, 0]);
      M4.perspective(this.proj, this.fov, this.aspect, this.near, this.far);
      M4.mul(this.viewProj, this.proj, this.view);
      M4.invert(this.invViewProj, this.viewProj);
    }

    orbit(dx, dy) {
      this.az -= dx * 0.006;
      this.el = clamp(this.el + dy * 0.006, 0.2, Math.PI / 2 - 0.002);
    }

    zoom(factor) { this.dist = clamp(this.dist * factor, 2.2, 16); }

    /** World point → CSS pixel position. */
    project(p) {
      const m = this.viewProj, x = p[0], y = p[1], z = p[2] || 0;
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      return [
        ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w * 0.5 + 0.5) * this.w,
        (1 - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / w * 0.5 + 0.5)) * this.h
      ];
    }

    /** Ray through a CSS pixel. */
    ray(sx, sy) {
      const nx = sx / this.w * 2 - 1, ny = 1 - sy / this.h * 2, m = this.invViewProj;
      const un = (z) => {
        const w = m[3] * nx + m[7] * ny + m[11] * z + m[15];
        return [(m[0] * nx + m[4] * ny + m[8] * z + m[12]) / w, (m[1] * nx + m[5] * ny + m[9] * z + m[13]) / w, (m[2] * nx + m[6] * ny + m[10] * z + m[14]) / w];
      };
      const a = un(-1), b = un(1);
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(d[0], d[1], d[2]);
      return { o: a, d: [d[0] / l, d[1] / l, d[2] / l] };
    }

    /** Where a pixel's ray meets the plane z = height, or null. */
    ground(sx, sy, height) {
      const r = this.ray(sx, sy), z = height || 0;
      if (Math.abs(r.d[2]) < 1e-9) return null;
      const t = (z - r.o[2]) / r.d[2];
      if (t <= 0) return null;
      return [r.o[0] + r.d[0] * t, r.o[1] + r.d[1] * t];
    }

    /** Size of one CSS pixel on the table near point p. */
    pixelSize(p) {
      const d = Math.hypot(this.eye[0] - p[0], this.eye[1] - p[1], this.eye[2] - (p[2] || 0));
      return 2 * d * Math.tan(this.fov / 2) / this.h;
    }
  }

  PF.M4 = M4;
  PF.Camera = Camera;
})(window);
