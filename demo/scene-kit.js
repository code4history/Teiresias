// Copied from the Daedalus demo (demo/scene-kit.js); keep the two copies identical.
/**
 * Scene parts shared by the overlay demos: crop frame, GCPs, piecewise-affine
 * distortion, coastline stroking.
 *
 * This module is standalone. It imports neither the fitting code nor any projection
 * library: the caller passes any `([lon, lat]) -> [x, y]` projection function and any
 * `frame -> affine` truth. Coordinate spaces:
 * - world: the target CRS of panel ① (whatever the projection returns)
 * - pixel: panel ② image pixels, y down (world-file convention)
 * - screen: canvas CSS pixels; a `view` maps world or pixel points to screen
 *
 * An affine is `[a, b, c, d, e, f]`: x' = a·x + b·y + c, y' = d·x + e·y + f.
 */

// ---------------------------------------------------------------------------
// affine
// ---------------------------------------------------------------------------

export function applyAffine(m, [x, y]) {
  return [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]];
}

export function composeAffine(outer, inner) {
  // result applies `inner` first, then `outer`
  return [
    outer[0] * inner[0] + outer[1] * inner[3],
    outer[0] * inner[1] + outer[1] * inner[4],
    outer[0] * inner[2] + outer[1] * inner[5] + outer[2],
    outer[3] * inner[0] + outer[4] * inner[3],
    outer[3] * inner[1] + outer[4] * inner[4],
    outer[3] * inner[2] + outer[4] * inner[5] + outer[5],
  ];
}

export function invertAffine(m) {
  const det = m[0] * m[4] - m[1] * m[3];
  if (!Number.isFinite(det) || det === 0) return null;
  const inv = 1 / det;
  return [
    m[4] * inv,
    -m[1] * inv,
    (m[1] * m[5] - m[4] * m[2]) * inv,
    -m[3] * inv,
    m[0] * inv,
    (m[3] * m[2] - m[0] * m[5]) * inv,
  ];
}

/** World-file 6 values of an affine (pixel y down → world). */
export function affineToWorldFile(m) {
  return {
    xScale: m[0],
    xSkew: m[1],
    xOrigin: m[2],
    ySkew: m[3],
    yScale: m[4],
    yOrigin: m[5],
  };
}

export function worldFileToAffine(wf) {
  return [wf.xScale, wf.xSkew, wf.xOrigin, wf.ySkew, wf.yScale, wf.yOrigin];
}

/**
 * Converts a world file between the y-down and y-up pixel conventions.
 * With v_up = −v_down: xSkew and yScale change sign, the rest stay.
 */
export function worldFileFlipY(wf) {
  return { ...wf, xSkew: -wf.xSkew, yScale: -wf.yScale };
}

// ---------------------------------------------------------------------------
// crop frame
// ---------------------------------------------------------------------------

/**
 * A crop frame in world units: center, size, rotation and horizontal shear.
 * `rotation` tilts the frame's up direction from world +y. `shear` shifts x with y
 * (positive: the bottom of the crop slides toward +x). Both in radians.
 */
export function defaultFrame(center, width, height, rotation = 0, shear = 0) {
  return { cx: center[0], cy: center[1], width, height, rotation, shear };
}

/** World → frame-local matrix columns: local (x right, y down) → world. */
function frameBasis(frame) {
  const cos = Math.cos(frame.rotation);
  const sin = Math.sin(frame.rotation);
  const t = Math.tan(frame.shear);
  // G = R(rotation) · [[1, t], [0, -1]]
  return [cos, cos * t + sin, sin, sin * t - cos];
}

function basisApply(G, [lx, ly]) {
  return [G[0] * lx + G[1] * ly, G[2] * lx + G[3] * ly];
}

function basisInvert(G, [wx, wy]) {
  const det = G[0] * G[3] - G[1] * G[2];
  if (!Number.isFinite(det) || det === 0) return null;
  const inv = 1 / det;
  return [(G[3] * wx - G[1] * wy) * inv, (G[0] * wy - G[2] * wx) * inv];
}

