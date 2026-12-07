/* renderer.js — WebGL2 renderer for the folded sheet.
 *
 * Everything is drawn from one dynamic vertex buffer that is rebuilt on the
 * CPU whenever the model or the animation changes. Each facet is a triangle
 * fan around its centroid; every fan triangle carries the distance to its
 * outer edge, so the fragment shader can shade creases and paper edges
 * without any extra geometry.
 *
 * Shadows are a two-channel mask of the paper projected onto the table along
 * the light direction (R: everything, G: only what is lifted off the table),
 * blurred in two passes and sampled by the table and the paper shaders.
 */
(function (root) {
  'use strict';
  const PF = root.PF, G = PF.G;

  const STRIDE = 17;          // floats per vertex
  const BASE_Z = 0.004;       // height of the lowest paper layer above the table
  const THICK = 0.0012;       // visual paper thickness
  const MASK_EXTENT = 4.5;    // half-size of the square the shadow mask covers
  const MASK_SIZE = 1024;

  const PAPER_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aWorld;
layout(location = 1) in vec2 aPaper;
layout(location = 2) in vec4 aEdge;
layout(location = 3) in vec3 aInward;
layout(location = 4) in vec3 aNormal;
layout(location = 5) in float aTint;
layout(location = 6) in float aLayer;
uniform mat4 uViewProj;
out vec3 vWorld;
out vec2 vPaper;
out vec4 vEdge;
out vec3 vInward;
out vec3 vNormal;
out float vTint;
out float vLayer;
void main() {
  vWorld = aWorld;
  vPaper = aPaper;
  vEdge = aEdge;
  vInward = aInward;
  vNormal = aNormal;
  vTint = aTint;
  vLayer = aLayer;
  gl_Position = uViewProj * vec4(aWorld, 1.0);
}`;

  const PAPER_FS = `#version 300 es
precision highp float;
in vec3 vWorld;
in vec2 vPaper;
in vec4 vEdge;
in vec3 vInward;
in vec3 vNormal;
in float vTint;
in float vLayer;
uniform vec3 uFront;
uniform vec3 uBack;
uniform vec3 uLightDir;
uniform vec3 uLightCol;
uniform vec3 uSky;
uniform vec3 uGround;
uniform vec3 uCamPos;
uniform sampler2D uMaskB;
uniform sampler2D uMaskRaw;
uniform float uExtent;
uniform float uMaskTexel;
uniform float uShadow;
uniform float uDiagram;
uniform float uOpacity;
out vec4 outColor;

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float paperGrain(vec2 p) {
  float n = vnoise(p * 70.0) * 0.45 + vnoise(p * 190.0) * 0.3 + vnoise(p * 23.0) * 0.25;
  float f1 = vnoise(vec2(p.x * 55.0 + p.y * 9.0, p.y * 380.0));
  float f2 = vnoise(vec2(p.x * 340.0, p.y * 60.0 - p.x * 11.0));
  return n * 0.62 + (f1 + f2) * 0.19;
}

void main() {
  bool front = gl_FrontFacing;
  vec3 albedo = front ? uFront : uBack;
  vec3 N = normalize(vNormal);
  if (!front) N = -N;
  albedo *= 0.945 + 0.11 * paperGrain(vPaper);

  // ---- creases and paper edges -------------------------------------------
  float code = vEdge.z;
  float fade = floor(code / 10.0 + 0.01) / 10.0;
  float type = code - floor(code / 10.0 + 0.01) * 10.0;
  float d = max(vEdge.x, 0.0);   // never negative: samples outside the triangle extrapolate
  float aa = max(fwidth(vEdge.x), 1e-6);
  vec3 L = uLightDir;
  float shade = 1.0;
  float line = 0.0;
  if (type > 0.5) {
    if (type < 2.5) {
      // flat crease: a groove (valley) or a ridge (mountain) lit from the side
      float sgn = type < 1.5 ? 1.0 : -1.0;
      shade += sgn * dot(normalize(vInward), L) * 0.36 * exp(-d / 0.017) * fade;
      line = (1.0 - smoothstep(0.0010, 0.0010 + aa * 1.5, d)) * 0.22 * fade;
    } else if (type > 3.5) {
      // folded crease: the edge of the layer on top
      line = (1.0 - smoothstep(0.0014, 0.0014 + aa * 1.5, d)) * 0.32 * fade;
    } else {
      // edge of the sheet
      line = (1.0 - smoothstep(0.0008, 0.0008 + aa * 1.5, d)) * 0.10;
    }
  }

  // ---- crease diagram overlay --------------------------------------------
  if (uDiagram > 0.5 && type > 0.5 && type < 2.5) {
    float s = vEdge.y;
    float w = 0.0042;
    float on = 1.0 - smoothstep(w - aa, w + aa, d);
    float dash;
    vec3 ink;
    if (type < 1.5) {
      float u = fract(s / 0.075), e = fwidth(s) / 0.075;
      dash = smoothstep(0.0, e, u) * (1.0 - smoothstep(0.62, 0.62 + e, u));
      ink = vec3(0.10, 0.33, 0.80);
    } else {
      float u = fract(s / 0.12), e = fwidth(s) / 0.12;
      dash = smoothstep(0.0, e, u) * (1.0 - smoothstep(0.56, 0.56 + e, u))
           + smoothstep(0.70, 0.70 + e, u) * (1.0 - smoothstep(0.84, 0.84 + e, u));
      ink = vec3(0.80, 0.17, 0.14);
    }
    albedo = mix(albedo, ink, on * dash * 0.92 * fade);
  }

  // ---- light --------------------------------------------------------------
  float ndl = max(dot(N, L), 0.0);
  vec3 amb = mix(uGround, uSky, 0.5 + 0.5 * N.z);
  vec2 suv = (vWorld.xy - L.xy * (vWorld.z / L.z)) / (2.0 * uExtent) + 0.5;
  float castSh = texture(uMaskB, suv).g;
  float lifted = smoothstep(0.012, 0.08, vWorld.z);
  float shadow = 1.0 - uShadow * castSh * (1.0 - lifted);

  // Soft contact shadow: the mask's blue channel holds the topmost layer at
  // each spot of the table, so a fragment can tell when paper lies on it.
  float contact = 0.0;
  for (int r = 0; r < 3; r++) {
    float rad = (r == 0) ? 2.0 : ((r == 1) ? 4.0 : 6.5);
    float top = 0.0;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.78539816;
      top = max(top, texture(uMaskRaw, suv + vec2(cos(a), sin(a)) * (rad * uMaskTexel)).b);
    }
    float covered = step(vLayer + 0.5, top * 64.0 - 32.0);
    contact = max(contact, covered * ((r == 0) ? 0.46 : ((r == 1) ? 0.28 : 0.15)));
  }
  shadow *= 1.0 - contact;

  vec3 V = normalize(uCamPos - vWorld);
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(N, H), 0.0), front ? 46.0 : 10.0) * (front ? 0.13 : 0.02) * shadow;

  vec3 col = (albedo * (amb + uLightCol * ndl * shadow)) * shade + uLightCol * spec;
  col = mix(col, col * 0.3, line);
  col += vec3(0.05, 0.045, 0.035) * vTint;
  outColor = vec4(pow(max(col, 0.0), vec3(1.0 / 2.2)), uOpacity);
}`;

  const MASK_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aWorld;
layout(location = 6) in float aLayer;
uniform mat4 uViewProj;
uniform vec3 uLightDir;
out float vZ;
out float vLayer;
void main() {
  vZ = aWorld.z;
  vLayer = aLayer;
  vec2 g = aWorld.xy - uLightDir.xy * (aWorld.z / uLightDir.z);
  gl_Position = uViewProj * vec4(g, 0.0, 1.0);
}`;

  const MASK_FS = `#version 300 es
precision highp float;
in float vZ;
in float vLayer;
out vec4 outColor;
void main() {
  // r: paper covers this spot, g: paper lifted off the table, b: topmost layer
  outColor = vec4(1.0, smoothstep(0.012, 0.07, vZ), clamp((vLayer + 32.0) / 64.0, 0.0, 1.0), 1.0);
}`;

  const FS_VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uDir;
