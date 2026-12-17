/**
 * Pro2DEngine — Cubism-Pro-Grade WebGL2 2D Puppet Engine
 *
 * Implements full professional 2D rigging primitives:
 *  - Hierarchical RotationDeformer (rigid non-shrinking pivots)
 *  - Bicubic Catmull-Rom WarpDeformer (arbitrary NxM control grids)
 *  - Cubic-Spline PathDeformer (smooth curve bending for lips, lashes, brows)
 *  - 2D Rigid-Angle RibbonSkinning (multi-bone chains for hair strands & ties)
 *  - Post-Deform VertexGlue with smooth harmonic falloff propagation (zero-gap lip skins)
 *  - N-D Keyform Matrices (1D/2D/3D multilinear + 1D cubic) + additive blendshapes
 *  - Soft Antialiased FBO Alpha Clipping Masks (regular & inverted, cached per clip group)
 *  - Premultiplied-Alpha Blend Modes: normal, multiply, screen, add
 *  - Fixed-60Hz Multi-Stage Pendulum Physics (hair, highlights, lash bounce, tie)
 *  - High-level AI-Agent AvatarController (emotions, gaze saccades, visemes, life layer)
 */

// ---------------------------------------------------------------------------
// Math Helpers
// ---------------------------------------------------------------------------
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/** Catmull-Rom basis weights for t in [0, 1] over 4 points (p0, p1, p2, p3). */
function catmullRomWeights(t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    -0.5 * t3 + t2 - 0.5 * t,
    1.5 * t3 - 2.5 * t2 + 1.0,
    -1.5 * t3 + 2.0 * t2 + 0.5 * t,
    0.5 * t3 - 0.5 * t2,
  ];
}

/** Evaluate 1D piecewise Catmull-Rom spline with phantom endpoints. */
function evalCatmullRom1D(pts, segCount, u) {
  // pts: array of numbers of length segCount + 1, u in [0, segCount]
  if (u <= 0) {
    const slope = pts[1] - pts[0];
    return pts[0] + slope * u;
  }
  if (u >= segCount) {
    const slope = pts[segCount] - pts[segCount - 1];
    return pts[segCount] + slope * (u - segCount);
  }
  const i = Math.min(Math.floor(u), segCount - 1);
  const t = u - i;
  const p1 = pts[i];
  const p2 = pts[i + 1];
  const p0 = i > 0 ? pts[i - 1] : 2 * p1 - p2;
  const p3 = i + 2 <= segCount ? pts[i + 2] : 2 * p2 - p1;
  const w = catmullRomWeights(t);
  return w[0] * p0 + w[1] * p1 + w[2] * p2 + w[3] * p3;
}

/**
 * Evaluate a 2D Catmull-Rom bicubic patch grid.
 * gridX, gridY: Float32Array of length (cols+1)*(rows+1) in row-major order.
 * u in [0, cols], v in [0, rows] (smooth linear extrapolation outside bounds).
 */
// Scratch arrays for zero-allocation Catmull-Rom bicubic evaluation (hot 60 fps loop).
const _bicubicWx = new Float32Array(4);
const _bicubicWy = new Float32Array(4);
function fillCatmullRomWeights(t, out) {
  const t2 = t * t;
  const t3 = t2 * t;
  out[0] = -0.5 * t + t2 - 0.5 * t3;
  out[1] = 1 - 2.5 * t2 + 1.5 * t3;
  out[2] = 0.5 * t + 2 * t2 - 1.5 * t3;
  out[3] = -0.5 * t2 + 0.5 * t3;
}

function evalBicubicGrid(gridX, gridY, cols, rows, u, v, out) {
  const stride = cols + 1;
  // Clamp inside [0, cols] x [0, rows] and add linear tangent extrapolation if outside
  let uClamped = u;
  let vClamped = v;
  let duExtra = 0;
  let dvExtra = 0;
  if (u < 0) { uClamped = 0; duExtra = u; }
  else if (u > cols) { uClamped = cols; duExtra = u - cols; }
  if (v < 0) { vClamped = 0; dvExtra = v; }
  else if (v > rows) { vClamped = rows; dvExtra = v - rows; }

  const ix = Math.min(Math.floor(uClamped), cols - 1);
  const iy = Math.min(Math.floor(vClamped), rows - 1);
  const tx = uClamped - ix;
  const ty = vClamped - iy;
  fillCatmullRomWeights(tx, _bicubicWx);
  fillCatmullRomWeights(ty, _bicubicWy);

  let sx = 0;
  let sy = 0;
  for (let m = -1; m <= 2; m++) {
    const wym = _bicubicWy[m + 1];
    const gy = iy + m;
    let yIdx = gy;
    let ry = 0;
    if (gy < 0) { yIdx = 0; ry = -1; }
    else if (gy > rows) { yIdx = rows; ry = 1; }
    const rowOff = yIdx * stride;
    let rowX = 0;
    let rowY = 0;
    for (let n = -1; n <= 2; n++) {
      const gx = ix + n;
      let xIdx = gx;
      let rx = 0;
      if (gx < 0) { xIdx = 0; rx = -1; }
      else if (gx > cols) { xIdx = cols; rx = 1; }
      const baseK = rowOff + xIdx;
      let px = gridX[baseK];
      let py = gridY[baseK];
      if (rx === -1) {
        const nK = rowOff + 1;
        px = 2 * px - gridX[nK];
        py = 2 * py - gridY[nK];
      } else if (rx === 1) {
        const nK = rowOff + (cols - 1);
        px = 2 * px - gridX[nK];
        py = 2 * py - gridY[nK];
      }
      if (ry === -1) {
        const nK = stride + xIdx;
        px += gridX[xIdx] - gridX[nK];
        py += gridY[xIdx] - gridY[nK];
      } else if (ry === 1) {
        const nK = (rows - 1) * stride + xIdx;
        const bK = rows * stride + xIdx;
        px += gridX[bK] - gridX[nK];
        py += gridY[bK] - gridY[nK];
      }
      const wxn = _bicubicWx[n + 1];
      rowX += px * wxn;
      rowY += py * wxn;
    }
    sx += rowX * wym;
    sy += rowY * wym;
  }

  // Smooth continuous C0/C1 edge extrapolation if point falls outside deformer bounds
  // (interpolate boundary tangent smoothly along the orthogonal axis — NEVER snap with Math.round!)
  if (duExtra !== 0) {
    const vC = clamp(vClamped, 0, rows);
    const r0 = Math.min(Math.floor(vC), rows - 1);
    const r1 = r0 + 1;
    const tv = vC - r0;
    const cA = duExtra < 0 ? 0 : cols - 1;
    const cB = cA + 1;
    const dx0 = gridX[r0 * stride + cB] - gridX[r0 * stride + cA];
    const dy0 = gridY[r0 * stride + cB] - gridY[r0 * stride + cA];
    const dx1 = gridX[r1 * stride + cB] - gridX[r1 * stride + cA];
    const dy1 = gridY[r1 * stride + cB] - gridY[r1 * stride + cA];
    sx += lerp(dx0, dx1, tv) * duExtra;
    sy += lerp(dy0, dy1, tv) * duExtra;
  }
  if (dvExtra !== 0) {
    const uC = clamp(uClamped, 0, cols);
    const c0 = Math.min(Math.floor(uC), cols - 1);
    const c1 = c0 + 1;
    const tu = uC - c0;
    const rA = dvExtra < 0 ? 0 : rows - 1;
    const rB = rA + 1;
    const dx0 = gridX[rB * stride + c0] - gridX[rA * stride + c0];
    const dy0 = gridY[rB * stride + c0] - gridY[rA * stride + c0];
    const dx1 = gridX[rB * stride + c1] - gridX[rA * stride + c1];
    const dy1 = gridY[rB * stride + c1] - gridY[rA * stride + c1];
    sx += lerp(dx0, dx1, tu) * dvExtra;
    sy += lerp(dy0, dy1, tu) * dvExtra;
  }

  out[0] = sx;
  out[1] = sy;
}

function evalBilinearGrid(gridX, gridY, cols, rows, u, v, out) {
  const stride = cols + 1;
  const uC = clamp(u, 0, cols);
  const vC = clamp(v, 0, rows);
  const ix = Math.min(Math.floor(uC), cols - 1);
  const iy = Math.min(Math.floor(vC), rows - 1);
  const tx = u - ix; // allow natural linear extrapolation outside [0, cols]
  const ty = v - iy;

  const k00 = iy * stride + ix;
  const k10 = k00 + 1;
  const k01 = k00 + stride;
  const k11 = k01 + 1;

  const x0 = lerp(gridX[k00], gridX[k10], tx);
  const x1 = lerp(gridX[k01], gridX[k11], tx);
  const y0 = lerp(gridY[k00], gridY[k10], tx);
  const y1 = lerp(gridY[k01], gridY[k11], tx);
  out[0] = lerp(x0, x1, ty);
  out[1] = lerp(y0, y1, ty);
}

/**
 * Evaluate a Catmull-Rom 2D spline at parameter s in [0, 1].
 * Returns { x, y, tx, ty, nx, ny } (unit tangent and unit normal).
 */
function evalSpline2D(ctrlPts, s) {
  // ctrlPts: flat array [x0, y0, x1, y1, ...] length 2*M (M >= 2)
  const M = ctrlPts.length >> 1;
  const segs = M - 1;
  const u = clamp(s, 0, 1) * segs;
  const i = Math.min(Math.floor(u), segs - 1);
  const t = u - i;

  const getP = (idx) => {
    if (idx < 0) {
      return [2 * ctrlPts[0] - ctrlPts[2], 2 * ctrlPts[1] - ctrlPts[3]];
    }
    if (idx >= M) {
      const last = (M - 1) * 2;
      const prev = (M - 2) * 2;
      return [2 * ctrlPts[last] - ctrlPts[prev], 2 * ctrlPts[last + 1] - ctrlPts[prev + 1]];
    }
    return [ctrlPts[idx * 2], ctrlPts[idx * 2 + 1]];
  };

  const p0 = getP(i - 1);
  const p1 = getP(i);
  const p2 = getP(i + 1);
  const p3 = getP(i + 2);

  const t2 = t * t;
  const t3 = t2 * t;
  const w0 = -0.5 * t3 + t2 - 0.5 * t;
  const w1 = 1.5 * t3 - 2.5 * t2 + 1.0;
  const w2 = -1.5 * t3 + 2.0 * t2 + 0.5 * t;
  const w3 = 0.5 * t3 - 0.5 * t2;

  const x = w0 * p0[0] + w1 * p1[0] + w2 * p2[0] + w3 * p3[0];
  const y = w0 * p0[1] + w1 * p1[1] + w2 * p2[1] + w3 * p3[1];

  // Derivative dw/dt
  const dw0 = -1.5 * t2 + 2.0 * t - 0.5;
  const dw1 = 4.5 * t2 - 5.0 * t;
  const dw2 = -4.5 * t2 + 4.0 * t + 0.5;
  const dw3 = 1.5 * t2 - 1.0 * t;

  let dx = dw0 * p0[0] + dw1 * p1[0] + dw2 * p2[0] + dw3 * p3[0];
  let dy = dw0 * p0[1] + dw1 * p1[1] + dw2 * p2[1] + dw3 * p3[1];
  const len = Math.hypot(dx, dy) || 1e-6;
  dx /= len;
  dy /= len;
  // Normal is 90 deg CCW from tangent in screen space: (-dy, dx)
  return { x, y, tx: dx, ty: dy, nx: -dy, ny: dx };
}

/**
 * Project a point (px, py) onto a rest 2D Catmull-Rom spline via dense LUT.
 * Returns { s, d, weight } where p ≈ P(s) + d * N(s).
 */
function buildSplineLUT(ctrlPts, samples = 128) {
  const lut = new Array(samples + 1);
  const cumLen = new Float32Array(samples + 1);
  let totalLen = 0;
  for (let i = 0; i <= samples; i++) {
    const s = i / samples;
    const pt = evalSpline2D(ctrlPts, s);
    lut[i] = { s, ...pt };
    if (i > 0) {
      totalLen += Math.hypot(pt.x - lut[i - 1].x, pt.y - lut[i - 1].y);
    }
    cumLen[i] = totalLen;
  }
  return { lut, cumLen, totalLen: totalLen || 1e-6 };
}

function bindVerticesToSpline(restVerts, ctrlPts, falloffRadius = Infinity) {
  const { lut } = buildSplineLUT(ctrlPts, 160);
  const nVerts = restVerts.length >> 1;
  const sArr = new Float32Array(nVerts);
  const dArr = new Float32Array(nVerts);
  const tOffArr = new Float32Array(nVerts);
  const wArr = new Float32Array(nVerts);

  for (let v = 0; v < nVerts; v++) {
    const vx = restVerts[v * 2];
    const vy = restVerts[v * 2 + 1];
    let bestIdx = 0;
    let bestD2 = Infinity;
    for (let i = 0; i < lut.length; i++) {
      const dx = vx - lut[i].x;
      const dy = vy - lut[i].y;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestIdx = i;
      }
    }
    // Refine locally between neighbors
    const ref = lut[bestIdx];
    const dx = vx - ref.x;
    const dy = vy - ref.y;
    const dNorm = dx * ref.nx + dy * ref.ny;
    const dTang = dx * ref.tx + dy * ref.ty;
    sArr[v] = ref.s;
    dArr[v] = dNorm;
    tOffArr[v] = dTang;
    const dist = Math.sqrt(bestD2);
    if (Number.isFinite(falloffRadius) && falloffRadius > 0) {
      const q = clamp(1 - dist / falloffRadius, 0, 1);
      wArr[v] = q * q * (3 - 2 * q); // smoothstep falloff
    } else {
      wArr[v] = 1.0;
    }
  }
  return { sArr, dArr, tOffArr, wArr };
}