/** Pixel (y down) → world affine of the crop frame over a `pixelSize` image. */
export function frameToAffine(frame, pixelSize) {
  const sx = frame.width / pixelSize.width;
  const sy = frame.height / pixelSize.height;
  const G = frameBasis(frame);
  // world = center + G · diag(sx, sy) · (u - W/2, v - H/2)
  const m = [G[0] * sx, G[1] * sy, 0, G[2] * sx, G[3] * sy, 0];
  m[2] = frame.cx - (m[0] * (pixelSize.width / 2) + m[1] * (pixelSize.height / 2));
  m[5] = frame.cy - (m[3] * (pixelSize.width / 2) + m[4] * (pixelSize.height / 2));
  return m;
}

/** The four crop corners in world space, image order tl, tr, br, bl. */
export function frameCorners(frame) {
  const G = frameBasis(frame);
  const hw = frame.width / 2;
  const hh = frame.height / 2;
  return [
    basisApply(G, [-hw, -hh]),
    basisApply(G, [hw, -hh]),
    basisApply(G, [hw, hh]),
    basisApply(G, [-hw, hh]),
  ].map((point) => [point[0] + frame.cx, point[1] + frame.cy]);
}

/** Handle points in world space. `offset` pushes the rotate handle above the top edge. */
export function frameHandles(frame, offset) {
  const corners = frameCorners(frame);
  const G = frameBasis(frame);
  const lift = offset ?? frame.height * 0.12;
  const rotate = basisApply(G, [0, -frame.height / 2 - lift]);
  return {
    tl: corners[0],
    tr: corners[1],
    br: corners[2],
    bl: corners[3],
    rotate: [rotate[0] + frame.cx, rotate[1] + frame.cy],
  };
}

export function pointInFrame(frame, point) {
  const G = frameBasis(frame);
  const local = basisInvert(G, [point[0] - frame.cx, point[1] - frame.cy]);
  if (local === null) return false;
  return Math.abs(local[0]) <= frame.width / 2 && Math.abs(local[1]) <= frame.height / 2;
}

/** Which frame handle is under `point` (world units): corners, rotate, then body. */
export function hitFrameHandle(frame, point, tolerance) {
  const handles = frameHandles(frame);
  const names = ['tl', 'tr', 'br', 'bl', 'rotate'];
  let best = null;
  let bestDist = tolerance;
  for (const name of names) {
    const dist = Math.hypot(handles[name][0] - point[0], handles[name][1] - point[1]);
    if (dist <= bestDist) {
      best = name;
      bestDist = dist;
    }
  }
  if (best !== null) return best;
  return pointInFrame(frame, point) ? 'move' : null;
}

/**
 * New frame while dragging `handle` from `fromPoint` to `toPoint` (world units).
 * Corner handles scale the frame uniformly about the opposite corner, so the aspect
 * ratio never changes. The scale follows the drag projected on the corner's diagonal
 * and is clamped positive: the drag stops before the frame can flip over.
 */
export function dragFrame(frame, handle, fromPoint, toPoint) {
  const dx = toPoint[0] - fromPoint[0];
  const dy = toPoint[1] - fromPoint[1];
  if (handle === 'move') {
    return { ...frame, cx: frame.cx + dx, cy: frame.cy + dy };
  }
  if (handle === 'rotate') {
    const before = Math.atan2(fromPoint[1] - frame.cy, fromPoint[0] - frame.cx);
    const after = Math.atan2(toPoint[1] - frame.cy, toPoint[0] - frame.cx);
    return { ...frame, rotation: frame.rotation + (after - before) };
  }
  const G = frameBasis(frame);
  const signX = handle === 'tr' || handle === 'br' ? 1 : -1;
  const signY = handle === 'br' || handle === 'bl' ? 1 : -1;
  // the opposite corner stays put in world space
  const anchorLocal = [-signX * (frame.width / 2), -signY * (frame.height / 2)];
  const anchorWorld = [
    frame.cx + basisApply(G, anchorLocal)[0],
    frame.cy + basisApply(G, anchorLocal)[1],
  ];
  const startVec = [fromPoint[0] - anchorWorld[0], fromPoint[1] - anchorWorld[1]];
  const startLenSq = startVec[0] ** 2 + startVec[1] ** 2;
  if (!(startLenSq > 0)) return frame;
  const endVec = [toPoint[0] - anchorWorld[0], toPoint[1] - anchorWorld[1]];
  let scale = (endVec[0] * startVec[0] + endVec[1] * startVec[1]) / startLenSq;
  // positive and bounded: never invert the frame, never run away
  scale = Math.min(Math.max(scale, 1e-6), 1e6);
  return {
    ...frame,
    width: frame.width * scale,
    height: frame.height * scale,
    cx: anchorWorld[0] + (frame.cx - anchorWorld[0]) * scale,
    cy: anchorWorld[1] + (frame.cy - anchorWorld[1]) * scale,
  };
}