out vec4 outColor;
void main() {
  vec4 c = texture(uTex, vUv) * 0.2270270270;
  c += (texture(uTex, vUv + uDir * 1.3846153846) + texture(uTex, vUv - uDir * 1.3846153846)) * 0.3162162162;
  c += (texture(uTex, vUv + uDir * 3.2307692308) + texture(uTex, vUv - uDir * 3.2307692308)) * 0.0702702703;
  outColor = c;
}`;

  const DESK_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
uniform mat4 uViewProj;
out vec3 vWorld;
void main() {
  vWorld = vec3(aPos, 0.0);
  gl_Position = uViewProj * vec4(aPos, 0.0, 1.0);
}`;

  const DESK_FS = `#version 300 es
precision highp float;
in vec3 vWorld;
uniform sampler2D uMaskA;
uniform sampler2D uMaskB;
uniform float uExtent;
uniform vec3 uBg;
uniform vec3 uMat;
uniform vec3 uLine;
uniform vec3 uLightDir;
uniform vec2 uCenter;
uniform float uContact;
uniform float uCast;
uniform float uGrid;
out vec4 outColor;

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
             mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float gridLine(vec2 p, float stepSize, float halfWidth) {
  vec2 d = abs(fract(p / stepSize - 0.5) - 0.5) * stepSize;
  vec2 fw = fwidth(p);
  vec2 a = 1.0 - smoothstep(vec2(halfWidth) - fw, vec2(halfWidth) + fw, d);
  a *= 1.0 - smoothstep(0.2, 0.55, fw / stepSize);   // fade before the lines alias
  return max(a.x, a.y);
}

void main() {
  vec2 p = vWorld.xy;
  vec2 suv = p / (2.0 * uExtent) + 0.5;
  // nudge the footprint towards the light so the sheet's own shadow peeks
  // out on the side facing away from it
  float contact = texture(uMaskA, suv + uLightDir.xy * (0.02 / (2.0 * uExtent))).r;
  float castSh = texture(uMaskB, suv).g;

  vec3 col = uMat * (0.97 + 0.06 * vnoise(p * 46.0));
  float lines = gridLine(p, 0.1, 0.0016) * 0.036
              + gridLine(p, 0.5, 0.0026) * 0.052
              + gridLine(p, 1.0, 0.0040) * 0.070;
  col = mix(col, uLine, clamp(lines * uGrid, 0.0, 1.0));

  vec2 q = p - uCenter;
  col *= 0.66 + 0.48 * exp(-dot(q, q) / 13.0);
  col *= (1.0 - uContact * contact) * (1.0 - uCast * castSh);
  col = mix(col, uBg, smoothstep(4.5, 13.0, length(q)));
  outColor = vec4(pow(max(col, 0.0), vec3(1.0 / 2.2)), 1.0);
}`;

  function hexToLinear(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255].map(v => Math.pow(v, 2.2));
  }

  function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error('Shader compile failed: ' + gl.getShaderInfoLog(s));
    }
    return s;
  }

  function program(gl, vs, fs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error('Program link failed: ' + gl.getProgramInfoLog(p));
    }
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      u[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, info.name);
    }
    return { p, u };
  }

  function target(gl, size) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fbo };
  }

  const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

  class Renderer {
    constructor(canvas) {
      const gl = canvas.getContext('webgl2', {
        antialias: true, alpha: false, depth: true, stencil: false, powerPreference: 'high-performance'
      });
      if (!gl) throw new Error('WebGL2 is not available in this browser.');
      this.gl = gl;
      this.canvas = canvas;

      this.progPaper = program(gl, PAPER_VS, PAPER_FS);
      this.progMask = program(gl, MASK_VS, MASK_FS);
      this.progBlur = program(gl, FS_VS, BLUR_FS);
      this.progDesk = program(gl, DESK_VS, DESK_FS);

      // paper
      this.vao = gl.createVertexArray();
      this.vbo = gl.createBuffer();
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      const sizes = [3, 2, 4, 3, 3, 1, 1];
      let off = 0;
      for (let i = 0; i < sizes.length; i++) {
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, sizes[i], gl.FLOAT, false, STRIDE * 4, off * 4);
        off += sizes[i];
      }

      // table
      this.vaoDesk = gl.createVertexArray();
      const quad = gl.createBuffer();
      gl.bindVertexArray(this.vaoDesk);
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-80, -80, 80, -80, 80, 80, -80, -80, 80, 80, -80, 80]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      this.vaoEmpty = gl.createVertexArray();
      gl.bindVertexArray(null);

      this.maskRaw = target(gl, MASK_SIZE);
      this.tmp = target(gl, MASK_SIZE);
      this.maskA = target(gl, MASK_SIZE);
      this.maskB = target(gl, MASK_SIZE);
      this.maskProj = new Float32Array([1 / MASK_EXTENT, 0, 0, 0, 0, 1 / MASK_EXTENT, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

      this.data = new Float32Array(STRIDE * 3 * 256);
      this.light = new Float32Array([-0.44, 0.52, 1.0]);
      const ll = Math.hypot(this.light[0], this.light[1], this.light[2]);
      for (let i = 0; i < 3; i++) this.light[i] /= ll;

      this.theme = {
        bg: hexToLinear('#14181b'),
        mat: hexToLinear('#27363a'),
        line: hexToLinear('#cfe3df')
      };
      this.front = hexToLinear('#d9412f');
      this.back = hexToLinear('#f6f1e6');
      this.shadow = 0.5;
      this.contact = 0.42;
      this.cast = 0.5;
      this.grid = 1;
      this.diagram = 0;
    }

    setPaper(frontHex, backHex) {
      this.front = hexToLinear(frontHex);
      if (backHex) this.back = hexToLinear(backHex);
    }

    resize(w, h, dpr) {
      const cw = Math.max(1, Math.round(w * dpr)), ch = Math.max(1, Math.round(h * dpr));
      if (this.canvas.width !== cw || this.canvas.height !== ch) {
        this.canvas.width = cw;
        this.canvas.height = ch;
      }
    }

    /**
     * Fill the vertex buffer for `model`. `anim` (optional) describes a flap
     * in motion: { kind: 'fold'|'flip', foldId, moving: Set, theta, under,
     * lift, line }. Returns the number of vertices.
     */
    build(model, anim, hover) {
      const adj = model.adjacency();
      const H = model.heights();
      const moving = anim ? anim.moving : null;
      let lines = null;
      if (anim && anim.kind === 'fold') {
        const h = model.hinge(anim.foldId);
        lines = h.ok ? h.lines : null;
      }
      const sinT = anim ? Math.sin(anim.theta) : 0, cosT = anim ? Math.cos(anim.theta) : 0;
      const lift = anim ? (anim.lift || 0) * sinT : 0;
      const fade = anim ? Math.round(10 * smooth(anim.theta / (0.35 * Math.PI))) : 10;

      let tris = 0;
      for (const f of model.facets) tris += f.poly.length;
      if (this.data.length < tris * 3 * STRIDE) this.data = new Float32Array(tris * 3 * STRIDE * 2);
      const D = this.data;
      let o = 0;

      for (const f of model.facets) {
        const poly = f.poly, n = poly.length, m = f.xf;
        const a = m[0], b = m[1], c = m[2], d = m[3], tx = m[4], ty = m[5];
        const cen = G.centroid(poly);
        const height = H.get(f.id);
        const zTo = BASE_Z + height * THICK;
        const isMoving = moving !== null && moving.has(f.id);
        let L = null, dir = 1, hz = 0, dz = 0;
        if (isMoving) {
          L = anim.kind === 'flip' ? anim.line : (lines ? lines.get(f.id) : null);
          dir = anim.under ? -1 : 1;
          // turn about a hinge halfway between the height the facet starts at
          // and the height it ends at
          const zFrom = BASE_Z + (f.hFrom === null || f.hFrom === undefined ? height : f.hFrom) * THICK;
          hz = (zFrom + zTo) / 2;
          dz = zFrom - hz;
        }
        let nx = L ? L.nx : 0, ny = L ? L.ny : 0;
        const lx = L ? L.px : 0, ly = L ? L.py : 0;
        if (L && anim.kind !== 'flip') {
          // The normal must point to the side the facet comes from, so that it
          // swings up and over instead of down through the table. A flip is
          // different: the whole model turns about one axis, so every facet
          // has to keep the same direction or the two halves would swing
          // towards each other instead of turning over together.
          const sx = a * cen[0] + b * cen[1] + tx - lx, sy = c * cen[0] + d * cen[1] + ty - ly;
          if (sx * nx + sy * ny > 0) { nx = -nx; ny = -ny; }
        }

        // paper point → world
        const P = (px, py) => {
          const qx = a * px + b * py + tx, qy = c * px + d * py + ty;
          if (!L) return [qx, qy, zTo + lift];
          // step back to where the facet was before the turn, then rotate about the hinge
          const s = (qx - lx) * nx + (qy - ly) * ny;
          const X = qx - 2 * s * nx - lx, Y = qy - 2 * s * ny - ly;
          const vn = X * nx + Y * ny;
          const A = vn * cosT - dir * dz * sinT;
          return [X - vn * nx + A * nx + lx, Y - vn * ny + A * ny + ly, hz + dir * vn * sinT + dz * cosT + lift];
        };
        // paper direction → world direction
        const V = (vx, vy, vz) => {
          const ax = a * vx + b * vy, ay = c * vx + d * vy;
          if (!L) return [ax, ay, vz];
          const s = ax * nx + ay * ny;
          const X = ax - 2 * s * nx, Y = ay - 2 * s * ny, Z = -vz;
          const vn = X * nx + Y * ny;
          const A = vn * cosT - dir * Z * sinT;
          return [X - vn * nx + A * nx, Y - vn * ny + A * ny, dir * vn * sinT + Z * cosT];
        };
        const sgn = G.det(m) > 0 ? 1 : -1;
        const N = V(0, 0, sgn);
        const tint = hover && hover.has(f.id) ? 1 : 0;
        const WC = P(cen[0], cen[1]);
        const detF = G.det(m);

        for (let i = 0; i < n; i++) {
          const A = poly[i], B = poly[(i + 1) % n];
          const ex = B[0] - A[0], ey = B[1] - A[1], len = Math.hypot(ex, ey) || 1e-9;
          const ux = ex / len, uy = ey / len;
          const e = f.edges[i];
          let type = 3, fk = 10;
          if (e.f.length) {
            const gid = adj[f.id][i];
            if (gid >= 0) {
              // a crease is "flat" when the facet across it continues in the same plane
              const g = model.facet(gid), gx = g.xf;
              const same = Math.abs(detF - G.det(gx)) < 0.5
                && Math.hypot(a * A[0] + b * A[1] + tx - (gx[0] * A[0] + gx[1] * A[1] + gx[4]),
                             c * A[0] + d * A[1] + ty - (gx[2] * A[0] + gx[3] * A[1] + gx[5])) < 1e-6
                && Math.hypot(a * B[0] + b * B[1] + tx - (gx[0] * B[0] + gx[1] * B[1] + gx[4]),
                             c * B[0] + d * B[1] + ty - (gx[2] * B[0] + gx[3] * B[1] + gx[5])) < 1e-6;
              type = same ? (e.t > 0 ? 1 : 2) : 4;
            }
            if (anim && anim.kind === 'fold' && e.f.indexOf(anim.foldId) >= 0) fk = fade;
          }
          const code = type + 10 * fk;
          const hgt = Math.abs(ex * (cen[1] - A[1]) - ey * (cen[0] - A[0])) / len;
          const sA = A[0] * ux + A[1] * uy, sB = B[0] * ux + B[1] * uy, sC = cen[0] * ux + cen[1] * uy;
          const inw = V(-uy, ux, 0);
          const WA = P(A[0], A[1]), WB = P(B[0], B[1]);

          for (let k = 0; k < 3; k++) {
            const W = k === 0 ? WC : (k === 1 ? WA : WB);
            const pp = k === 0 ? cen : (k === 1 ? A : B);
            D[o++] = W[0]; D[o++] = W[1]; D[o++] = W[2];
            D[o++] = pp[0]; D[o++] = pp[1];
            D[o++] = k === 0 ? hgt : 0;
            D[o++] = k === 0 ? sC : (k === 1 ? sA : sB);
            D[o++] = code; D[o++] = len;
            D[o++] = inw[0]; D[o++] = inw[1]; D[o++] = inw[2];
            D[o++] = N[0]; D[o++] = N[1]; D[o++] = N[2];
            D[o++] = tint;
            D[o++] = height;
          }
        }
      }
      return tris * 3;
    }

    draw(model, anim, cam, opts) {
      const gl = this.gl;
      opts = opts || {};
      const count = this.build(model, anim, opts.hover);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.data.subarray(0, count * STRIDE), gl.DYNAMIC_DRAW);

      // ---- shadow mask: the paper projected onto the table ------------------
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.maskRaw.fbo);
      gl.viewport(0, 0, MASK_SIZE, MASK_SIZE);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.MAX);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(this.progMask.p);
      gl.uniformMatrix4fv(this.progMask.u.uViewProj, false, this.maskProj);
      gl.uniform3fv(this.progMask.u.uLightDir, this.light);
      gl.bindVertexArray(this.vao);
      gl.drawArrays(gl.TRIANGLES, 0, count);
      gl.blendEquation(gl.FUNC_ADD);
      gl.disable(gl.BLEND);

      // ---- blur: tight for the contact shadow, wide for the cast shadow ------
      gl.useProgram(this.progBlur.p);
      gl.bindVertexArray(this.vaoEmpty);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(this.progBlur.u.uTex, 0);
      const texel = 1 / MASK_SIZE;
      const blur = (src, dst, dx, dy) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.bindTexture(gl.TEXTURE_2D, src.tex);
        gl.uniform2f(this.progBlur.u.uDir, dx * texel, dy * texel);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      };
      blur(this.maskRaw, this.tmp, 1.5, 0);
      blur(this.tmp, this.maskA, 0, 1.5);
      blur(this.maskA, this.tmp, 2.4, 0);
      blur(this.tmp, this.maskB, 0, 2.4);

      // ---- table -------------------------------------------------------------
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      const bg = this.theme.bg;
      gl.clearColor(Math.pow(bg[0], 1 / 2.2), Math.pow(bg[1], 1 / 2.2), Math.pow(bg[2], 1 / 2.2), 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);

      let pr = this.progDesk;
      gl.useProgram(pr.p);
      gl.uniformMatrix4fv(pr.u.uViewProj, false, cam.viewProj);
      gl.uniform2f(pr.u.uCenter, cam.target[0], cam.target[1]);
      gl.uniform3fv(pr.u.uBg, this.theme.bg);
      gl.uniform3fv(pr.u.uMat, this.theme.mat);
      gl.uniform3fv(pr.u.uLine, this.theme.line);
      gl.uniform3fv(pr.u.uLightDir, this.light);
      gl.uniform1f(pr.u.uExtent, MASK_EXTENT);
      gl.uniform1f(pr.u.uContact, this.contact);
      gl.uniform1f(pr.u.uCast, this.cast);
      gl.uniform1f(pr.u.uGrid, this.grid);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.maskA.tex);
      gl.uniform1i(pr.u.uMaskA, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.maskB.tex);
      gl.uniform1i(pr.u.uMaskB, 1);
      gl.bindVertexArray(this.vaoDesk);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      // ---- paper -------------------------------------------------------------
      pr = this.progPaper;
      gl.useProgram(pr.p);
      gl.uniformMatrix4fv(pr.u.uViewProj, false, cam.viewProj);
      gl.uniform3fv(pr.u.uFront, this.front);
      gl.uniform3fv(pr.u.uBack, this.back);
      gl.uniform3fv(pr.u.uLightDir, this.light);
      gl.uniform3f(pr.u.uLightCol, 0.90, 0.87, 0.82);
      gl.uniform3f(pr.u.uSky, 0.34, 0.36, 0.40);
      gl.uniform3f(pr.u.uGround, 0.16, 0.15, 0.15);
      gl.uniform3fv(pr.u.uCamPos, cam.eye);
      gl.uniform1f(pr.u.uExtent, MASK_EXTENT);
      gl.uniform1f(pr.u.uShadow, this.shadow);
      gl.uniform1f(pr.u.uDiagram, this.diagram);
      const opacity = opts.opacity === undefined ? 1 : opts.opacity;
      gl.uniform1f(pr.u.uOpacity, opacity);
      gl.uniform1i(pr.u.uMaskB, 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.maskRaw.tex);
      gl.uniform1i(pr.u.uMaskRaw, 2);
      gl.uniform1f(pr.u.uMaskTexel, 1 / MASK_SIZE);
      if (opacity < 1) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }
      gl.bindVertexArray(this.vao);
      gl.drawArrays(gl.TRIANGLES, 0, count);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
    }
  }

  PF.Renderer = Renderer;
  PF.PAPER = { BASE_Z, THICK, MASK_EXTENT };
})(window);