// ---------------------------------------------------------------------------
// N-D Keyform Evaluation (1D, 2D, 3D Multilinear + Optional 1D Cubic)
// ---------------------------------------------------------------------------
function findBracket(keys, val) {
  const n = keys.length;
  if (n === 1) return { i0: 0, i1: 0, t: 0 };
  if (val <= keys[0]) return { i0: 0, i1: 0, t: 0 };
  if (val >= keys[n - 1]) return { i0: n - 1, i1: n - 1, t: 0 };
  for (let i = 0; i < n - 1; i++) {
    if (val >= keys[i] && val <= keys[i + 1]) {
      const span = keys[i + 1] - keys[i];
      return { i0: i, i1: i + 1, t: span > 1e-8 ? (val - keys[i]) / span : 0 };
    }
  }
  return { i0: n - 1, i1: n - 1, t: 0 };
}

/**
 * Evaluate a binding over a flat Float32Array output buffer (adding to `out`).
 * binding = {
 *   params: [p0, ...],
 *   keys: [[k00, k01, ...], ...],
 *   values: [Float32Array | Array, ...], // length = product of key lengths
 *   scale?: number, // optional multiplier (default 1)
 *   cubic?: boolean, // optional smooth cubic for 1D bindings with >=3 keys
 * }
 */
/**
 * Fritsch-Carlson Monotone Cubic Hermite for 3 uniform knots (v0, v1, v2):
 *  - Passes 100% EXACTLY through v0, v1, v2 (zero drift at 9 REF anchors!)
 *  - 100% C1 continuous velocity across center knot v1 (eliminates the +39% X=0° / Y=0° velocity snap!)
 *  - Guaranteed zero overshoot (never folds triangles!)
 */
function evalMonotoneHermite3(v0, v1, v2, seg, t) {
  const d0 = v1 - v0;
  const d1 = v2 - v1;
  let m1 = 0;
  if ((d0 > 0 && d1 > 0) || (d0 < 0 && d1 < 0)) {
    m1 = (2 * d0 * d1) / (d0 + d1);
  }
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  if (seg === 0) {
    let m0 = 1.5 * d0 - 0.5 * m1;
    if (d0 === 0 || m0 * d0 < 0) m0 = 0;
    else if (Math.abs(m0) > 3 * Math.abs(d0)) m0 = 3 * d0;
    return h00 * v0 + h10 * m0 + h01 * v1 + h11 * m1;
  }
  let m2 = 1.5 * d1 - 0.5 * m1;
  if (d1 === 0 || m2 * d1 < 0) m2 = 0;
  else if (Math.abs(m2) > 3 * Math.abs(d1)) m2 = 3 * d1;
  return h00 * v1 + h10 * m1 + h01 * v2 + h11 * m2;
}

function accumulateBindingFloatArray(binding, paramMap, out) {
  const dims = binding.params.length;
  const scale = binding.scale !== undefined ? binding.scale : 1.0;
  const len = out.length;

  if (dims === 1) {
    const val = paramMap.get(binding.params[0]) ?? 0;
    const keys = binding.keys[0];
    const b = findBracket(keys, val);
    if (binding.cubic && keys.length >= 3 && b.i0 !== b.i1) {
      // Smooth Catmull-Rom across 1D keyforms
      const n = keys.length;
      const i1 = b.i0;
      const i2 = b.i1;
      const i0 = Math.max(0, i1 - 1);
      const i3 = Math.min(n - 1, i2 + 1);
      const w = catmullRomWeights(b.t);
      const v0 = binding.values[i0];
      const v1 = binding.values[i1];
      const v2 = binding.values[i2];
      const v3 = binding.values[i3];
      for (let k = 0; k < len; k++) {
        out[k] += (w[0] * v0[k] + w[1] * v1[k] + w[2] * v2[k] + w[3] * v3[k]) * scale;
      }
      return;
    }
    const v0 = binding.values[b.i0];
    if (b.i0 === b.i1 || b.t === 0) {
      for (let k = 0; k < len; k++) out[k] += v0[k] * scale;
    } else {
      const v1 = binding.values[b.i1];
      const t = b.t;
      const om = 1 - t;
      for (let k = 0; k < len; k++) out[k] += (v0[k] * om + v1[k] * t) * scale;
    }
    return;
  }

  if (dims === 2) {
    const val0 = paramMap.get(binding.params[0]) ?? 0;
    const val1 = paramMap.get(binding.params[1]) ?? 0;
    const keys0 = binding.keys[0];
    const keys1 = binding.keys[1];
    // True C1 Monotone Cubic Hermite 2D on 3x3 Head XY grids -> ZERO velocity kink across X=0° or Y=0°!
    if (binding.smooth2d && keys0.length === 3 && keys1.length === 3) {
      let seg0 = 0, t0 = 0;
      if (val0 <= keys0[0]) { seg0 = 0; t0 = 0; }
      else if (val0 >= keys0[2]) { seg0 = 1; t0 = 1; }
      else if (val0 <= keys0[1]) { seg0 = 0; t0 = (val0 - keys0[0]) / (keys0[1] - keys0[0] || 1e-6); }
      else { seg0 = 1; t0 = (val0 - keys0[1]) / (keys0[2] - keys0[1] || 1e-6); }

      let seg1 = 0, t1 = 0;
      if (val1 <= keys1[0]) { seg1 = 0; t1 = 0; }
      else if (val1 >= keys1[2]) { seg1 = 1; t1 = 1; }
      else if (val1 <= keys1[1]) { seg1 = 0; t1 = (val1 - keys1[0]) / (keys1[1] - keys1[0] || 1e-6); }
      else { seg1 = 1; t1 = (val1 - keys1[1]) / (keys1[2] - keys1[1] || 1e-6); }

      const v00 = binding.values[0], v01 = binding.values[1], v02 = binding.values[2];
      const v10 = binding.values[3], v11 = binding.values[4], v12 = binding.values[5];
      const v20 = binding.values[6], v21 = binding.values[7], v22 = binding.values[8];
      for (let k = 0; k < len; k++) {
        const c0 = evalMonotoneHermite3(v00[k], v01[k], v02[k], seg1, t1);
        const c1 = evalMonotoneHermite3(v10[k], v11[k], v12[k], seg1, t1);
        const c2 = evalMonotoneHermite3(v20[k], v21[k], v22[k], seg1, t1);
        out[k] += evalMonotoneHermite3(c0, c1, c2, seg0, t0) * scale;
      }
      return;
    }
    const b0 = findBracket(keys0, val0);
    const b1 = findBracket(keys1, val1);
    const n1 = keys1.length;
    const v00 = binding.values[b0.i0 * n1 + b1.i0];
    const v01 = binding.values[b0.i0 * n1 + b1.i1];
    const v10 = binding.values[b0.i1 * n1 + b1.i0];
    const v11 = binding.values[b0.i1 * n1 + b1.i1];
    const w00 = (1 - b0.t) * (1 - b1.t) * scale;
    const w01 = (1 - b0.t) * b1.t * scale;
    const w10 = b0.t * (1 - b1.t) * scale;
    const w11 = b0.t * b1.t * scale;
    for (let k = 0; k < len; k++) {
      out[k] += v00[k] * w00 + v01[k] * w01 + v10[k] * w10 + v11[k] * w11;
    }
    return;
  }

  if (dims === 3) {
    const b0 = findBracket(binding.keys[0], paramMap.get(binding.params[0]) ?? 0);
    const b1 = findBracket(binding.keys[1], paramMap.get(binding.params[1]) ?? 0);
    const b2 = findBracket(binding.keys[2], paramMap.get(binding.params[2]) ?? 0);
    const n1 = binding.keys[1].length;
    const n2 = binding.keys[2].length;
    const i0s = [b0.i0, b0.i1];
    const i1s = [b1.i0, b1.i1];
    const i2s = [b2.i0, b2.i1];
    const w0s = [1 - b0.t, b0.t];
    const w1s = [1 - b1.t, b1.t];
    const w2s = [1 - b2.t, b2.t];
    for (let a = 0; a < 2; a++) {
      for (let b = 0; b < 2; b++) {
        for (let c = 0; c < 2; c++) {
          const w = w0s[a] * w1s[b] * w2s[c] * scale;
          if (w === 0) continue;
          const arr = binding.values[(i0s[a] * n1 + i1s[b]) * n2 + i2s[c]];
          for (let k = 0; k < len; k++) out[k] += arr[k] * w;
        }
      }
    }
  }
}

function accumulateBindingScalar(binding, paramMap) {
  const tmp = [0];
  const dims = binding.params.length;
  const wrapped = {
    params: binding.params,
    keys: binding.keys,
    values: binding.values.map((v) => [v]),
    scale: binding.scale,
    cubic: binding.cubic,
  };
  accumulateBindingFloatArray(wrapped, paramMap, tmp);
  return tmp[0];
}

// ---------------------------------------------------------------------------
// 60Hz Multi-Stage Pendulum Physics Solver
// ---------------------------------------------------------------------------
class PendulumChain {
  constructor(def) {
    this.id = def.id;
    this.inputs = def.inputs || [];
    this.outputs = def.outputs || [];
    this.gravity = def.gravity || { x: 0, y: 1 }; // +Y is down in screen space
    this.wind = def.wind || { x: 0, y: 0 };
    const pDefs = def.particles || [
      { mobility: 1.0, delay: 1.0, acceleration: 1.0, radius: 0 },
      { mobility: 0.95, delay: 0.85, acceleration: 1.2, radius: 1.0 },
    ];
    this.particles = pDefs.map((p, idx) => ({
      mobility: p.mobility ?? 0.95,
      delay: p.delay ?? 0.9,
      acceleration: p.acceleration ?? 1.0,
      radius: p.radius ?? (idx === 0 ? 0 : 1.0),
      pos: { x: 0, y: idx === 0 ? 0 : idx * (p.radius ?? 1.0) },
      lastPos: { x: 0, y: idx === 0 ? 0 : idx * (p.radius ?? 1.0) },
      vel: { x: 0, y: 0 },
      force: { x: 0, y: 0 },
    }));
    // Compute exact cumulative rest y positions
    let yAcc = 0;
    for (let i = 0; i < this.particles.length; i++) {
      if (i > 0) yAcc += this.particles[i].radius;
      this.particles[i].pos = { x: 0, y: yAcc };
      this.particles[i].lastPos = { x: 0, y: yAcc };
      this.particles[i].lastGravity = { x: 0, y: 1 };
    }
    this.lastInputX = 0;
    this.lastInputY = 0;
    this.lastInputAngle = 0;
    this.initialized = false;
  }

  reset() {
    let yAcc = 0;
    for (let i = 0; i < this.particles.length; i++) {
      if (i > 0) yAcc += this.particles[i].radius;
      this.particles[i].pos = { x: 0, y: yAcc };
      this.particles[i].lastPos = { x: 0, y: yAcc };
      this.particles[i].vel = { x: 0, y: 0 };
      this.particles[i].force = { x: 0, y: 0 };
    }
    this.initialized = false;
  }

  step(dt, paramMap, paramDefs) {
    // 1. Gather normalized inputs
    let inX = 0;
    let inY = 0;
    let inAngle = 0;
    for (const inp of this.inputs) {
      const raw = paramMap.get(inp.param) ?? 0;
      const pDef = paramDefs.get(inp.param);
      const min = pDef ? pDef.min : -1;
      const max = pDef ? pDef.max : 1;
      const mid = pDef ? pDef.default : 0;
      const span = Math.max(Math.abs(max - mid), Math.abs(mid - min), 1e-5);
      const norm = clamp((raw - mid) / span, -1.5, 1.5) * (inp.reflect ? -1 : 1);
      const w = inp.weight ?? 1.0;
      if (inp.type === 'x') inX += norm * w;
      else if (inp.type === 'y') inY += norm * w;
      else if (inp.type === 'angle') inAngle += norm * w;
    }

    if (!this.initialized) {
      this.lastInputX = inX;
      this.lastInputY = inY;
      this.lastInputAngle = inAngle;
      this.initialized = true;
    }

    const totalAngleRad = (inAngle * 35 * Math.PI) / 180;
    const cosA = Math.cos(totalAngleRad);
    const sinA = Math.sin(totalAngleRad);

    // Move root particle directly to input translation
    const root = this.particles[0];
    root.lastPos.x = root.pos.x;
    root.lastPos.y = root.pos.y;
    root.pos.x = inX;
    root.pos.y = inY;

    // Gravity rotated by head angle (screen space: +Y down)
    const gx = this.gravity.x * cosA - this.gravity.y * sinA + this.wind.x;
    const gy = this.gravity.x * sinA + this.gravity.y * cosA + this.wind.y;
    const gLen = Math.hypot(gx, gy) || 1;
    const ngX = gx / gLen;
    const ngY = gy / gLen;

    for (let i = 1; i < this.particles.length; i++) {
      const prev = this.particles[i - 1];
      const cur = this.particles[i];

      cur.force.x = ngX * cur.acceleration;
      cur.force.y = ngY * cur.acceleration;

      cur.lastPos.x = cur.pos.x;
      cur.lastPos.y = cur.pos.y;

      // Damped Verlet-style integration (Cubism Physics formula)
      const delayFactor = clamp(cur.delay, 0.1, 2.5);
      const damping = Math.exp(-dt * (5.5 / delayFactor));
      const newX = cur.pos.x + cur.vel.x * dt * damping + cur.force.x * dt * dt * 28.0;
      const newY = cur.pos.y + cur.vel.y * dt * damping + cur.force.y * dt * dt * 28.0;

      // Constrain to exact radius from parent particle
      let dx = newX - prev.pos.x;
      let dy = newY - prev.pos.y;
      const dist = Math.hypot(dx, dy) || 1e-6;
      dx = (dx / dist) * cur.radius;
      dy = (dy / dist) * cur.radius;

      cur.pos.x = prev.pos.x + dx;
      cur.pos.y = prev.pos.y + dy;

      cur.vel.x = ((cur.pos.x - cur.lastPos.x) / dt) * cur.mobility;
      cur.vel.y = ((cur.pos.y - cur.lastPos.y) / dt) * cur.mobility;
    }

    // 2. Write outputs back to parameters
    for (const out of this.outputs) {
      const idx = clamp(out.particleIndex ?? 1, 1, this.particles.length - 1);
      const prev = this.particles[idx - 1];
      const cur = this.particles[idx];
      const dx = cur.pos.x - prev.pos.x;
      const dy = cur.pos.y - prev.pos.y;

      let value = 0;
      if (out.type === 'angle') {
        // Angle relative to straight down (+Y)
        const ang = Math.atan2(dx, dy); // radians, + when swinging right
        value = ang * (out.scale ?? 1.0);
      } else if (out.type === 'x') {
        value = dx * (out.scale ?? 1.0);
      } else if (out.type === 'y') {
        value = (dy - cur.radius) * (out.scale ?? 1.0);
      }
      if (out.reflect) value = -value;
      const pDef = paramDefs.get(out.param);
      const lo = out.clampMin ?? (pDef ? pDef.min : -1);
      const hi = out.clampMax ?? (pDef ? pDef.max : 1);
      const prevVal = paramMap.get(out.param) ?? 0;
      const weight = out.weight ?? 1.0;
      const finalVal = clamp(prevVal * (1 - weight) + value * weight, lo, hi);
      paramMap.set(out.param, finalVal);
    }

    this.lastInputX = inX;
    this.lastInputY = inY;
    this.lastInputAngle = inAngle;
  }
}