// ---------------------------------------------------------------------------
// Delaunay triangulation (Bowyer-Watson) and piecewise-affine warp
// ---------------------------------------------------------------------------

/** Squared circumradius test: is `p` strictly inside the circumcircle of a, b, c? */
function circumcircleContains(a, b, c, p) {
  const ax = a[0] - p[0];
  const ay = a[1] - p[1];
  const bx = b[0] - p[0];
  const by = b[1] - p[1];
  const cx = c[0] - p[0];
  const cy = c[1] - p[1];
  const det =
    (ax * ax + ay * ay) * (bx * cy - cx * by) -
    (bx * bx + by * by) * (ax * cy - cx * ay) +
    (cx * cx + cy * cy) * (ax * by - bx * ay);
  // the sign of `det` flips with the triangle's winding, so compare against it
  const orient = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  return orient > 0 ? det > 0 : det < 0;
}

/** Triangles of the Delaunay triangulation as `[i, j, k]` indices into `points`. */
export function delaunayTriangles(points) {
  const n = points.length;
  if (n < 3) return [];
  // drop coincident points from the working set; uniqueToSource[j] is the index in `points`
  // of the first point that became unique[j] (a later duplicate shares that vertex)
  const unique = [];
  const uniqueToSource = [];
  for (let i = 0; i < n; i++) {
    const j = unique.findIndex((point) => point[0] === points[i][0] && point[1] === points[i][1]);
    if (j < 0) {
      unique.push(points[i]);
      uniqueToSource.push(i);
    }
  }
  if (unique.length < 3) return [];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of unique) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const span = Math.max(maxX - minX, maxY - minY, 1);
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const superTriangle = [
    [midX - 20 * span, midY - span],
    [midX, midY + 20 * span],
    [midX + 20 * span, midY - span],
  ];
  const work = unique.concat(superTriangle);
  const superStart = unique.length;
  let triangles = [[superStart, superStart + 1, superStart + 2]];

  for (let i = 0; i < unique.length; i++) {
    const bad = [];
    const good = [];
    for (const triangle of triangles) {
      if (
        circumcircleContains(
          work[triangle[0]],
          work[triangle[1]],
          work[triangle[2]],
          work[i],
        )
      ) {
        bad.push(triangle);
      } else {
        good.push(triangle);
      }
    }
    // count every undirected edge of the bad triangles: edges used twice are interior
    const edgeCount = new Map();
    for (const [ia, ib, ic] of bad) {
      for (const [a, b] of [[ia, ib], [ib, ic], [ic, ia]]) {
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        edgeCount.set(key, (edgeCount.get(key) ?? 0) + 1);
      }
    }
    triangles = good;
    for (const [ia, ib, ic] of bad) {
      for (const [a, b] of [[ia, ib], [ib, ic], [ic, ia]]) {
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        if (edgeCount.get(key) === 1) triangles.push([a, b, i]);
      }
    }
  }

  const result = [];
  for (const [ia, ib, ic] of triangles) {
    if (ia >= superStart || ib >= superStart || ic >= superStart) continue;
    result.push([uniqueToSource[ia], uniqueToSource[ib], uniqueToSource[ic]]);
  }
  return result;
}

function triangleAffine(from, to) {
  const [p0, p1, p2] = from;
  const [q0, q1, q2] = to;
  const m = [p1[0] - p0[0], p2[0] - p0[0], 0, p1[1] - p0[1], p2[1] - p0[1], 0];
  const inv = invertAffine(m);
  if (inv === null) return null;
  // q = q0 + (q1-q0, q2-q0) · inv · (p − p0)
  const b = [q1[0] - q0[0], q2[0] - q0[0], 0, q1[1] - q0[1], q2[1] - q0[1], 0];
  const linear = [
    b[0] * inv[0] + b[1] * inv[3],
    b[0] * inv[1] + b[1] * inv[4],
    0,
    b[3] * inv[0] + b[4] * inv[3],
    b[3] * inv[1] + b[4] * inv[4],
    0,
  ];
  linear[2] = q0[0] - (linear[0] * p0[0] + linear[1] * p0[1]);
  linear[5] = q0[1] - (linear[3] * p0[0] + linear[4] * p0[1]);
  return linear;
}

function barycentric(p, a, b, c) {
  const det = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
  if (!Number.isFinite(det) || det === 0) return null;
  const w0 = ((b[1] - c[1]) * (p[0] - c[0]) + (c[0] - b[0]) * (p[1] - c[1])) / det;
  const w1 = ((c[1] - a[1]) * (p[0] - c[0]) + (a[0] - c[0]) * (p[1] - c[1])) / det;
  return [w0, w1, 1 - w0 - w1];
}

/**
 * Piecewise-affine warp: `from[i]` maps to `to[i]`. Triangles are cut on the `from`
 * points and each triangle carries its own affine; query points outside the hull are
 * clamped into the nearest triangle.
 */
export function makeWarp(fromPoints, toPoints) {
  const triangles = delaunayTriangles(fromPoints);
  const pieces = triangles.map(([ia, ib, ic]) => {
    const affine = triangleAffine(
      [fromPoints[ia], fromPoints[ib], fromPoints[ic]],
      [toPoints[ia], toPoints[ib], toPoints[ic]],
    );
    return affine === null ? null : { tri: [ia, ib, ic], affine };
  }).filter((piece) => piece !== null);

  function map(point) {
    if (pieces.length === 0) return [point[0], point[1]];
    let best = null;
    let bestScore = -Infinity;
    for (const piece of pieces) {
      const [ia, ib, ic] = piece.tri;
      const weights = barycentric(
        point,
        fromPoints[ia],
        fromPoints[ib],
        fromPoints[ic],
      );
      if (weights === null) continue;
      const score = Math.min(weights[0], weights[1], weights[2]);
      if (score >= 0) return applyAffine(piece.affine, point);
      if (score > bestScore) {
        bestScore = score;
        best = piece;
      }
    }
    return best === null ? [point[0], point[1]] : applyAffine(best.affine, point);
  }

  /** The point that `map` sends to `point` (the warp read backwards). */
  function unmap(point) {
    if (pieces.length === 0) return [point[0], point[1]];
    let best = null;
    let bestScore = -Infinity;
    for (const piece of pieces) {
      const [ia, ib, ic] = piece.tri;
      const weights = barycentric(point, toPoints[ia], toPoints[ib], toPoints[ic]);
      if (weights === null) continue;
      const score = Math.min(weights[0], weights[1], weights[2]);
      if (score > bestScore) {
        bestScore = score;
        best = piece;
        if (score >= 0) break;
      }
    }
    const inverse = best === null ? null : invertAffine(best.affine);
    return inverse === null ? [point[0], point[1]] : applyAffine(inverse, point);
  }

  return {
    triangles,
    map,
    unmap,
    mapPolyline: (line) => line.map(map),
    mapPolylines: (lines) => lines.map((line) => line.map(map)),
    isIdentity: fromPoints.every((point, i) => point[0] === toPoints[i][0] && point[1] === toPoints[i][1]),
  };
}

function signedArea(a, b, c) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/**
 * Where warp vertex `index` may go on its way to `target`: the farthest point on the
 * segment from its current place that keeps every triangle around it at
 * `minAreaRatio` of its original area or more. A drag limited this way stops just
 * before a triangle would fold over, so the warped picture never turns inside out.
 */
export function limitWarpTarget(fromPoints, toPoints, triangles, index, target, minAreaRatio = 0.15) {
  const around = triangles.filter((triangle) => triangle.includes(index));
  const fits = (candidate) =>
    around.every(([ia, ib, ic]) => {
      const original = signedArea(fromPoints[ia], fromPoints[ib], fromPoints[ic]);
      if (original === 0) return true;
      const at = (i) => (i === index ? candidate : toPoints[i]);
      return signedArea(at(ia), at(ib), at(ic)) / original >= minAreaRatio;
    });
  if (fits(target)) return [target[0], target[1]];
  const start = toPoints[index];
  if (!fits(start)) return [start[0], start[1]];
  // each area is linear in the vertex, so the allowed region is convex: bisect the segment
  let lo = 0;
  let hi = 1;
  for (let step = 0; step < 32; step++) {
    const mid = (lo + hi) / 2;
    const candidate = [start[0] + (target[0] - start[0]) * mid, start[1] + (target[1] - start[1]) * mid];
    if (fits(candidate)) lo = mid;
    else hi = mid;
  }
  return [start[0] + (target[0] - start[0]) * lo, start[1] + (target[1] - start[1]) * lo];
}