/**
 * 2-Axis Soft-Tissue Harmonic Spring-Damper Solver (`type: 'spring2d'`).
 * Built for realistic Live2D breast/chest bounce, horizontal sway, elastic
 * squash-and-stretch, and vertical fabric hem flutter (where rigid pendulums cannot stretch vertically).
 */
class Spring2DChain {
  constructor(def) {
    this.id = def.id || 'spring2d';
    this.group = def.group || 'body'; // 'breast' | 'cloth' | 'body'
    this.inputs = def.inputs || [];
    this.outputs = def.outputs || [];
    this.omegaX = def.omegaX ?? 11.5;
    this.zetaX = def.zetaX ?? 0.30;
    this.omegaY = def.omegaY ?? 14.0;
    this.zetaY = def.zetaY ?? 0.24;
    this.omegaSq = def.omegaSq ?? 16.5;
    this.zetaSq = def.zetaSq ?? 0.32;
    this.reset();
  }

  reset() {
    this.x = 0; this.vx = 0;
    this.y = 0; this.vy = 0;
    this.sq = 0; this.vsq = 0;
    this.lastInX = 0; this.lastInY = 0;
    this.initialized = false;
  }

  step(dt, paramMap, paramDefs, scaleMult = 1.0) {
    let rawX = 0, rawY = 0;
    let directX = 0, directY = 0;
    for (const inp of this.inputs) {
      const raw = paramMap.get(inp.param) ?? 0;
      const pDef = paramDefs.get(inp.param);
      const min = pDef ? pDef.min : -1;
      const max = pDef ? pDef.max : 1;
      const mid = pDef ? pDef.default : 0;
      const span = Math.max(Math.abs(max - mid), Math.abs(mid - min), 1e-5);
      const norm = clamp((raw - mid) / span, -1.5, 1.5) * (inp.reflect ? -1 : 1);
      const w = inp.weight ?? 1.0;
      if (inp.mode === 'direct') {
        if (inp.type === 'x') directX += norm * w;
        else if (inp.type === 'y') directY += norm * w;
      } else {
        if (inp.type === 'x') rawX += norm * w;
        else if (inp.type === 'y') rawY += norm * w;
      }
    }

    if (!this.initialized) {
      this.lastInX = rawX;
      this.lastInY = rawY;
      this.initialized = true;
    }

    const invDt = 1.0 / Math.max(dt, 1e-4);
    const velInX = clamp((rawX - this.lastInX) * invDt, -18.0, 18.0);
    const velInY = clamp((rawY - this.lastInY) * invDt, -18.0, 18.0);
    this.lastInX = rawX;
    this.lastInY = rawY;

    // 2nd-order damped harmonic oscillator: x'' = -w^2 (x - target) - 2*z*w*x' - impulse
    const ax = -this.omegaX * this.omegaX * (this.x - directX) - 2.0 * this.zetaX * this.omegaX * this.vx - velInX * 4.5;
    const ay = -this.omegaY * this.omegaY * (this.y - directY) - 2.0 * this.zetaY * this.omegaY * this.vy - velInY * 6.0;
    this.vx = clamp(this.vx + ax * dt, -14.0, 14.0);
    this.vy = clamp(this.vy + ay * dt, -14.0, 14.0);
    this.x = clamp(this.x + this.vx * dt, -1.35, 1.35);
    this.y = clamp(this.y + this.vy * dt, -1.35, 1.35);

    // Secondary elastic squash-and-stretch (phase-lagged behind primary vertical bounce!)
    const targetSq = clamp(-this.y * 0.60 - this.vy * 0.085, -1.2, 1.2);
    const asq = -this.omegaSq * this.omegaSq * (this.sq - targetSq) - 2.0 * this.zetaSq * this.omegaSq * this.vsq;
    this.vsq = clamp(this.vsq + asq * dt, -14.0, 14.0);
    this.sq = clamp(this.sq + this.vsq * dt, -1.3, 1.3);

    for (const out of this.outputs) {
      let val = 0;
      if (out.type === 'x') val = this.x;
      else if (out.type === 'y') val = this.y;
      else if (out.type === 'squash') val = this.sq;
      val *= (out.scale ?? 1.0) * scaleMult;
      if (out.reflect) val = -val;
      const pDef = paramDefs.get(out.param);
      const lo = out.clampMin ?? (pDef ? pDef.min : -1);
      const hi = out.clampMax ?? (pDef ? pDef.max : 1);
      const prevVal = paramMap.get(out.param) ?? 0;
      const weight = out.weight ?? 1.0;
      paramMap.set(out.param, clamp(prevVal * (1 - weight) + val * weight, lo, hi));
    }
  }
}

// ---------------------------------------------------------------------------
// WebGL2 Shaders
// ---------------------------------------------------------------------------
const VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUV;
uniform vec2 uCanvasSize;
uniform vec3 uCamera; // (centerX, centerY, zoom)
out vec2 vUV;
void main() {
  vec2 p = (aPos - uCamera.xy) * uCamera.z + uCanvasSize * 0.5;
  vec2 ndc = vec2(
    (p.x / uCanvasSize.x) * 2.0 - 1.0,
    1.0 - (p.y / uCanvasSize.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUV = aUV;
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uTex;
uniform sampler2D uMaskTex;
uniform float uOpacity;
uniform int uUseMask;
uniform int uInvertMask;
uniform vec2 uViewport;
uniform vec4 uColorTint;
out vec4 outColor;
void main() {
  vec4 c = texture(uTex, vUV);
  // Texture is uploaded premultiplied (RGB already multiplied by A)
  c *= uOpacity;
  c.rgb *= uColorTint.rgb;
  c *= uColorTint.a;

  if (uUseMask == 1) {
    vec2 screenUV = gl_FragCoord.xy / uViewport;
    float m = texture(uMaskTex, screenUV).a;
    if (uInvertMask == 1) {
      m = 1.0 - m;
    }
    c *= m;
  }

  if (c.a <= 0.0005 && max(max(c.r, c.g), c.b) <= 0.0005) discard;
  outColor = c;
}
`;

const MASK_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uTex;
uniform float uOpacity;
out vec4 outColor;
void main() {
  float a = texture(uTex, vUV).a * uOpacity;
  if (a <= 0.001) discard;
  outColor = vec4(0.0, 0.0, 0.0, a);
}
`;

// 4-Way View-Dependent Multi-View Morphing Shaders (60 FPS Client-Side WebGL2, Zero Ghosting!)
const MV_VERT_SRC = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUV0;
layout(location = 2) in vec2 aUV1;
layout(location = 3) in vec2 aUV2;
layout(location = 4) in vec2 aUV3;
uniform vec2 uCanvasSize;
uniform vec3 uCamera;
out vec2 vUV0;
out vec2 vUV1;
out vec2 vUV2;
out vec2 vUV3;
void main() {
  vec2 p = (aPos - uCamera.xy) * uCamera.z + uCanvasSize * 0.5;
  vec2 ndc = vec2(
    (p.x / uCanvasSize.x) * 2.0 - 1.0,
    1.0 - (p.y / uCanvasSize.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUV0 = aUV0;
  vUV1 = aUV1;
  vUV2 = aUV2;
  vUV3 = aUV3;
}
`;

const MV_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUV0;
in vec2 vUV1;
in vec2 vUV2;
in vec2 vUV3;
uniform sampler2D uTex0;
uniform sampler2D uTex1;
uniform sampler2D uTex2;
uniform sampler2D uTex3;
uniform vec4 uWeights;
uniform sampler2D uMaskTex;
uniform float uOpacity;
uniform int uUseMask;
uniform int uInvertMask;
uniform vec2 uViewport;
uniform vec4 uColorTint;
out vec4 outColor;
void main() {
  vec4 c = vec4(0.0);
  if (uWeights.x > 0.0005) c += texture(uTex0, vUV0) * uWeights.x;
  if (uWeights.y > 0.0005) c += texture(uTex1, vUV1) * uWeights.y;
  if (uWeights.z > 0.0005) c += texture(uTex2, vUV2) * uWeights.z;
  if (uWeights.w > 0.0005) c += texture(uTex3, vUV3) * uWeights.w;

  // Gentle linear [0.12..0.88] alpha fringe trim during crossfades (pure linear 1.31x slope — ZERO cubic pop cliff!,
  // while cleanly removing faint <12% outer-crown ghost halos at diagonal ±15°, ±15° blends!)
  float maxW = max(max(uWeights.x, uWeights.y), max(uWeights.z, uWeights.w));
  float blendAmt = 1.0 - maxW;
  if (blendAmt > 0.01 && c.a > 0.001 && c.a < 0.999) {
    vec3 rgb = c.rgb / c.a;
    float lo = 0.12 * min(1.0, blendAmt * 1.55);
    float hi = 1.0 - lo;
    float newA = clamp((c.a - lo) / max(0.001, hi - lo), 0.0, 1.0);
    c = vec4(rgb * newA, newA);
  }

  c *= uOpacity;
  c.rgb *= uColorTint.rgb;
  c *= uColorTint.a;

  if (uUseMask == 1) {
    vec2 screenUV = gl_FragCoord.xy / uViewport;
    float m = texture(uMaskTex, screenUV).a;
    if (uInvertMask == 1) {
      m = 1.0 - m;
    }
    c *= m;
  }

  if (c.a <= 0.0005 && max(max(c.r, c.g), c.b) <= 0.0005) discard;
  outColor = c;
}
`;

const MV_MASK_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUV0;
in vec2 vUV1;
in vec2 vUV2;
in vec2 vUV3;
uniform sampler2D uTex0;
uniform sampler2D uTex1;
uniform sampler2D uTex2;
uniform sampler2D uTex3;
uniform vec4 uWeights;
uniform float uOpacity;
out vec4 outColor;
void main() {
  float a = 0.0;
  if (uWeights.x > 0.0005) a += texture(uTex0, vUV0).a * uWeights.x;
  if (uWeights.y > 0.0005) a += texture(uTex1, vUV1).a * uWeights.y;
  if (uWeights.z > 0.0005) a += texture(uTex2, vUV2).a * uWeights.z;
  if (uWeights.w > 0.0005) a += texture(uTex3, vUV3).a * uWeights.w;
  a *= uOpacity;
  if (a <= 0.001) discard;
  outColor = vec4(0.0, 0.0, 0.0, a);
}
`;

function compileShader(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const err = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`Shader compile error: ${err}`);
  }
  return s;
}

function linkProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const err = gl.getProgramInfoLog(prog);
    throw new Error(`Program link error: ${err}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return prog;
}

function evalMultiViewBlendParams(mv, paramMap) {
  const findBracket = (keys, val) => {
    const n = keys.length;
    if (val <= keys[0]) return [0, 0, 0];
    if (val >= keys[n - 1]) return [n - 1, n - 1, 0];
    for (let i = 0; i < n - 1; i++) {
      if (val <= keys[i + 1]) {
        const span = keys[i + 1] - keys[i] || 1e-6;
        return [i, i + 1, (val - keys[i]) / span];
      }
    }
    return [n - 1, n - 1, 0];
  };
  const vx = paramMap.get(mv.paramX || 'ParamAngleX') ?? 0;
  const vy = paramMap.get(mv.paramY || 'ParamAngleY') ?? 0;
  const [ix0, ix1, txRaw] = findBracket(mv.keysX, vx);
  const [iy0, iy1, tyRaw] = findBracket(mv.keysY, vy);
  const applyCurve = (t) => {
    const tc = clamp(t, 0.0, 1.0);
    if (mv.blendCurve === 'linear') return tc;
    if (mv.blendCurve === 'crisp') {
      const u = clamp((tc - 0.34) / 0.32, 0.0, 1.0);
      return u * u * u * (u * (u * 6.0 - 15.0) + 10.0);
    }
    // Full-span [0..1] synchronized glide (ZERO dead-zone freeze, ZERO mid-turn rush — max slope 1.125x!)
    const sm = tc * tc * (3.0 - 2.0 * tc);
    return 0.75 * tc + 0.25 * sm;
  };
  const tx = applyCurve(txRaw);
  const ty = applyCurve(tyRaw);
  const ny = mv.keysY.length;
  return {
    i0: ix0 * ny + iy0,
    i1: ix1 * ny + iy0,
    i2: ix0 * ny + iy1,
    i3: ix1 * ny + iy1,
    w0: (1 - tx) * (1 - ty),
    w1: tx * (1 - ty),
    w2: (1 - tx) * ty,
    w3: tx * ty,
  };
}

function staticMouthSpriteForParams(paramMap) {
  const open = clamp(paramMap.get('ParamMouthOpenY') ?? 0, 0, 1.2);
  const form = clamp(paramMap.get('ParamMouthForm') ?? 0, -1, 1);
  const funnel = clamp(paramMap.get('ParamMouthFunnel') ?? 0, 0, 1);
  const tongueOut = clamp(paramMap.get('ParamTongueOut') ?? 0, 0, 1);
  if (tongueOut >= 0.35) return 11;
  if (open < 0.14) {
    if (funnel >= 0.45) return 3;
    if (form >= 0.40) return 2;
    if (form <= -0.45) return 1;
    return 0;
  }
  if (funnel >= 0.50) return open >= 0.40 ? 7 : 3;
  if (form <= -0.50) return open >= 0.65 ? 8 : 4;
  if (form >= 0.55) return open >= 0.80 ? 10 : 6;
  return open >= 0.54 ? 9 : 5;
}

/**
 * Select only the meshes and texture paths required to draw one static portrait
 * at `portraitParams` (skipping hidden expression/mouth layers and off-angle
 * multi-view textures). Pure and platform-free so it can be unit-tested in Node.
 */
export function selectPortraitAssets(modelJson, portraitParams = {}) {
  const paramDefs = new Map();
  const params = new Map();
  for (const p of modelJson?.parameters || []) {
    const def = { id: p.id, min: p.min ?? -1, default: p.default ?? 0, max: p.max ?? 1 };
    paramDefs.set(def.id, def);
    params.set(def.id, def.default);
  }
  for (const [id, rawValue] of Object.entries(portraitParams || {})) {
    if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) continue;
    const def = paramDefs.get(id);
    params.set(id, def ? clamp(rawValue, def.min, def.max) : rawValue);
  }
  if (modelJson?.mouthMode === 'sprite_swap' && !Object.prototype.hasOwnProperty.call(portraitParams || {}, 'ParamMouthSprite')) {
    params.set('ParamMouthSprite', staticMouthSpriteForParams(params));
  }

  const rawMeshes = modelJson?.meshes || [];
  const meshById = new Map();
  const restOpacity = new Map();
  for (const m of rawMeshes) {
    meshById.set(m.id, m);
    let op = m.opacity ?? 1.0;
    for (const b of m.opacityBindings || []) {
      op += accumulateBindingScalar(b, params);
    }
    restOpacity.set(m.id, clamp(op, 0, 1));
  }

  // Keep active resting arm3d segments/hands whose opacity is controlled by _evalArm3D.
  const armRestIds = new Set();
  for (const s of modelJson?.arm3d || []) {
    const handList = Array.isArray(s.handMeshes) ? s.handMeshes : [];
    if (!s.upperMesh || !s.forearmMesh || handList.length === 0) continue;
    armRestIds.add(s.upperMesh);
    armRestIds.add(s.forearmMesh);
    const handParam = s.params?.handPose;
    const handIdx = clamp(Math.round((handParam ? params.get(handParam) : 0) ?? 0), 0, handList.length - 1);
    if (handList[handIdx]) armRestIds.add(handList[handIdx]);
  }

  const keepIds = new Set();
  const queue = [];
  for (const m of rawMeshes) {
    const visible = (!m.maskOnly && (restOpacity.get(m.id) ?? 0) > 0.001) || armRestIds.has(m.id);
    if (visible) {
      keepIds.add(m.id);
      queue.push(m);
    }
  }
  while (queue.length > 0) {
    const cur = queue.pop();
    for (const cid of cur.clipIds || []) {
      if (keepIds.has(cid)) continue;
      const mask = meshById.get(cid);
      if (mask && (restOpacity.get(cid) ?? 0) > 0.001) {
        keepIds.add(cid);
        queue.push(mask);
      }
    }
  }

  const activeMeshes = rawMeshes.filter((m) => keepIds.has(m.id));
  const uniqueTexPaths = new Set();
  const activeViewByMesh = new Map();
  for (const m of activeMeshes) {
    const mv = m.multiView;
    if (
      mv &&
      Array.isArray(mv.textures) &&
      mv.textures.length > 0 &&
      Array.isArray(mv.keysX) &&
      mv.keysX.length > 0 &&
      Array.isArray(mv.keysY) &&
      mv.keysY.length > 0
    ) {
      const b = evalMultiViewBlendParams(mv, params);
      const idxs = [b.i0, b.i1, b.i2, b.i3];
      const weights = [b.w0, b.w1, b.w2, b.w3];
      const activeIndices = new Set();
      for (let k = 0; k < 4; k++) {
        const idx = idxs[k];
        if (weights[k] > 1e-4 && idx >= 0 && idx < mv.textures.length) {
          activeIndices.add(idx);
        }
      }
      if (activeIndices.size === 0 && b.i0 >= 0 && b.i0 < mv.textures.length) {
        activeIndices.add(b.i0);
      }
      if (activeIndices.size > 0) {
        activeViewByMesh.set(m, activeIndices);
        for (const idx of activeIndices) {
          if (mv.textures[idx]) uniqueTexPaths.add(mv.textures[idx]);
        }
        continue;
      }
    }
    if (m.texture) uniqueTexPaths.add(m.texture);
    if (mv && Array.isArray(mv.textures)) {
      for (const tp of mv.textures) uniqueTexPaths.add(tp);
    }
  }

  return { activeMeshes, uniqueTexPaths, activeViewByMesh };
}

// ---------------------------------------------------------------------------
// Main Engine Class
// ---------------------------------------------------------------------------
export class Pro2DEngine {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      stencil: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
    });
    if (!this.gl) throw new Error('WebGL2 not supported');

    this.program = linkProgram(this.gl, VERT_SRC, FRAG_SRC);
    this.maskProgram = linkProgram(this.gl, VERT_SRC, MASK_FRAG_SRC);
    this.mvProgram = linkProgram(this.gl, MV_VERT_SRC, MV_FRAG_SRC);
    this.mvMaskProgram = linkProgram(this.gl, MV_VERT_SRC, MV_MASK_FRAG_SRC);

    this.uLocs = {
      canvasSize: this.gl.getUniformLocation(this.program, 'uCanvasSize'),
      camera: this.gl.getUniformLocation(this.program, 'uCamera'),
      tex: this.gl.getUniformLocation(this.program, 'uTex'),
      maskTex: this.gl.getUniformLocation(this.program, 'uMaskTex'),
      opacity: this.gl.getUniformLocation(this.program, 'uOpacity'),
      useMask: this.gl.getUniformLocation(this.program, 'uUseMask'),
      invertMask: this.gl.getUniformLocation(this.program, 'uInvertMask'),
      viewport: this.gl.getUniformLocation(this.program, 'uViewport'),
      colorTint: this.gl.getUniformLocation(this.program, 'uColorTint'),
    };
    this.maskLocs = {
      canvasSize: this.gl.getUniformLocation(this.maskProgram, 'uCanvasSize'),
      camera: this.gl.getUniformLocation(this.maskProgram, 'uCamera'),
      tex: this.gl.getUniformLocation(this.maskProgram, 'uTex'),
      opacity: this.gl.getUniformLocation(this.maskProgram, 'uOpacity'),
    };
    this.mvLocs = {
      canvasSize: this.gl.getUniformLocation(this.mvProgram, 'uCanvasSize'),
      camera: this.gl.getUniformLocation(this.mvProgram, 'uCamera'),
      tex0: this.gl.getUniformLocation(this.mvProgram, 'uTex0'),
      tex1: this.gl.getUniformLocation(this.mvProgram, 'uTex1'),
      tex2: this.gl.getUniformLocation(this.mvProgram, 'uTex2'),
      tex3: this.gl.getUniformLocation(this.mvProgram, 'uTex3'),
      weights: this.gl.getUniformLocation(this.mvProgram, 'uWeights'),
      maskTex: this.gl.getUniformLocation(this.mvProgram, 'uMaskTex'),
      opacity: this.gl.getUniformLocation(this.mvProgram, 'uOpacity'),
      useMask: this.gl.getUniformLocation(this.mvProgram, 'uUseMask'),
      invertMask: this.gl.getUniformLocation(this.mvProgram, 'uInvertMask'),
      viewport: this.gl.getUniformLocation(this.mvProgram, 'uViewport'),
      colorTint: this.gl.getUniformLocation(this.mvProgram, 'uColorTint'),
    };
    this.mvMaskLocs = {
      canvasSize: this.gl.getUniformLocation(this.mvMaskProgram, 'uCanvasSize'),
      camera: this.gl.getUniformLocation(this.mvMaskProgram, 'uCamera'),
      tex0: this.gl.getUniformLocation(this.mvMaskProgram, 'uTex0'),
      tex1: this.gl.getUniformLocation(this.mvMaskProgram, 'uTex1'),
      tex2: this.gl.getUniformLocation(this.mvMaskProgram, 'uTex2'),
      tex3: this.gl.getUniformLocation(this.mvMaskProgram, 'uTex3'),
      weights: this.gl.getUniformLocation(this.mvMaskProgram, 'uWeights'),
      opacity: this.gl.getUniformLocation(this.mvMaskProgram, 'uOpacity'),
    };

    this.model = null;
    this.paramDefs = new Map();
    this.params = new Map();
    this.deformers = new Map();
    this.deformerOrder = [];
    this.meshes = [];
    this.meshMap = new Map();
    this.glues = [];
    this.physicsChains = [];
    this.physicsEnabled = true;
    this.breastBounceScale = 1.0;
    this.physicsAccum = 0;

    this.camera = { x: 1024, y: 1024, zoom: 1.0 };
    this.bgColor = options.bgColor || [0, 0, 0, 0];

    this.maskFBO = null;
    this.maskTex = null;
    this.maskW = 0;
    this.maskH = 0;

    this._tmpPt = [0, 0];
    this.lastGlueMaxGapPx = 0;
  }

  _ensureMaskFBO(w, h) {
    if (this.maskFBO && this.maskW === w && this.maskH === h) return;
    const gl = this.gl;
    if (this.maskTex) gl.deleteTexture(this.maskTex);
    if (this.maskFBO) gl.deleteFramebuffer(this.maskFBO);
    this.maskW = w;
    this.maskH = h;

    this.maskTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.maskFBO = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.maskFBO);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.maskTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  async _loadTexture(src, signal = null) {
    if (signal?.aborted) {
      throw new DOMException('Texture load aborted', 'AbortError');
    }
    const gl = this.gl;
    let source = src;
    if (typeof src === 'string') {
      source = await new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        const cleanup = () => {
          img.onload = null;
          img.onerror = null;
          signal?.removeEventListener('abort', onAbort);
        };
        const onAbort = () => {
          cleanup();
          img.src = '';
          reject(new DOMException('Texture load aborted', 'AbortError'));
        };
        if (signal) {
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener('abort', onAbort, { once: true });
        }
        img.onload = () => {
          cleanup();
          resolve(img);
        };
        img.onerror = (e) => {
          cleanup();
          reject(new Error(`Failed to load texture ${src}: ${e}`));
        };
        img.src = src;
      });
    }
    if (signal?.aborted) {
      throw new DOMException('Texture load aborted', 'AbortError');
    }
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic') || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
    if (aniso) {
      const maxA = Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 4);
      gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, maxA);
    }
    return { tex, width: source.width, height: source.height };
  }

  /**
   * Load a Pro2D model JSON + textures (textureBaseUrl or inline textureMap { name: Image|Canvas|URL }).
   * Optional `options`:
   *   - `signal`: AbortSignal that cancels in-flight texture fetches cleanly.
   *   - `portraitParams`: when set, only meshes and multi-view textures visible in that static pose are loaded.
   */
  async loadModel(modelJson, textureBaseUrl = '', textureMap = null, textureQuery = '', options = null) {
    const signal = options?.signal ?? null;
    const portraitParams = options?.portraitParams ?? null;
    if (signal?.aborted) {
      throw new DOMException('Model load aborted', 'AbortError');
    }
    this.model = modelJson;
    this.canvasWidth = modelJson.canvas?.width || 2048;
    this.canvasHeight = modelJson.canvas?.height || 2048;
    this.camera = { x: this.canvasWidth * 0.5, y: this.canvasHeight * 0.5, zoom: 1.0 };

    // 1. Parameters
    this.paramDefs.clear();
    this.params.clear();
    for (const p of modelJson.parameters || []) {
      const def = {
        id: p.id,
        min: p.min ?? -1,
        default: p.default ?? 0,
        max: p.max ?? 1,
      };
      this.paramDefs.set(def.id, def);
      this.params.set(def.id, def.default);
    }

    // 2. Deformers
    this.deformers.clear();
    this.deformerOrder = [];
    for (const d of modelJson.deformers || []) {
      const node = {
        id: d.id,
        type: d.type, // 'rotation' | 'warp'
        parent: d.parent || null,
        // Rotation fields
        pivot: d.pivot ? [d.pivot[0], d.pivot[1]] : [0, 0],
        restAngle: d.restAngle || 0,
        restScale: d.restScale ? [d.restScale[0], d.restScale[1]] : [1, 1],
        // Warp fields
        cols: d.cols || 2,
        rows: d.rows || 2,
        bounds: d.bounds || [0, 0, this.canvasWidth, this.canvasHeight],
        interp: d.interp || 'bicubic',
        restGridX: null,
        restGridY: null,
        curGridX: null,
        curGridY: null,
        // Runtime rotation state
        curTx: 0,
        curTy: 0,
        curAngleDeg: 0,
        curScaleX: 1,
        curScaleY: 1,
        // Bindings
        bindings: (d.bindings || []).map((b) => ({
          ...b,
          values: b.values.map((v) => (Array.isArray(v) ? Float32Array.from(v) : v)),
        })),
      };
      if (node.type === 'warp') {
        const count = (node.cols + 1) * (node.rows + 1);
        node.restGridX = new Float32Array(count);
        node.restGridY = new Float32Array(count);
        if (d.restGrid) {
          for (let i = 0; i < count; i++) {
            node.restGridX[i] = d.restGrid[i * 2];
            node.restGridY[i] = d.restGrid[i * 2 + 1];
          }
        } else {
          const [x0, y0, x1, y1] = node.bounds;
          let k = 0;
          for (let r = 0; r <= node.rows; r++) {
            const fy = y0 + ((y1 - y0) * r) / node.rows;
            for (let c = 0; c <= node.cols; c++) {
              node.restGridX[k] = x0 + ((x1 - x0) * c) / node.cols;
              node.restGridY[k] = fy;
              k++;
            }
          }
        }
        node.curGridX = new Float32Array(node.restGridX);
        node.curGridY = new Float32Array(node.restGridY);
        node._deltaBuf = new Float32Array(count * 2);
      } else {
        node._rotBuf = new Float32Array(5); // [tx, ty, angleDeg, dScaleX, dScaleY]
      }
      this.deformers.set(node.id, node);
      this.deformerOrder.push(node);
    }

    // 3. Textures & Meshes (parallel preload of ONLY active/clip-referenced textures for instant startup!)
    const texCache = new Map();
    const resolveTex = async (texPath) => {
      if (texCache.has(texPath)) return texCache.get(texPath);
      let src = texPath;
      if (textureMap && textureMap[texPath]) {
        src = textureMap[texPath];
      } else if (textureBaseUrl && !texPath.startsWith('http') && !texPath.startsWith('data:')) {
        const cleanTex = texPath.replace(/^\/+/, '');
        src = `${textureBaseUrl.replace(/\/$/, '')}/${cleanTex}${textureQuery ? `?${textureQuery}` : ''}`;
      }
      const promise = this._loadTexture(src, signal);
      texCache.set(texPath, promise);
      return promise;
    };

    const rawMeshes = modelJson.meshes || [];
    let activeMeshes;
    let uniqueTexPaths;
    let activeViewByMesh = null;
    if (portraitParams) {
      const selected = selectPortraitAssets(modelJson, portraitParams);
      activeMeshes = selected.activeMeshes;
      uniqueTexPaths = selected.uniqueTexPaths;
      activeViewByMesh = selected.activeViewByMesh;
    } else {
      const referencedClips = new Set();
      for (const m of rawMeshes) {
        for (const cid of m.clipIds || []) referencedClips.add(cid);
      }
      activeMeshes = rawMeshes.filter((m) => {
        const hasOp = (m.opacity ?? 1.0) > 0.0 || (m.opacityBindings && m.opacityBindings.length > 0);
        return hasOp || referencedClips.has(m.id);
      });
      uniqueTexPaths = new Set();
      for (const m of activeMeshes) {
        if (m.texture) uniqueTexPaths.add(m.texture);
        if (m.multiView && Array.isArray(m.multiView.textures)) {
          for (const tp of m.multiView.textures) uniqueTexPaths.add(tp);
        }
      }
    }
    // Kick off all unique texture downloads concurrently!
    await Promise.all(Array.from(uniqueTexPaths).map((tp) => resolveTex(tp)));
    if (signal?.aborted) {
      throw new DOMException('Model load aborted', 'AbortError');
    }

    const gl = this.gl;
    this.meshes = [];
    this.meshMap.clear();
    for (const m of activeMeshes) {
      const activeViews = activeViewByMesh?.get(m) ?? null;
      let texObj;
      if (m.multiView && activeViews && activeViews.size > 0) {
        const primaryIdx = activeViews.values().next().value;
        texObj = await resolveTex(m.multiView.textures[primaryIdx]);
      } else {
        texObj = await resolveTex(m.texture);
      }
      const restVerts = Float32Array.from(m.vertices);
      const uvs = Float32Array.from(m.uvs);
      const indices = m.indices.length > 65535 ? Uint32Array.from(m.indices) : Uint16Array.from(m.indices);

      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);

      const posBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, restVerts, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      const uvBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuf);
      gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);

      const idxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      gl.bindVertexArray(null);

      // Optional PathDeformer binding
      let pathDef = null;
      if (m.pathDeformer) {
        const pd = m.pathDeformer;
        const restCtrl = Float32Array.from(pd.restPoints);
        const bind = bindVerticesToSpline(restVerts, restCtrl, pd.falloffRadius ?? Infinity);
        pathDef = {
          restPoints: restCtrl,
          curPoints: new Float32Array(restCtrl),
          deltaBuf: new Float32Array(restCtrl.length),
          bindings: (pd.bindings || []).map((b) => ({
            ...b,
            values: b.values.map((v) => Float32Array.from(v)),
          })),
          ...bind,
          thicknessScale: pd.thicknessScale ?? 1.0,
        };
      }

      // Optional RibbonSkinning binding
      let skinDef = null;
      if (m.ribbonSkin) {
        const rs = m.ribbonSkin;
        // bones: [{ x, y, length, restAngleDeg, angleParam, angleScale, ... }]
        const bones = rs.bones.map((b, bi) => ({
          ...b,
          restX: b.x,
          restY: b.y,
          restAngleRad: ((b.restAngleDeg ?? 90) * Math.PI) / 180,
          curX: b.x,
          curY: b.y,
          curAngleRad: ((b.restAngleDeg ?? 90) * Math.PI) / 180,
          index: bi,
        }));
        // Compute smooth vertex weights if not explicitly provided
        const nV = restVerts.length >> 1;
        let weights = rs.weights;
        if (!weights) {
          weights = this._autoComputeRibbonWeights(restVerts, bones);
        }
        skinDef = { bones, weights };
      }

      // Optional Multi-View View-Dependent Morphable Textures (3x3 view grid, zero ghosting!)
      let multiViewObj = null;
      if (m.multiView) {
        const mv = m.multiView;
        const mvTextures = [];
        for (let vi = 0; vi < mv.textures.length; vi++) {
          if (activeViews && !activeViews.has(vi)) {
            mvTextures.push(texObj.tex);
          } else {
            const tObj = await resolveTex(mv.textures[vi]);
            mvTextures.push(tObj.tex);
          }
        }
        const mvUvBufs = mv.uvs.map((uvArr) => {
          const buf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          gl.bufferData(gl.ARRAY_BUFFER, Float32Array.from(uvArr), gl.STATIC_DRAW);
          return buf;
        });
        const mvVao = gl.createVertexArray();
        gl.bindVertexArray(mvVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.enableVertexAttribArray(1);
        gl.enableVertexAttribArray(2);
        gl.enableVertexAttribArray(3);
        gl.enableVertexAttribArray(4);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf);
        gl.bindVertexArray(null);
        multiViewObj = {
          paramX: mv.paramX || 'ParamAngleX',
          paramY: mv.paramY || 'ParamAngleY',
          keysX: mv.keysX,
          keysY: mv.keysY,
          blendCurve: mv.blendCurve || 'smooth',
          textures: mvTextures,
          uvBufs: mvUvBufs,
          vao: mvVao,
        };
      }

      const meshObj = {
        id: m.id,
        group: m.group || 'default',
        parentDeformer: m.parentDeformer || null,
        drawOrder: m.drawOrder ?? 0,
        curDrawOrder: m.drawOrder ?? 0,
        opacity: m.opacity ?? 1.0,
        curOpacity: m.opacity ?? 1.0,
        blendMode: m.blendMode || 'normal',
        clipIds: m.clipIds || [],
        clipInvert: Boolean(m.clipInvert),
        maskOnly: Boolean(m.maskOnly),
        colorTint: m.colorTint || [1, 1, 1, 1],
        texture: texObj.tex,
        restVerts,
        curVerts: new Float32Array(restVerts),
        uvs,
        indices,
        indexType: indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
        vao,
        posBuf,
        vertexBindings: (m.vertexBindings || []).map((b) => ({
          ...b,
          values: b.values.map((v) => Float32Array.from(v)),
        })),
        opacityBindings: m.opacityBindings || [],
        drawOrderBindings: m.drawOrderBindings || [],
        pathDeformer: pathDef,
        ribbonSkin: skinDef,
        multiView: multiViewObj,
      };
      this.meshes.push(meshObj);
      this.meshMap.set(meshObj.id, meshObj);
    }

    // 4. Vertex Glues (with optional smooth harmonic falloff propagation)
    this.glues = (modelJson.glues || []).map((g) => ({
      id: g.id || `${g.meshA}_${g.meshB}`,
      meshA: g.meshA,
      meshB: g.meshB,
      pairs: g.pairs, // [[idxA, idxB, weightA], ...]
      propagateA: g.propagateA || null, // [[vertIdx, [[seamIdx, w], ...]], ...]
      propagateB: g.propagateB || null,
    }));

    // 5. Physics Chains (Pendulums for hair/ties/skirts + Spring2D for soft-tissue bust/cloth bounce!)
    this.physicsChains = (modelJson.physics || []).map((p) =>
      p.type === 'spring2d' ? new Spring2DChain(p) : new PendulumChain(p)
    );

    // 6. Real-Time 3D-to-2D Articulated Arm Chains (fixed 3D bone lengths, axial forearm foreshortening only, rigid 1.0x hands!)
    this._initArm3D(modelJson.arm3d || []);

    // 7. Hybrid 1:1 Drawn Swap-and-Hold Mouth Controller (auto-enabled when model.mouthMode === 'sprite_swap')
    this._explicitMouthSprite = false;
    this._mouthSwapState = modelJson.mouthMode === 'sprite_swap' ? this._newMouthSwapState() : null;

    // Initial evaluation
    this.update(0);
  }

  _newMouthSwapState() {
    return {
      curSprite: 0,
      holdSec: 1.0,
      isPassing: false,
      pendingTarget: null,
      swapEaseSy: 1.0,
      swapEaseSx: 1.0,
      loudSmooth: 0.0,
      jawCur: 0.0,
    };
  }

  _updateMouthSwap(dtSec) {
    const st = this._mouthSwapState;
    if (!st || this._explicitMouthSprite) return;

    const open = clamp(this.getParam('ParamMouthOpenY'), 0, 1.2);
    const form = clamp(this.getParam('ParamMouthForm'), -1, 1);
    const funnel = clamp(this.getParam('ParamMouthFunnel'), 0, 1);
    const tongueOut = clamp(this.getParam('ParamTongueOut'), 0, 1);

    // Canonical 12-sprite layout:
    // 0:closed_neutral 1:closed_frown 2:closed_smile 3:closed_o 4:worried_open 5:relaxed_eh
    // 6:happy_ee 7:oval_oh 8:wide_angry 9:wide_ah 10:joyful_laugh 11:tongue_out
    const SPRITE_H = [11, 16, 24, 50, 48, 40, 82, 108, 140, 104, 100, 56];
    const SPRITE_JAW = [0.0, 0.0, 0.0, 0.04, 0.10, 0.08, 0.16, 0.34, 0.85, 0.40, 0.36, 0.08];

    // Static / instant mode (dtSec <= 0): snap cleanly to exact canonical sprite for QA & sliders
    if (dtSec <= 0) {
      let sp = 0;
      if (tongueOut >= 0.35) sp = 11;
      else if (open < 0.14) {
        if (funnel >= 0.45) sp = 3;
        else if (form >= 0.40) sp = 2;
        else if (form <= -0.45) sp = 1;
        else sp = 0;
      } else if (funnel >= 0.50) {
        sp = open >= 0.40 ? 7 : 3;
      } else if (form <= -0.50) {
        sp = open >= 0.65 ? 8 : 4;
      } else if (form >= 0.55) {
        sp = open >= 0.80 ? 10 : 6;
      } else {
        sp = open >= 0.54 ? 9 : 5;
      }
      // Continuous amplitude scale so Small Talk -> Mid Ah -> Wide Laugh progresses cleanly in static QA & sliders!
      let statSy = 1.0;
      let statSx = 1.0;
      if (sp === 4 || sp === 5 || sp === 6) {
        const tMid = clamp((open - 0.14) / 0.42, 0, 1);
        statSy = clamp(0.70 + tMid * 0.34, 0.68, 1.08);
        statSx = clamp(0.88 + tMid * 0.14, 0.86, 1.04);
      } else if (sp === 9 && open < 0.80) {
        const tWide = clamp((open - 0.54) / 0.26, 0, 1);
        statSy = clamp(0.62 + tWide * 0.38, 0.62, 1.0);
        statSx = clamp(0.76 + tWide * 0.24, 0.76, 1.0);
      }
      st.curSprite = sp;
      st.isPassing = false;
      st.pendingTarget = null;
      st.swapEaseSy = 1.0;
      st.swapEaseSx = 1.0;
      st.loudSmooth = open;
      st.jawCur = SPRITE_JAW[sp];
      this.params.set('ParamMouthSprite', sp);
      this.params.set('ParamMouthSpriteScaleY', statSy);
      this.params.set('ParamMouthSpriteScaleX', statSx);
      const curJ = this.getParam('ParamJawOpen');
      if (SPRITE_JAW[sp] > curJ) this.params.set('ParamJawOpen', SPRITE_JAW[sp]);
      return;
    }

    const dt = Math.min(dtSec, 0.05);
    // Smooth voice-loudness envelope follower (fast 24ms attack, smooth 45ms release)
    const envAlpha = open > st.loudSmooth ? Math.min(1, dt / 0.024) : Math.min(1, dt / 0.045);
    st.loudSmooth += (open - st.loudSmooth) * envAlpha;

    // Restrained, body-proportioned talking selector:
    // Default/calm talking stays simple & dainty (closed <-> relaxed_eh / closed_o / petite happy_ee);
    // large peak mouths (wide_ah / oval_oh / joyful_laugh / wide_angry) trigger ONLY on loud expressive peaks!
    const closedSp = form >= 0.42 ? 2 : (form <= -0.45 ? 1 : 0);
    const isClosedNow = st.curSprite <= 2;
    const openTh = isClosedNow ? 0.18 : 0.11;
    const wideTh = (st.curSprite >= 7 && st.curSprite <= 10) ? 0.66 : 0.78;

    let desired = closedSp;
    if (tongueOut >= 0.35) {
      desired = 11;
    } else if (open < openTh) {
      desired = funnel >= 0.55 ? 3 : closedSp;
    } else if (funnel >= 0.42) {
      // Rounded 'o'/'u': stay petite `closed_o` during normal speech; open to `oval_oh` only on surprised/loud peak!
      desired = (open >= 0.74 && funnel >= 0.68) ? 7 : 3;
    } else if (form <= -0.45) {
      // Worried / grumpy: `worried_open` by default, `wide_angry` only on fierce loud peaks!
      desired = (open >= 0.72 && form <= -0.68) ? 8 : 4;
    } else if (form >= 0.45) {
      // Happy / smug: petite `happy_ee` during conversational speech; `joyful_laugh`/`wide_ah` only on excited peaks!
      if (open >= wideTh) desired = form >= 0.78 ? 10 : 9;
      else desired = 6;
    } else {
      // Default neutral talking: simple dainty `relaxed_eh`, only briefly hitting `wide_ah` on loud exclamation!
      desired = open >= 0.82 ? 9 : 5;
    }

    // Passing intermediate table: NEVER jump 2 aperture tiers (closed <-> wide) in 1 frame!
    const getPassingMid = (a, b) => {
      const closedA = a <= 2, closedB = b <= 2;
      const wideA = a >= 7 && a <= 10, wideB = b >= 7 && b <= 10;
      if (closedA && wideB) return b === 7 ? 3 : (b === 8 ? 4 : (b === 10 ? 6 : 5));
      if (wideA && closedB) return a === 7 ? 3 : (a === 8 ? 4 : (a === 10 ? 6 : 5));
      return null;
    };

    st.holdSec += dt;
    const minHold = st.isPassing ? 0.032 : 0.068;
    const applySwap = (prevSp, nextSp) => {
      const ratio = clamp(SPRITE_H[prevSp] / Math.max(12, SPRITE_H[nextSp]), 0.68, 1.22);
      st.swapEaseSy = 0.52 * ratio + 0.48;
      st.swapEaseSx = 1.0 + (1.0 - st.swapEaseSy) * 0.25;
      st.curSprite = nextSp;
      st.holdSec = 0.0;
    };

    if (st.isPassing && st.pendingTarget !== null && st.holdSec >= minHold) {
      const next = (desired === st.pendingTarget || desired > 2) ? st.pendingTarget : desired;
      st.pendingTarget = null;
      st.isPassing = false;
      applySwap(st.curSprite, next);
    } else if (desired !== st.curSprite && st.holdSec >= minHold) {
      const mid = getPassingMid(st.curSprite, desired);
      if (mid !== null && mid !== st.curSprite) {
        st.pendingTarget = desired;
        st.isPassing = true;
        applySwap(st.curSprite, mid);
      } else {
        st.pendingTarget = null;
        st.isPassing = false;
        applySwap(st.curSprite, desired);
      }
    }

    // Smooth ~48ms spring settle on swap height-matching
    const easeA = Math.min(1, dt / 0.048);
    st.swapEaseSy += (1.0 - st.swapEaseSy) * easeA;
    st.swapEaseSx += (1.0 - st.swapEaseSx) * easeA;

    // Continuous 60 FPS upper-lip-anchored squash & stretch (kept dainty on conversational speech!)
    let baseSy = 1.0, baseSx = 1.0;
    if (st.curSprite <= 2) {
      baseSx = 1.0 + 0.025 * st.loudSmooth;
    } else if (st.curSprite === 3 || st.curSprite === 4 || st.curSprite === 5) {
      const tl = clamp((st.loudSmooth - 0.12) / 0.52, 0, 1);
      baseSy = 0.72 + 0.34 * tl;
      baseSx = 1.02 - 0.06 * tl;
    } else if (st.curSprite === 6) {
      // Keep happy_ee conversational & petite (0.74..0.98)
      const tl = clamp((st.loudSmooth - 0.18) / 0.55, 0, 1);
      baseSy = 0.74 + 0.24 * tl;
      baseSx = 0.96 - 0.04 * tl;
    } else if (st.curSprite === 11) {
      baseSy = 0.96 + 0.08 * st.loudSmooth;
    } else {
      // Peak wide shapes (oval_oh / wide_angry / wide_ah / joyful_laugh) breathe cleanly 0.76..1.04
      const tl = clamp((st.loudSmooth - 0.30) / 0.65, 0, 1);
      baseSy = 0.76 + 0.28 * tl;
      baseSx = 0.98 - 0.05 * tl;
    }

    const syFinal = clamp(baseSy * st.swapEaseSy, 0.55, 1.18);
    const sxFinal = clamp(baseSx * st.swapEaseSx, 0.82, 1.14);

    // Continuous 60 FPS voice-driven jaw drop
    const targetJaw = clamp(st.loudSmooth * (st.curSprite === 8 ? 0.88 : 0.42), 0, 0.90);
    st.jawCur += (targetJaw - st.jawCur) * Math.min(1, dt / 0.042);

    this.params.set('ParamMouthSprite', st.curSprite);
    this.params.set('ParamMouthSpriteScaleY', syFinal);
    this.params.set('ParamMouthSpriteScaleX', sxFinal);
    const curJ = this.getParam('ParamJawOpen');
    this.params.set('ParamJawOpen', Math.max(curJ, st.jawCur));
  }

  _initArm3D(specs) {
    this.arm3dChains = [];
    this.lastArm3DState = {};
    for (const s of specs) {
      const upM = this.meshMap.get(s.upperMesh);
      const faM = this.meshMap.get(s.forearmMesh);
      const elM = s.elbowOuterMesh ? this.meshMap.get(s.elbowOuterMesh) : null;
      const handMs = (s.handMeshes || []).map((id) => this.meshMap.get(id)).filter(Boolean);
      if (!upM || !faM || handMs.length === 0) continue;

      const [sx, sy] = s.shoulder;
      const [ex, ey] = s.elbow;
      const [wx, wy] = s.wrist;
      const sgn = s.sgn ?? (s.side === 'R' ? -1 : 1);

      const u0x = ex - sx, u0y = ey - sy;
      const L_up = Math.max(Math.hypot(u0x, u0y), 1.0);
      const tu0x = u0x / L_up, tu0y = u0y / L_up;
      const nu0x = -tu0y, nu0y = tu0x;

      const f0x = wx - ex, f0y = wy - ey;
      const L_fa = Math.max(Math.hypot(f0x, f0y), 1.0);
      const tf0x = f0x / L_fa, tf0y = f0y / L_fa;
      const nf0x = -tf0y, nf0y = tf0x;

      const restAbductRad = Math.atan2(sgn * u0x, u0y);
      const restUpAng = Math.atan2(tu0y, tu0x);
      const restFaAng = Math.atan2(tf0y, tf0x);
      let dCarry = restFaAng - restUpAng;
      while (dCarry > Math.PI) dCarry -= 2 * Math.PI;
      while (dCarry < -Math.PI) dCarry += 2 * Math.PI;
      // Positive outward carrying angle at rest (~7.6 deg for relax.png)
      const restOutRad = dCarry * (-sgn);

      const bakeSeg = (mesh, ax, ay, tx, ty, nx, ny, L) => {
        const rv = mesh.restVerts;
        const nV = rv.length >> 1;
        const uArr = new Float32Array(nV);
        const vArr = new Float32Array(nV);
        for (let i = 0; i < nV; i++) {
          const rx = rv[i * 2] - ax;
          const ry = rv[i * 2 + 1] - ay;
          uArr[i] = (rx * tx + ry * ty) / L;
          vArr[i] = rx * nx + ry * ny;
        }
        return { mesh, uArr, vArr, nV };
      };
      const bakeLocal = (mesh, px, py) => {
        const rv = mesh.restVerts;
        const nV = rv.length >> 1;
        const lx = new Float32Array(nV);
        const ly = new Float32Array(nV);
        for (let i = 0; i < nV; i++) {
          lx[i] = rv[i * 2] - px;
          ly[i] = rv[i * 2 + 1] - py;
        }
        return { mesh, lx, ly, nV };
      };

      this.arm3dChains.push({
        side: s.side,
        sgn,
        sx, sy, ex, ey, wx, wy,
        L_up, L_fa,
        restAbductRad,
        restFaAng,
        restOutRad,
        params: s.params || {},
        upper: bakeSeg(upM, sx, sy, tu0x, tu0y, nu0x, nu0y, L_up),
        forearm: bakeSeg(faM, ex, ey, tf0x, tf0y, nf0x, nf0y, L_fa),
        elbowOuter: elM ? bakeLocal(elM, ex, ey) : null,
        hands: handMs.map((hm) => bakeLocal(hm, wx, wy)),
      });
    }
  }

  _evalArm3D() {
    if (!this.arm3dChains || this.arm3dChains.length === 0) return;
    const D2R = Math.PI / 180;
    const R2D = 180 / Math.PI;
    for (const c of this.arm3dChains) {
      const P = c.params;
      const pAbd = this.params.get(P.abduct) ?? 0;
      const pFwd = this.params.get(P.forward) ?? 0;
      const pFlex = this.params.get(P.flex) ?? 0;
      const pRoll = this.params.get(P.roll) ?? 0;
      const pWrist = this.params.get(P.wrist) ?? 0;
      const pSwing = this.params.get(P.swing) ?? 0;
      const pBounce = this.params.get(P.bounce) ?? 0;
      const pShLift = this.params.get(P.shoulderLift) ?? 0;
      const handIdx = clamp(Math.round(this.params.get(P.handPose) ?? 0), 0, c.hands.length - 1);

      // 1. Shoulder pivot (1:1 vertical sync with BlazerBody ParamShoulderLift -> ZERO off-center drift!)
      const shX = c.sx;
      const shY = c.sy + pShLift * -24.0;

      // 2. Upper arm 3D unit vector (EXACT unit length = 1.000, ZERO gimbal lock!)
      const swingFade = clamp(1.0 - Math.abs(pFlex) * 1.4, 0.25, 1.0);
      const abdDeg = (pAbd >= 0 ? pAbd * 155.0 : pAbd * 38.0) + pSwing * 6.5 * swingFade + Math.max(0, pBounce) * 7.5 * swingFade;
      const abductRad = c.restAbductRad + abdDeg * D2R;
      const fwdRad = (pFwd >= 0 ? pFwd * 80.0 : pFwd * 35.0) * D2R;

      const sinA = Math.sin(abductRad), cosA = Math.cos(abductRad);
      const sinF = Math.sin(fwdRad), cosF = Math.cos(fwdRad);
      // Body-plane unit vector dp & perpendicular in-plane outward normal ep
      const dpX = c.sgn * sinA, dpY = cosA;
      const epX = c.sgn * cosA, epY = -sinA;
      // Upper arm 3D unit vector u3
      const u3x = dpX * cosF;
      const u3y = dpY * cosF;
      const u3z = sinF;
      // Orthonormal frame perpendicular to u3: e_out (in XY plane) and e_fwd (points +Z when fwd=0)
      const eoX = epX, eoY = epY, eoZ = 0.0;
      const efX = -dpX * sinF, efY = -dpY * sinF, efZ = cosF;

      const e3x = shX + c.L_up * u3x;
      const e3y = shY + c.L_up * u3y;
      const e3z = c.L_up * u3z;

      // 3. Forearm 3D unit vector (EXACT unit length = 1.000, fixed 3D bone length L_fa!)
      // NOTE: Do NOT add idle pSwing into flexDeg at rest (caused subtle elbow shift while standing still!)
      const flexDeg = (pFlex >= 0 ? pFlex * 158.0 : pFlex * 24.0);
      const flexRad = flexDeg * D2R;
      const rollRad = pRoll * 95.0 * D2R;
      const cosR = Math.cos(rollRad), sinR = Math.sin(rollRad);
      // Bend direction in normal plane (0° = pure +Z forward toward camera, +90° = outward, -90° = inward!)
      const bx = efX * cosR + eoX * sinR;
      const by = efY * cosR + eoY * sinR;
      const bz = efZ * cosR + eoZ * sinR;

      const cosFl = Math.cos(flexRad), sinFl = Math.sin(flexRad);
      let f3x = u3x * cosFl + bx * sinFl;
      let f3y = u3y * cosFl + by * sinFl;
      let f3z = u3z * cosFl + bz * sinFl;

      // Keep rest forearm collinear with upper arm (0.0° rest kink -> eliminates the 7.9° outward elbow
      // shift/dogleg while standing still AND eliminates carrying-angle unwinding during motion startups!)

      const w3x = e3x + c.L_fa * f3x;
      const w3y = e3y + c.L_fa * f3y;
      const w3z = e3z + c.L_fa * f3z;

      // 4. Project to 2D screen space (with pure axial foreshortening on shafts ONLY!)
      const u2x = e3x - shX, u2y = e3y - shY;
      const L_up_2d_raw = Math.hypot(u2x, u2y);
      const L_up_2d = Math.max(L_up_2d_raw, c.L_up * 0.30);
      const tupX = L_up_2d_raw > 1e-3 ? u2x / L_up_2d_raw : dpX;
      const tupY = L_up_2d_raw > 1e-3 ? u2y / L_up_2d_raw : dpY;
      const nupX = -tupY, nupY = tupX;
      const e2x = shX + L_up_2d * tupX;
      const e2y = shY + L_up_2d * tupY;

      const f2x = w3x - e3x, f2y = w3y - e3y;
      const L_fa_2d_raw = Math.hypot(f2x, f2y);
      const L_fa_2d = Math.max(L_fa_2d_raw, c.L_fa * 0.28);
      let tfaX, tfaY;
      if (L_fa_2d_raw > 10.0) {
        tfaX = f2x / L_fa_2d_raw;
        tfaY = f2y / L_fa_2d_raw;
      } else {
        // Smooth fallback if pointing straight into camera (+Z)
        const b2l = Math.hypot(bx, by) || 1.0;
        tfaX = bx / b2l; tfaY = by / b2l;
      }
      const nfaX = -tfaY, nfaY = tfaX;
      const w2x = e2x + L_fa_2d * tfaX;
      const w2y = e2y + L_fa_2d * tfaY;

      // 5. Deform Upper Arm (rigid shoulder & elbow caps, axial foreshortening on shaft only!)
      {
        const { mesh, uArr, vArr, nV } = c.upper;
        const cur = mesh.curVerts;
        for (let i = 0; i < nV; i++) {
          const u = uArr[i], v = vArr[i];
          const sAlong = u < 0.0 ? u * c.L_up : (u <= 1.0 ? u * L_up_2d : L_up_2d + (u - 1.0) * c.L_up);
          cur[i * 2] = shX + sAlong * tupX + v * nupX;
          cur[i * 2 + 1] = shY + sAlong * tupY + v * nupY;
        }
      }

      // 6. Deform Permanent Forearm (rigid round elbow dome & wrist ball, axial foreshortening on shaft ONLY!)
      {
        const { mesh, uArr, vArr, nV } = c.forearm;
        const cur = mesh.curVerts;
        for (let i = 0; i < nV; i++) {
          const u = uArr[i], v = vArr[i];
          const sAlong = u < 0.0 ? u * c.L_fa : (u <= 1.0 ? u * L_fa_2d : L_fa_2d + (u - 1.0) * c.L_fa);
          cur[i * 2] = e2x + sAlong * tfaX + v * nfaX;
          cur[i * 2 + 1] = e2y + sAlong * tfaY + v * nfaY;
        }
      }

      // 7. Bisector-Tracked Outer Elbow Dome (rigid 1.0x at E2, strictly OFF below bend2dDeg=48° so rest/idle has ZERO bump!)
      const cosSep = clamp((-tupX) * tfaX + (-tupY) * tfaY, -1.0, 1.0);
      const bend2dDeg = 180.0 - Math.acos(cosSep) * R2D;
      if (c.elbowOuter) {
        const { mesh, lx, ly, nV } = c.elbowOuter;
        let obx = tupX - tfaX, oby = tupY - tfaY;
        const obl = Math.hypot(obx, oby);
        if (obl > 1e-3) { obx /= obl; oby /= obl; } else { obx = 0.0; oby = 1.0; }
        const rot = Math.atan2(oby, obx) - Math.PI * 0.5;
        const cr = Math.cos(rot), sr = Math.sin(rot);
        const cur = mesh.curVerts;
        for (let i = 0; i < nV; i++) {
          cur[i * 2] = e2x + lx[i] * cr - ly[i] * sr;
          cur[i * 2 + 1] = e2y + lx[i] * sr + ly[i] * cr;
        }
        const opT = clamp((bend2dDeg - 48.0) / 42.0, 0.0, 1.0);
        mesh.curOpacity = opT * opT * (3.0 - 2.0 * opT);
      }

      // 8. Hands (RIGID 1.0x scale ALWAYS — NEVER squashed! Only active handPose is visible!)
      const faAng = Math.atan2(tfaY, tfaX);
      const handRot = (faAng - c.restFaAng) + (pWrist * 32.0 + pSwing * 3.0 * swingFade) * D2R * (-c.sgn);
      const ch = Math.cos(handRot), shR = Math.sin(handRot);
      for (let hi = 0; hi < c.hands.length; hi++) {
        const h = c.hands[hi];
        h.mesh.curOpacity = (hi === handIdx) ? 1.0 : 0.0;
        if (hi === handIdx) {
          const cur = h.mesh.curVerts;
          for (let i = 0; i < h.nV; i++) {
            cur[i * 2] = w2x + h.lx[i] * ch - h.ly[i] * shR;
            cur[i * 2 + 1] = w2y + h.lx[i] * shR + h.ly[i] * ch;
          }
        }
      }

      // Expose exact 3D & 2D kinematic telemetry for 60 FPS QA auditing!
      this.lastArm3DState[c.side] = {
        shoulder: [shX, shY],
        elbow3d: [e3x, e3y, e3z],
        wrist3d: [w3x, w3y, w3z],
        elbow2d: [e2x, e2y],
        wrist2d: [w2x, w2y],
        L_up_3d: Math.hypot(e3x - shX, e3y - shY, e3z),
        L_fa_3d: Math.hypot(w3x - e3x, w3y - e3y, w3z - e3z),
        L_up_2d: L_up_2d,
        L_fa_2d: L_fa_2d,
        fa_foreshorten: L_fa_2d / c.L_fa,
        bend2dDeg,
        handIdx,
        forearmDrawOrder: c.forearm.mesh.curDrawOrder,
      };
    }
  }

  _autoComputeRibbonWeights(restVerts, bones) {
    // Project each vertex onto the bone polyline and compute smooth 2-bone blend weights
    const nV = restVerts.length >> 1;
    const nB = bones.length;
    const weights = new Array(nV);

    // Build segment cumulative lengths
    const bonePts = bones.map((b) => [b.restX, b.restY]);
    // Add tip point from last bone
    const last = bones[nB - 1];
    const tipX = last.restX + Math.cos(last.restAngleRad) * (last.length || 60);
    const tipY = last.restY + Math.sin(last.restAngleRad) * (last.length || 60);
    bonePts.push([tipX, tipY]);

    for (let v = 0; v < nV; v++) {
      const vx = restVerts[v * 2];
      const vy = restVerts[v * 2 + 1];
      let bestSeg = 0;
      let bestT = 0;
      let bestD2 = Infinity;
      for (let i = 0; i < nB; i++) {
        const ax = bonePts[i][0], ay = bonePts[i][1];
        const bx = bonePts[i + 1][0], by = bonePts[i + 1][1];
        const abx = bx - ax, aby = by - ay;
        const ab2 = abx * abx + aby * aby || 1e-6;
        const t = clamp(((vx - ax) * abx + (vy - ay) * aby) / ab2, 0, 1);
        const px = ax + abx * t;
        const py = ay + aby * t;
        const d2 = (vx - px) * (vx - px) + (vy - py) * (vy - py);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestSeg = i;
          bestT = t;
        }
      }
      // Smooth cross-fade across joint boundaries
      const s = bestSeg + bestT; // in [0, nB]
      const wList = [];
      let sum = 0;
      for (let i = 0; i < nB; i++) {
        // Center of influence of bone i is at s = i + 0.5
        const d = Math.abs(s - (i + 0.5));
        const w = Math.max(0, 1.0 - d / 1.15);
        if (w > 1e-4) {
          wList.push([i, w]);
          sum += w;
        }
      }
      if (sum <= 1e-6) {
        wList.push([bestSeg, 1.0]);
        sum = 1.0;
      }
      for (const item of wList) item[1] /= sum;
      weights[v] = wList;
    }
    return weights;
  }

  setParam(id, value) {
    if (id === 'ParamMouthSprite') {
      this._explicitMouthSprite = true;
    } else if (id === 'ParamMouthOpenY' || id === 'ParamMouthForm' || id === 'ParamMouthFunnel' || id === 'ParamTongueOut') {
      this._explicitMouthSprite = false;
    }
    const def = this.paramDefs.get(id);
    if (def) {
      this.params.set(id, clamp(value, def.min, def.max));
    } else {
      this.params.set(id, value);
    }
  }

  getParam(id) {
    return this.params.get(id) ?? 0;
  }

  setParams(obj) {
    const hasExplicitSprite = Object.prototype.hasOwnProperty.call(obj, 'ParamMouthSprite');
    for (const [k, v] of Object.entries(obj)) {
      this.setParam(k, v);
    }
    if (hasExplicitSprite) this._explicitMouthSprite = true;
  }

  resetParams() {
    for (const [id, def] of this.paramDefs.entries()) {
      this.params.set(id, def.default);
    }
    for (const c of this.physicsChains) c.reset();
    this._explicitMouthSprite = false;
    if (this._mouthSwapState) this._mouthSwapState = this._newMouthSwapState();
  }

  setCamera(x, y, zoom) {
    this.camera.x = x;
    this.camera.y = y;
    this.camera.zoom = zoom;
  }

  _evalDeformers() {
    for (const d of this.deformerOrder) {
      if (d.type === 'rotation') {
        const buf = d._rotBuf;
        buf.fill(0);
        for (const b of d.bindings) {
          accumulateBindingFloatArray(b, this.params, buf);
        }
        d.curTx = buf[0];
        d.curTy = buf[1];
        d.curAngleDeg = d.restAngle + buf[2];
        d.curScaleX = d.restScale[0] + buf[3];
        d.curScaleY = d.restScale[1] + buf[4];
      } else if (d.type === 'warp') {
        const count = (d.cols + 1) * (d.rows + 1);
        const db = d._deltaBuf;
        db.fill(0);
        for (const b of d.bindings) {
          accumulateBindingFloatArray(b, this.params, db);
        }
        for (let i = 0; i < count; i++) {
          d.curGridX[i] = d.restGridX[i] + db[i * 2];
          d.curGridY[i] = d.restGridY[i] + db[i * 2 + 1];
        }
      }
    }
  }

  _applyDeformerToPoint(d, x, y, out) {
    if (d.type === 'rotation') {
      const px = d.pivot[0];
      const py = d.pivot[1];
      const lx = (x - px) * d.curScaleX;
      const ly = (y - py) * d.curScaleY;
      const rad = (d.curAngleDeg * Math.PI) / 180;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      out[0] = px + lx * c - ly * s + d.curTx;
      out[1] = py + lx * s + ly * c + d.curTy;
    } else if (d.type === 'warp') {
      const [x0, y0, x1, y1] = d.bounds;
      const u = ((x - x0) / (x1 - x0 || 1e-6)) * d.cols;
      const v = ((y - y0) / (y1 - y0 || 1e-6)) * d.rows;
      if (d.interp === 'bilinear') {
        evalBilinearGrid(d.curGridX, d.curGridY, d.cols, d.rows, u, v, out);
      } else {
        evalBicubicGrid(d.curGridX, d.curGridY, d.cols, d.rows, u, v, out);
      }
    } else {
      out[0] = x;
      out[1] = y;
    }
  }

  /** Transform any point through a deformer and all its ancestors (useful for debug inspector too). */
  transformPointByDeformerChain(deformerId, x, y, out) {
    let curX = x;
    let curY = y;
    let curId = deformerId;
    while (curId) {
      const d = this.deformers.get(curId);
      if (!d) break;
      this._applyDeformerToPoint(d, curX, curY, this._tmpPt);
      curX = this._tmpPt[0];
      curY = this._tmpPt[1];
      curId = d.parent;
    }
    out[0] = curX;
    out[1] = curY;
  }

  _evalMeshLocal(mesh) {
    const rest = mesh.restVerts;
    const cur = mesh.curVerts;
    cur.set(rest);

    // 1. Direct vertex keyform bindings (local sculpt deltas)
    for (const b of mesh.vertexBindings) {
      accumulateBindingFloatArray(b, this.params, cur);
    }

    // 2. PathDeformer (cubic spline bending)
    if (mesh.pathDeformer) {
      const pd = mesh.pathDeformer;
      pd.deltaBuf.fill(0);
      for (const b of pd.bindings) {
        accumulateBindingFloatArray(b, this.params, pd.deltaBuf);
      }
      for (let i = 0; i < pd.restPoints.length; i++) {
        pd.curPoints[i] = pd.restPoints[i] + pd.deltaBuf[i];
      }
      const nV = cur.length >> 1;
      for (let v = 0; v < nV; v++) {
        const w = pd.wArr[v];
        if (w <= 0) continue;
        // Preserve any vertexBindings delta on top of spline frame
        const dxBind = cur[v * 2] - rest[v * 2];
        const dyBind = cur[v * 2 + 1] - rest[v * 2 + 1];
        const sp = evalSpline2D(pd.curPoints, pd.sArr[v]);
        const d = pd.dArr[v] * pd.thicknessScale;
        const tOff = pd.tOffArr[v];
        const px = sp.x + sp.nx * d + sp.tx * tOff + dxBind;
        const py = sp.y + sp.ny * d + sp.ty * tOff + dyBind;
        cur[v * 2] = lerp(cur[v * 2], px, w);
        cur[v * 2 + 1] = lerp(cur[v * 2 + 1], py, w);
      }
    }

    // 3. RibbonSkinning (multi-bone FK chain for silky hair / tie)
    if (mesh.ribbonSkin) {
      const rs = mesh.ribbonSkin;
      const bones = rs.bones;
      // Forward kinematics down bone chain
      let accumAngle = 0;
      for (let i = 0; i < bones.length; i++) {
        const b = bones[i];
        let deltaDeg = 0;
        if (b.angleParam) {
          deltaDeg += (this.params.get(b.angleParam) ?? 0) * (b.angleScale ?? 15.0);
        }
        if (b.bindings) {
          for (const bind of b.bindings) {
            deltaDeg += accumulateBindingScalar(bind, this.params);
          }
        }
        const deltaRad = (deltaDeg * Math.PI) / 180;
        accumAngle += deltaRad;
        if (i === 0) {
          b.curX = b.restX;
          b.curY = b.restY;
        } else {
          const prev = bones[i - 1];
          const prevRestDx = b.restX - prev.restX;
          const prevRestDy = b.restY - prev.restY;
          const prevRot = prev.curRotRad;
          const c = Math.cos(prevRot);
          const s = Math.sin(prevRot);
          b.curX = prev.curX + prevRestDx * c - prevRestDy * s;
          b.curY = prev.curY + prevRestDx * s + prevRestDy * c;
        }
        b.curRotRad = accumAngle;
        b.cosR = Math.cos(accumAngle);
        b.sinR = Math.sin(accumAngle);
      }

      const nV = cur.length >> 1;
      for (let v = 0; v < nV; v++) {
        const vx = cur[v * 2];
        const vy = cur[v * 2 + 1];
        const wList = rs.weights[v];
        let ox = 0;
        let oy = 0;
        for (let k = 0; k < wList.length; k++) {
          const b = bones[wList[k][0]];
          const w = wList[k][1];
          const lx = vx - b.restX;
          const ly = vy - b.restY;
          const tx = b.curX + lx * b.cosR - ly * b.sinR;
          const ty = b.curY + lx * b.sinR + ly * b.cosR;
          ox += tx * w;
          oy += ty * w;
        }
        cur[v * 2] = ox;
        cur[v * 2 + 1] = oy;
      }
    }

    // 4. Opacity & DrawOrder bindings
    let op = mesh.opacity;
    for (const b of mesh.opacityBindings) {
      op += accumulateBindingScalar(b, this.params);
    }
    mesh.curOpacity = clamp(op, 0, 1);

    let dOrder = mesh.drawOrder;
    for (const b of mesh.drawOrderBindings) {
      dOrder += accumulateBindingScalar(b, this.params);
    }
    mesh.curDrawOrder = dOrder;
  }

  _evalGlues() {
    let maxGap = 0;
    for (const g of this.glues) {
      const mA = this.meshMap.get(g.meshA);
      const mB = this.meshMap.get(g.meshB);
      if (!mA || !mB) continue;
      const vA = mA.curVerts;
      const vB = mB.curVerts;
      const nPairs = g.pairs.length;

      // Record per-seam displacements for optional smooth propagation into surrounding skin
      const dAx = g.propagateA ? new Float32Array(nPairs) : null;
      const dAy = g.propagateA ? new Float32Array(nPairs) : null;
      const dBx = g.propagateB ? new Float32Array(nPairs) : null;
      const dBy = g.propagateB ? new Float32Array(nPairs) : null;

      for (let i = 0; i < nPairs; i++) {
        const [idxA, idxB, wA = 0.5] = g.pairs[i];
        const ax = vA[idxA * 2];
        const ay = vA[idxA * 2 + 1];
        const bx = vB[idxB * 2];
        const by = vB[idxB * 2 + 1];
        const wx = ax * wA + bx * (1 - wA);
        const wy = ay * wA + by * (1 - wA);
        if (dAx) {
          dAx[i] = wx - ax;
          dAy[i] = wy - ay;
        }
        if (dBx) {
          dBx[i] = wx - bx;
          dBy[i] = wy - by;
        }
        vA[idxA * 2] = wx;
        vA[idxA * 2 + 1] = wy;
        vB[idxB * 2] = wx;
        vB[idxB * 2 + 1] = wy;
        const postGap = Math.hypot(vA[idxA * 2] - vB[idxB * 2], vA[idxA * 2 + 1] - vB[idxB * 2 + 1]);
        if (postGap > maxGap) maxGap = postGap;
      }

      // Smooth harmonic falloff into interior skin vertices (elastic skin stretch!)
      if (g.propagateA) {
        for (const [vIdx, influences] of g.propagateA) {
          let sx = 0, sy = 0;
          for (const [seamI, w] of influences) {
            sx += dAx[seamI] * w;
            sy += dAy[seamI] * w;
          }
          vA[vIdx * 2] += sx;
          vA[vIdx * 2 + 1] += sy;
        }
      }
      if (g.propagateB) {
        for (const [vIdx, influences] of g.propagateB) {
          let sx = 0, sy = 0;
          for (const [seamI, w] of influences) {
            sx += dBx[seamI] * w;
            sy += dBy[seamI] * w;
          }
          vB[vIdx * 2] += sx;
          vB[vIdx * 2 + 1] += sy;
        }
      }
    }
    this.lastGlueMaxGapPx = maxGap;
  }

  /** Step physics (fixed 60Hz substeps) and evaluate entire deformer/mesh/glue graph. */
  update(dtSec = 0) {
    if (!this.model) return;

    if (this.physicsEnabled && dtSec > 0 && this.physicsChains.length > 0) {
      const clampedDt = Math.min(dtSec, 0.1);
      this.physicsAccum += clampedDt;
      const fixedStep = 1 / 60;
      while (this.physicsAccum >= fixedStep - 1e-6) {
        for (const chain of this.physicsChains) {
          if (chain instanceof Spring2DChain) {
            const mult = chain.group === 'breast' ? this.breastBounceScale : 1.0;
            chain.step(fixedStep, this.params, this.paramDefs, mult);
          } else {
            chain.step(fixedStep, this.params, this.paramDefs);
          }
        }
        this.physicsAccum -= fixedStep;
      }
    }

    // 0. Hybrid 1:1 Drawn Swap-and-Hold Mouth Controller (only active on sprite_swap models!)
    this._updateMouthSwap(dtSec);

    // 1. Evaluate all deformers
    this._evalDeformers();

    // 2. Evaluate each mesh locally
    for (const mesh of this.meshes) {
      this._evalMeshLocal(mesh);
    }

    // 2b. Solve real-time 3D-to-2D articulated arms in BodyXY-local space (before parent deformers!)
    this._evalArm3D();

    // 2c. Transform every mesh through its ancestor deformer chain (BodyXY -> BodyZ -> BodyBounce)
    for (const mesh of this.meshes) {
      if (mesh.parentDeformer) {
        const cur = mesh.curVerts;
        const nV = cur.length >> 1;
        for (let v = 0; v < nV; v++) {
          this.transformPointByDeformerChain(mesh.parentDeformer, cur[v * 2], cur[v * 2 + 1], this._tmpPt);
          cur[v * 2] = this._tmpPt[0];
          cur[v * 2 + 1] = this._tmpPt[1];
        }
      }
    }

    // 3. Apply post-deform VertexGlue welds + elastic skin propagation
    this._evalGlues();

    // 4. Upload deformed vertex buffers to GPU (skip hidden non-mask layers)
    const gl = this.gl;
    for (const mesh of this.meshes) {
      if (!mesh.maskOnly && mesh.curOpacity <= 0.001) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, mesh.posBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, mesh.curVerts);
    }
  }

  _setBlendMode(mode) {
    const gl = this.gl;
    if (mode === 'multiply') {
      gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    } else if (mode === 'add') {
      gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    } else if (mode === 'screen') {
      gl.blendFuncSeparate(gl.ONE_MINUS_DST_COLOR, gl.ONE, gl.ZERO, gl.ONE);
    } else {
      // Premultiplied normal blend
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
  }

  _evalMultiViewBlend(mv) {
    return evalMultiViewBlendParams(mv, this.params);
  }

  _bindMultiViewAttrs(mv, b) {
    const gl = this.gl;
    gl.bindVertexArray(mv.vao);
    const idxs = [b.i0, b.i1, b.i2, b.i3];
    for (let k = 0; k < 4; k++) {
      gl.bindBuffer(gl.ARRAY_BUFFER, mv.uvBufs[idxs[k]]);
      gl.vertexAttribPointer(1 + k, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0 + k);
      gl.bindTexture(gl.TEXTURE_2D, mv.textures[idxs[k]]);
    }
  }

  _renderMaskFBO(clipIds) {
    const gl = this.gl;
    this._ensureMaskFBO(this.canvas.width, this.canvas.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.maskFBO);
    gl.viewport(0, 0, this.maskW, this.maskH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    // Union of mask alphas
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    for (const id of clipIds) {
      const m = this.meshMap.get(id);
      if (!m || m.curOpacity <= 0.001) continue;
      if (m.multiView) {
        const mv = m.multiView;
        const b = this._evalMultiViewBlend(mv);
        gl.useProgram(this.mvMaskProgram);
        gl.uniform2f(this.mvMaskLocs.canvasSize, this.canvasWidth, this.canvasHeight);
        gl.uniform3f(this.mvMaskLocs.camera, this.camera.x, this.camera.y, this.camera.zoom);
        gl.uniform1i(this.mvMaskLocs.tex0, 0);
        gl.uniform1i(this.mvMaskLocs.tex1, 1);
        gl.uniform1i(this.mvMaskLocs.tex2, 2);
        gl.uniform1i(this.mvMaskLocs.tex3, 3);
        gl.uniform4f(this.mvMaskLocs.weights, b.w0, b.w1, b.w2, b.w3);
        gl.uniform1f(this.mvMaskLocs.opacity, m.curOpacity);
        this._bindMultiViewAttrs(mv, b);
        gl.drawElements(gl.TRIANGLES, m.indices.length, m.indexType, 0);
      } else {
        gl.useProgram(this.maskProgram);
        gl.uniform2f(this.maskLocs.canvasSize, this.canvasWidth, this.canvasHeight);
        gl.uniform3f(this.maskLocs.camera, this.camera.x, this.camera.y, this.camera.zoom);
        gl.uniform1i(this.maskLocs.tex, 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, m.texture);
        gl.uniform1f(this.maskLocs.opacity, m.curOpacity);
        gl.bindVertexArray(m.vao);
        gl.drawElements(gl.TRIANGLES, m.indices.length, m.indexType, 0);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  render() {
    if (!this.model) return;
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.clearColor(this.bgColor[0], this.bgColor[1], this.bgColor[2], this.bgColor[3]);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);

    // Stable sort by curDrawOrder using a reused array to avoid per-frame GC churn
    if (!this._sortEntries || this._sortEntries.length !== this.meshes.length) {
      this._sortEntries = this.meshes.map((m, idx) => ({ m, idx }));
    }
    const sorted = this._sortEntries;
    sorted.sort((a, b) => a.m.curDrawOrder - b.m.curDrawOrder || a.idx - b.idx);

    let activeMaskKey = null;

    for (const { m } of sorted) {
      if (m.maskOnly || m.curOpacity <= 0.001) continue;

      const hasMask = m.clipIds && m.clipIds.length > 0;
      if (hasMask) {
        const key = m.clipIds.join('|');
        if (key !== activeMaskKey) {
          this._renderMaskFBO(m.clipIds);
          activeMaskKey = key;
          gl.viewport(0, 0, w, h);
        }
      }

      if (m.multiView) {
        const mv = m.multiView;
        const b = this._evalMultiViewBlend(mv);
        gl.useProgram(this.mvProgram);
        gl.uniform2f(this.mvLocs.canvasSize, this.canvasWidth, this.canvasHeight);
        gl.uniform3f(this.mvLocs.camera, this.camera.x, this.camera.y, this.camera.zoom);
        gl.uniform2f(this.mvLocs.viewport, w, h);
        gl.uniform1f(this.mvLocs.opacity, m.curOpacity);
        gl.uniform4f(this.mvLocs.colorTint, m.colorTint[0], m.colorTint[1], m.colorTint[2], m.colorTint[3]);
        gl.uniform1i(this.mvLocs.useMask, hasMask ? 1 : 0);
        gl.uniform1i(this.mvLocs.invertMask, m.clipInvert ? 1 : 0);
        gl.uniform4f(this.mvLocs.weights, b.w0, b.w1, b.w2, b.w3);
        gl.uniform1i(this.mvLocs.tex0, 0);
        gl.uniform1i(this.mvLocs.tex1, 1);
        gl.uniform1i(this.mvLocs.tex2, 2);
        gl.uniform1i(this.mvLocs.tex3, 3);
        this._bindMultiViewAttrs(mv, b);
        if (hasMask) {
          gl.activeTexture(gl.TEXTURE4);
          gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
          gl.uniform1i(this.mvLocs.maskTex, 4);
        }
        this._setBlendMode(m.blendMode);
        gl.drawElements(gl.TRIANGLES, m.indices.length, m.indexType, 0);
      } else {
        gl.useProgram(this.program);
        gl.uniform2f(this.uLocs.canvasSize, this.canvasWidth, this.canvasHeight);
        gl.uniform3f(this.uLocs.camera, this.camera.x, this.camera.y, this.camera.zoom);
        gl.uniform2f(this.uLocs.viewport, w, h);
        gl.uniform1f(this.uLocs.opacity, m.curOpacity);
        gl.uniform4f(this.uLocs.colorTint, m.colorTint[0], m.colorTint[1], m.colorTint[2], m.colorTint[3]);
        gl.uniform1i(this.uLocs.useMask, hasMask ? 1 : 0);
        gl.uniform1i(this.uLocs.invertMask, m.clipInvert ? 1 : 0);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, m.texture);
        gl.uniform1i(this.uLocs.tex, 0);

        if (hasMask) {
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
          gl.uniform1i(this.uLocs.maskTex, 1);
        }

        this._setBlendMode(m.blendMode);
        gl.bindVertexArray(m.vao);
        gl.drawElements(gl.TRIANGLES, m.indices.length, m.indexType, 0);
      }
    }

    gl.bindVertexArray(null);
  }
}