// ---------------------------------------------------------------------------
// coastline
// ---------------------------------------------------------------------------

/** GeoJSON (Polygon / MultiPolygon / LineString / MultiLineString) → polylines of [lon, lat]. */
export function geojsonToPolylines(geojson) {
  const lines = [];
  const takeLine = (coords) => {
    if (Array.isArray(coords[0])) lines.push(coords.map((point) => [point[0], point[1]]));
  };
  const takeGeometry = (geometry) => {
    if (!geometry) return;
    if (geometry.type === 'LineString') takeLine(geometry.coordinates);
    else if (geometry.type === 'MultiLineString' || geometry.type === 'Polygon') geometry.coordinates.forEach(takeLine);
    else if (geometry.type === 'MultiPolygon') geometry.coordinates.forEach((polygon) => polygon.forEach(takeLine));
    else if (geometry.type === 'GeometryCollection') geometry.geometries.forEach(takeGeometry);
  };
  const features = geojson.type === 'FeatureCollection' ? geojson.features : [geojson];
  for (const feature of features) takeGeometry(feature.geometry ?? feature);
  return lines;
}

/** Maps every vertex of every polyline through `project([x, y])`. */
export function projectPolylines(polylines, project) {
  return polylines.map((line) => line.map((point) => project(point)));
}

/** Liang-Barsky clip of one polyline to an axis-aligned box; returns sub-polylines. */
export function clipPolylineToBounds(line, bounds) {
  const out = [];
  let current = [];
  const push = () => {
    if (current.length >= 2) out.push(current);
    current = [];
  };
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i];
    const b = line[i + 1];
    const clipped = clipSegmentToBounds(a, b, bounds);
    if (clipped === null) {
      push();
      continue;
    }
    const [ca, cb] = clipped;
    if (current.length === 0) current.push(ca);
    else {
      const last = current[current.length - 1];
      if (last[0] !== ca[0] || last[1] !== ca[1]) push();
      if (current.length === 0) current.push(ca);
    }
    current.push(cb);
  }
  push();
  return out;
}

function clipSegmentToBounds(a, b, bounds) {
  let lo = 0;
  let hi = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const tests = [
    [-dx, a[0] - bounds.minX],
    [dx, bounds.maxX - a[0]],
    [-dy, a[1] - bounds.minY],
    [dy, bounds.maxY - a[1]],
  ];
  for (const [p, q] of tests) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > hi) return null;
      if (r > lo) lo = r;
    } else {
      if (r < lo) return null;
      if (r < hi) hi = r;
    }
  }
  return [
    [a[0] + lo * dx, a[1] + lo * dy],
    [a[0] + hi * dx, a[1] + hi * dy],
  ];
}

export function clipPolylinesToBounds(polylines, bounds) {
  return polylines.flatMap((line) => clipPolylineToBounds(line, bounds));
}

// ---------------------------------------------------------------------------
// view (world or pixel → screen)
// ---------------------------------------------------------------------------

/** Scale limits for wheel zoom, in data units per screen pixel. */
const VIEW_SCALE_MIN = 1e-12;
const VIEW_SCALE_MAX = 1e12;

/**
 * Uniform-scale view of `bounds` fitted into `width × height` screen pixels.
 * `flipY` (default true) is for data with y up (world); pass false for y-down data
 * (image pixels), so screen y follows data y.
 *
 * The view is mutable: `pan` moves it, `zoomAt` zooms around a screen point,
 * `resize` follows the canvas and `fitBounds` frames new bounds. All keep the
 * same toScreen / fromScreen mapping, so drag handlers can reuse one object.
 */
export function createView(bounds, width, height, padding = 12, options = {}) {
  const flipY = options.flipY !== false;
  const sign = flipY ? 1 : -1;
  let viewWidth = width;
  let viewHeight = height;
  let scale = 1;
  let cx = 0;
  let cy = 0;

  function fitBounds(next, pad = padding) {
    const spanX = Math.max(next.maxX - next.minX, 1e-9);
    const spanY = Math.max(next.maxY - next.minY, 1e-9);
    const innerW = Math.max(1, viewWidth - 2 * pad);
    const innerH = Math.max(1, viewHeight - 2 * pad);
    scale = Math.min(innerW / spanX, innerH / spanY);
    cx = (next.minX + next.maxX) / 2;
    cy = (next.minY + next.maxY) / 2;
  }

  fitBounds(bounds);

  const view = {
    get scale() {
      return scale;
    },
    get width() {
      return viewWidth;
    },
    get height() {
      return viewHeight;
    },
    get center() {
      return [cx, cy];
    },
    get flipY() {
      return flipY;
    },
    toScreen: ([x, y]) => [
      viewWidth / 2 + (x - cx) * scale,
      viewHeight / 2 - sign * (y - cy) * scale,
    ],
    fromScreen: ([sx, sy]) => [
      cx + (sx - viewWidth / 2) / scale,
      cy - sign * (sy - viewHeight / 2) / scale,
    ],
    /** Moves the drawing by (dx, dy) screen pixels (drag-the-background pan). */
    pan(dxScreen, dyScreen) {
      cx -= dxScreen / scale;
      cy += sign * (dyScreen / scale);
    },
    /** Zooms by `factor` keeping the data point under the screen point fixed. */
    zoomAt(screenPoint, factor) {
      const [dx, dy] = view.fromScreen(screenPoint);
      scale = Math.min(Math.max(scale * factor, VIEW_SCALE_MIN), VIEW_SCALE_MAX);
      cx = dx - (screenPoint[0] - viewWidth / 2) / scale;
      cy = dy + sign * ((screenPoint[1] - viewHeight / 2) / scale);
    },
    resize(nextWidth, nextHeight) {
      viewWidth = nextWidth;
      viewHeight = nextHeight;
    },
    fitBounds,
  };
  return view;
}

export function boundsOfPoints(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** Index of the point within `radius` of `point` (same coordinate space), or -1. */
export function hitPointIndex(points, point, radius) {
  let best = -1;
  let bestDist = radius;
  points.forEach((candidate, index) => {
    const dist = Math.hypot(candidate[0] - point[0], candidate[1] - point[1]);
    if (dist <= bestDist) {
      best = index;
      bestDist = dist;
    }
  });
  return best;
}

// ---------------------------------------------------------------------------
// drawing
// ---------------------------------------------------------------------------

/**
 * Sizes a canvas to its CSS box and its devicePixelRatio, so drawing can stay in
 * CSS pixels. Returns the 2D context (or null where there is none) and the CSS
 * size. Safe to call on every redraw.
 */
export function prepareCanvas(canvas, dpr = globalThis.devicePixelRatio ?? 1) {
  if (!canvas) return { ctx: null, width: 0, height: 0 };
  const rect = canvas.getBoundingClientRect?.() ?? { width: 0, height: 0 };
  const width = Math.max(0, rect.width || canvas.width || 0);
  const height = Math.max(0, rect.height || canvas.height || 0);
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const backingWidth = Math.round(width * ratio);
  const backingHeight = Math.round(height * ratio);
  if (canvas.width !== backingWidth) canvas.width = backingWidth;
  if (canvas.height !== backingHeight) canvas.height = backingHeight;
  const ctx = canvas.getContext?.('2d') ?? null;
  if (ctx) ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { ctx, width, height };
}

export function drawPolylines(ctx, polylines, view, style = {}) {
  if (!ctx || polylines.length === 0) return;
  ctx.save();
  ctx.strokeStyle = style.strokeStyle ?? '#8a97a5';
  ctx.lineWidth = style.lineWidth ?? 1;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (const line of polylines) {
    if (line.length < 2) continue;
    const [sx, sy] = view.toScreen(line[0]);
    ctx.moveTo(sx, sy);
    for (let i = 1; i < line.length; i++) {
      const [x, y] = view.toScreen(line[i]);
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();
  ctx.restore();
}

export function drawFrameShape(ctx, frame, view, style = {}) {
  if (!ctx) return;
  const corners = frameCorners(frame).map(view.toScreen);
  const handles = frameHandles(frame);
  ctx.save();
  ctx.strokeStyle = style.strokeStyle ?? '#2f6fd0';
  ctx.lineWidth = style.lineWidth ?? 2;
  ctx.beginPath();
  corners.forEach(([x, y], index) => (index === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
  ctx.stroke();
  // corner handles
  ctx.fillStyle = style.handleFill ?? '#ffffff';
  for (const corner of corners) {
    ctx.beginPath();
    ctx.rect(corner[0] - 4, corner[1] - 4, 8, 8);
    ctx.fill();
    ctx.stroke();
  }
  // rotate handle on the top edge
  const [rx, ry] = view.toScreen(handles.rotate);
  ctx.beginPath();
  ctx.arc(rx, ry, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  const [mx, my] = view.toScreen([
    (frameCorners(frame)[0][0] + frameCorners(frame)[1][0]) / 2,
    (frameCorners(frame)[0][1] + frameCorners(frame)[1][1]) / 2,
  ]);
  ctx.beginPath();
  ctx.moveTo(mx, my);
  ctx.lineTo(rx, ry);
  ctx.stroke();
  ctx.restore();
}

export function drawMarkers(ctx, points, view, style = {}) {
  if (!ctx) return;
  const radius = style.radius ?? 6;
  ctx.save();
  points.forEach((point, index) => {
    const [x, y] = view.toScreen(point);
    const active = style.activeIndex === index;
    ctx.fillStyle = active ? (style.activeFill ?? '#3a7bd5') : (style.fill ?? '#c0392b');
    ctx.strokeStyle = style.stroke ?? '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    if (style.labels !== false) {
      ctx.fillStyle = style.labelColor ?? '#1f2d3d';
      ctx.font = style.font ?? 'bold 11px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(String(index + 1), x + radius + 2, y - radius - 1);
    }
  });
  ctx.restore();
}

/** Place names: `labels` are `{ point, text }` in the view's data space. */
export function drawLabels(ctx, labels, view, style = {}) {
  if (!ctx || labels.length === 0) return;
  ctx.save();
  ctx.fillStyle = style.fillStyle ?? '#7d8b99';
  ctx.font = style.font ?? '11px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const label of labels) {
    const [x, y] = view.toScreen(label.point);
    ctx.fillText(label.text, x, y);
  }
  ctx.restore();
}

export function drawArrow(ctx, fromScreen, toScreen, style = {}) {
  if (!ctx) return;
  const [fx, fy] = fromScreen;
  const [tx, ty] = toScreen;
  const length = Math.hypot(tx - fx, ty - fy);
  if (length < 0.5) return;
  const angle = Math.atan2(ty - fy, tx - fx);
  const head = Math.min(8, length / 2);
  ctx.save();
  ctx.strokeStyle = style.strokeStyle ?? '#d35400';
  ctx.fillStyle = style.strokeStyle ?? '#d35400';
  ctx.lineWidth = style.lineWidth ?? 2;
  ctx.beginPath();
  ctx.moveTo(fx, fy);
  ctx.lineTo(tx, ty);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(tx, ty);
  ctx.lineTo(tx - head * Math.cos(angle - 0.4), ty - head * Math.sin(angle - 0.4));
  ctx.lineTo(tx - head * Math.cos(angle + 0.4), ty - head * Math.sin(angle + 0.4));
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------------------
// residual arrows
// ---------------------------------------------------------------------------

/** Residuals shorter than this (metres) are floating-point noise: no arrows are drawn. */
export const RESIDUAL_NOISE_METRES = 1e-6;

/** The longest residual arrow is drawn about this long (board px). */
export const ARROW_TARGET_PX = 40;

/**
 * How much to magnify residual arrows so the longest is about ARROW_TARGET_PX on a
 * board with `boardPxPerMetre` screen pixels per metre. Returns 0 when every residual
 * is noise (draw no arrows); never shrinks (min 1).
 */
export function arrowMagnification(maxResidualMetres, boardPxPerMetre) {
  if (!(maxResidualMetres >= RESIDUAL_NOISE_METRES) || !(boardPxPerMetre > 0)) return 0;
  const k = ARROW_TARGET_PX / (maxResidualMetres * boardPxPerMetre);
  return k < 1 ? 1 : Math.round(k);
}
