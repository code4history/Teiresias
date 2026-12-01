// Copied from the Daedalus demo (demo/scene.js); keep the two copies identical.
/**
 * Interactive scene shared by the overlay demos: crop frame, GCPs, piecewise-affine
 * distortion, coastline stroking.
 *
 * This module owns everything the user operates — the crop frame, the GCP list, the
 * warp, and the pointer handling on both boards. It imports neither the fitting code
 * nor any projection library: the caller passes `([lon, lat]) -> [x, y]` as `project`
 * and draws its own layers (the fitted overlay) through `drawOverlay`. A second demo
 * can copy this file and `scene-kit.js` and drive the same interaction.
 *
 * Coordinate spaces:
 * - world: the target CRS of panel ① (whatever the projection returns)
 * - pixel: panel ② image pixels, y down (world-file convention)
 * - screen: canvas CSS pixels; a `view` maps world or pixel points to screen
 *
 * Each GCP keeps its placement pixel `p0`, the map displacement `warp` (where the
 * point moves when the picture is warped) and the placed position `place` (where the
 * point sits when only the point moves). The active position is `warp` in warp mode
 * and `place` in points mode, so switching modes never changes what either means.
 */
import {
  applyAffine,
  boundsOfPoints,
  clipPolylinesToBounds,
  createView,
  drawFrameShape,
  drawLabels,
  drawMarkers,
  drawPolylines,
  dragFrame,
  frameCorners,
  frameToAffine,
  geojsonToPolylines,
  hitFrameHandle,
  hitPointIndex,
  invertAffine,
  limitWarpTarget,
  makeWarp,
  prepareCanvas,
  projectPolylines,
  affineToWorldFile,
} from './scene-kit.js';

/**
 * Default first view of panel ①: Kii peninsula, Osaka Bay, Ise Bay and Wakasa Bay,
 * with room for the default crop frame.
 */
export const INITIAL_VIEW_LONLAT = Object.freeze({
  west: 133.3,
  south: 33.1,
  east: 137.5,
  north: 36.0,
});

/** Default crop frame: 250 × 187.5 km over Osaka Bay. Sizes are in world units. */
export const DEFAULT_FRAME = Object.freeze({
  centerLonLat: Object.freeze([135.25, 34.55]),
  width: 250000,
  height: 187500,
  rotation: 0,
  shear: 0,
});

/** Place names are hidden when half a degree of latitude is shorter than this on screen. */
const LABEL_MIN_HALF_DEGREE_PX = 30;

/** Pixel grid spacing (image pixels) drawn through the warp on panel ②. */
const GRID_STEP = 80;
const GRAB_RADIUS_PX = 12;
const ADD_RADIUS_PX = 12;

const COLOR = {
  coast: '#8a97a5',
  coastGhost: '#c8d2dc',
  grid: '#cdd8e4',
  label: '#7d8b99',
  frame: '#2f6fd0',
  link: '#8a97a5',
  border: '#9fb3c8',
};

function lonLatBoundsToWorld(project, box) {
  const corners = [
    [box.west, box.south],
    [box.west, box.north],
    [box.east, box.south],
    [box.east, box.north],
  ].map((point) => project(point));
  return boundsOfPoints(corners);
}

/**
 * Builds the scene and wires the pointer handling of both canvases.
 *
 * Required: `image` ({ width, height } of panel ② in pixels), `project`
 * (([lon, lat]) -> [x, y] of panel ①) and `coastline` (GeoJSON in lon/lat).
 * Optional: `sourceCanvas` / `cropCanvas` (without them the scene still keeps its
 * state, for tests), `unproject` (keeps the frame on the same place when the
 * projection changes), `onChange(scene)` (after every change of the frame or the
 * GCPs, before the redraw), `drawOverlay(ctx, view, scene)` (the caller's own layer on
 * panel ①, above the coastline and the frame), `initialViewLonLat`
 * ({ west, south, east, north }), `frame` (see DEFAULT_FRAME) and `labels`
 * ([{ lonLat, text }], place names on panel ①).
 */
export function createScene({
  sourceCanvas,
  cropCanvas,
  image,
  project,
  unproject,
  coastline,
  onChange,
  drawOverlay,
  initialViewLonLat = INITIAL_VIEW_LONLAT,
  frame: initialFrame = DEFAULT_FRAME,
  labels = [],
}) {
  let projectPoint = project;
  let unprojectPoint = unproject ?? null;
  const coastLonLat = geojsonToPolylines(coastline);

  const state = {
    centerLonLat: [...(initialFrame.centerLonLat ?? DEFAULT_FRAME.centerLonLat)],
    frame: {
      cx: 0,
      cy: 0,
      width: initialFrame.width ?? DEFAULT_FRAME.width,
      height: initialFrame.height ?? DEFAULT_FRAME.height,
      rotation: initialFrame.rotation ?? 0,
      shear: initialFrame.shear ?? 0,
    },
    mode: 'warp',
    gcps: [],
    selection: -1,
    drag: null,
    pendingAdd: null,
  };

  let worldPolylines = [];
  let worldLabels = [];
  let pixelPolylines = [];
  let warp = makeWarp([], []);
  let warpFrom = [];
  let warpTo = [];
  let viewSource = null;
  let viewCrop = null;
  let sourceSize = { width: 0, height: 0 };
  let cropSize = { width: 0, height: 0 };

  // ---- derived state -------------------------------------------------------

  function activePixel(gcp) {
    return state.mode === 'warp' ? gcp.warp : gcp.place;
  }

  function syncCenterFromLonLat() {
    const [x, y] = projectPoint(state.centerLonLat);
    state.frame.cx = x;
    state.frame.cy = y;
  }

  function trueAffine() {
    return frameToAffine(state.frame, image);
  }

  function rebuildWorldPolylines() {
    worldPolylines = projectPolylines(coastLonLat, (point) => projectPoint(point));
    worldLabels = labels.map((label) => ({
      text: label.text,
      point: projectPoint(label.lonLat),
      north: projectPoint([label.lonLat[0], label.lonLat[1] + 0.5]),
    }));
  }

  function rebuildPixelPolylines() {
    const inverse = invertAffine(trueAffine());
    if (inverse === null) {
      pixelPolylines = [];
      return;
    }
    const mapped = worldPolylines.map((line) => line.map((point) => applyAffine(inverse, point)));
    pixelPolylines = clipPolylinesToBounds(mapped, {
      minX: 0,
      minY: 0,
      maxX: image.width,
      maxY: image.height,
    });
  }

  function rebuildWarp() {
    const corners = [
      [0, 0],
      [image.width, 0],
      [image.width, image.height],
      [0, image.height],
    ];
    warpFrom = corners.concat(state.gcps.map((gcp) => gcp.p0));
    warpTo = corners.concat(state.gcps.map((gcp) => gcp.warp));
    warp = makeWarp(warpFrom, warpTo);
  }

  function refreshGeo() {
    const affine = trueAffine();
    for (const gcp of state.gcps) {
      gcp.geo = applyAffine(affine, gcp.p0);
    }
  }

  let batchDepth = 0;
  let batchDirty = false;

  function update() {
    refreshGeo();
    rebuildPixelPolylines();
    rebuildWarp();
    if (batchDepth > 0) {
      batchDirty = true;
      return;
    }
    onChange?.(scene);
    redraw();
  }

  /** Runs `fn` with every setter silent, then notifies and redraws once. */
  function batch(fn) {
    batchDepth += 1;
    try {
      fn();
    } finally {
      batchDepth -= 1;
    }
    if (batchDirty && batchDepth === 0) {
      batchDirty = false;
      update();
    }
  }

  // ---- views and drawing ---------------------------------------------------

  function ensureViews(width, height, cropWidth, cropHeight) {
    if (viewSource === null) {
      viewSource = createView(lonLatBoundsToWorld(projectPoint, initialViewLonLat), width, height, 10);
    } else if (width !== sourceSize.width || height !== sourceSize.height) {
      viewSource.resize(width, height);
    }
    if (viewCrop === null) {
      viewCrop = createView(
        { minX: 0, maxX: image.width, minY: 0, maxY: image.height },
        cropWidth,
        cropHeight,
        8,
        { flipY: false },
      );
    } else if (cropWidth !== cropSize.width || cropHeight !== cropSize.height) {
      viewCrop.resize(cropWidth, cropHeight);
    }
    sourceSize = { width, height };
    cropSize = { width: cropWidth, height: cropHeight };
  }

  function drawSourceBody(ctx, width, height) {
    if (!ctx || !viewSource) return;
    ctx.clearRect(0, 0, width, height);
    const roomy = worldLabels.every((label) => {
      const [x0, y0] = viewSource.toScreen(label.point);
      const [x1, y1] = viewSource.toScreen(label.north);
      return Math.hypot(x1 - x0, y1 - y0) >= LABEL_MIN_HALF_DEGREE_PX;
    });
    if (roomy) drawLabels(ctx, worldLabels, viewSource, { fillStyle: COLOR.label });
    drawPolylines(ctx, worldPolylines, viewSource, {
      strokeStyle: COLOR.coast,
      lineWidth: 2,
    });
    drawFrameShape(ctx, state.frame, viewSource, { strokeStyle: COLOR.frame });
    drawOverlay?.(ctx, viewSource, scene);
    drawMarkers(
      ctx,
      state.gcps.map((gcp) => gcp.geo),
      viewSource,
      { radius: 4, labels: true, font: 'bold 10px sans-serif' },
    );
  }

  function pixelGrid() {
    const lines = [];
    for (let u = GRID_STEP; u < image.width; u += GRID_STEP) {
      lines.push([[u, 0], [u, image.height]]);
    }
    for (let v = GRID_STEP; v < image.height; v += GRID_STEP) {
      lines.push([[0, v], [image.width, v]]);
    }
    return lines;
  }

  function drawCropBody(ctx, width, height) {
    if (!ctx || !viewCrop) return;
    ctx.clearRect(0, 0, width, height);
    const drawn = state.mode === 'warp' ? warp : null;
    const mapped = (lines) => (drawn === null ? lines : drawn.mapPolylines(lines));
    if (state.mode === 'warp' && !warp.isIdentity) {
      // the picture before the warp, kept as a faint dotted line
      ctx.save();
      ctx.setLineDash([2, 3]);
      drawPolylines(ctx, pixelPolylines, viewCrop, {
        strokeStyle: COLOR.coastGhost,
        lineWidth: 1,
      });
      ctx.restore();
    }
    drawPolylines(ctx, mapped(pixelGrid()), viewCrop, {
      strokeStyle: COLOR.grid,
      lineWidth: 1,
    });
    drawPolylines(ctx, mapped(pixelPolylines), viewCrop, {
      strokeStyle: COLOR.coast,
      lineWidth: 1,
    });
    // the image outline; clicks outside it do not add a point
    const [x0, y0] = viewCrop.toScreen([0, 0]);
    const [x1, y1] = viewCrop.toScreen([image.width, image.height]);
    ctx.save();
    ctx.strokeStyle = COLOR.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
    ctx.restore();
    // p0 → p on every moved point
    ctx.save();
    ctx.strokeStyle = COLOR.link;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const gcp of state.gcps) {
      const p = activePixel(gcp);
      if (p[0] === gcp.p0[0] && p[1] === gcp.p0[1]) continue;
      const [px0, py0] = viewCrop.toScreen(gcp.p0);
      const [px1, py1] = viewCrop.toScreen(p);
      ctx.moveTo(px0, py0);
      ctx.lineTo(px1, py1);
    }
    ctx.stroke();
    ctx.restore();
    drawMarkers(ctx, state.gcps.map(activePixel), viewCrop, {
      activeIndex: state.selection,
      radius: 6,
    });
  }

  function redraw() {
    const source = prepareCanvas(sourceCanvas);
    const crop = prepareCanvas(cropCanvas);
    ensureViews(source.width, source.height, crop.width, crop.height);
    drawSourceBody(source.ctx, source.width, source.height);
    drawCropBody(crop.ctx, crop.width, crop.height);
  }

  // ---- GCPs ----------------------------------------------------------------

  function setGcps(points, warpOffsets, placeOffsets) {
    const affine = trueAffine();
    state.gcps = points.map((point, index) => {
      const warpOffset = warpOffsets?.[index] ?? [0, 0];
      const placeOffset = placeOffsets?.[index] ?? [0, 0];
      return {
        p0: [point[0], point[1]],
        warp: [point[0] + warpOffset[0], point[1] + warpOffset[1]],
        place: [point[0] + placeOffset[0], point[1] + placeOffset[1]],
        geo: applyAffine(affine, point),
      };
    });
    state.selection = -1;
    update();
  }

  function addGcp(pixel) {
    const inside =
      pixel[0] >= 0 && pixel[0] <= image.width && pixel[1] >= 0 && pixel[1] <= image.height;
    if (!inside) return;
    // The click lands on the picture as drawn. With the map warped, the map point
    // under the cursor is the one the warp sends there; with only the points moved,
    // the picture is unwarped, and the point takes the warp's displacement so that
    // changing the mode later does not move the picture.
    const p0 = state.mode === 'warp' ? warp.unmap(pixel) : [pixel[0], pixel[1]];
    const warped = state.mode === 'warp' ? [pixel[0], pixel[1]] : warp.map(pixel);
    state.gcps.push({
      p0,
      warp: warped,
      place: [p0[0], p0[1]],
      geo: applyAffine(trueAffine(), p0),
    });
    state.selection = state.gcps.length - 1;
    update();
  }

  /**
   * Moves GCP `index` toward `pixel` in the active mode. The point stays inside the
   * image, and a warp drag stops just before a triangle of the warp would fold over.
   */
  function moveGcp(index, pixel) {
    const gcp = state.gcps[index];
    if (gcp === undefined) return;
    let next = [
      Math.min(image.width, Math.max(0, pixel[0])),
      Math.min(image.height, Math.max(0, pixel[1])),
    ];
    if (state.mode === 'warp') {
      next = limitWarpTarget(warpFrom, warpTo, warp.triangles, 4 + index, next);
      gcp.warp = next;
    } else {
      gcp.place = next;
    }
    update();
  }

  function removeGcp(index) {
    if (index < 0 || index >= state.gcps.length) return;
    state.gcps.splice(index, 1);
    state.selection = -1;
    update();
  }

  // ---- events --------------------------------------------------------------

  function canvasPoint(canvas, event) {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  function onSourcePointerDown(event) {
    if (!viewSource) return;
    const screen = canvasPoint(sourceCanvas, event);
    const world = viewSource.fromScreen(screen);
    const tolerance = GRAB_RADIUS_PX / viewSource.scale;
    const handle = hitFrameHandle(state.frame, world, tolerance);
    sourceCanvas?.setPointerCapture?.(event.pointerId);
    if (handle !== null) {
      state.drag = { kind: 'frame', handle, last: world };
    } else {
      state.drag = { kind: 'pan', last: screen };
    }
  }

  function onSourcePointerMove(event) {
    if (state.drag === null || !viewSource) return;
    if (state.drag.kind === 'pan') {
      const screen = canvasPoint(sourceCanvas, event);
      viewSource.pan(screen[0] - state.drag.last[0], screen[1] - state.drag.last[1]);
      state.drag.last = screen;
      redraw();
      return;
    }
    const world = viewSource.fromScreen(canvasPoint(sourceCanvas, event));
    state.frame = dragFrame(state.frame, state.drag.handle, state.drag.last, world);
    state.drag.last = world;
    state.centerLonLat = unprojectPoint
      ? unprojectPoint([state.frame.cx, state.frame.cy])
      : state.centerLonLat;
    update();
  }

  function onSourcePointerUp() {
    if (state.drag === null) return;
    state.drag = null;
    // releasing the frame must not move the view
    redraw();
  }

  function onSourceWheel(event) {
    if (!viewSource) return;
    event.preventDefault();
    const factor = Math.exp(-event.deltaY * 0.0015);
    viewSource.zoomAt(canvasPoint(sourceCanvas, event), factor);
    redraw();
  }

  function cropScreenMarkers() {
    if (!viewCrop) return [];
    return state.gcps.map((gcp) => viewCrop.toScreen(activePixel(gcp)));
  }

  function onCropPointerDown(event) {
    if (!viewCrop) return;
    const screen = canvasPoint(cropCanvas, event);
    const index = hitPointIndex(cropScreenMarkers(), screen, GRAB_RADIUS_PX);
    cropCanvas?.setPointerCapture?.(event.pointerId);
    if (index >= 0) {
      state.selection = index;
      state.drag = { kind: 'gcp', index };
      redraw();
      return;
    }
    state.selection = -1;
    state.pendingAdd = screen;
    redraw();
  }

  function onCropPointerMove(event) {
    if (state.drag?.kind !== 'gcp' || !viewCrop) return;
    const pixel = viewCrop.fromScreen(canvasPoint(cropCanvas, event));
    moveGcp(state.drag.index, pixel);
  }

  function onCropPointerUp(event) {
    if (state.drag?.kind === 'gcp') {
      state.drag = null;
      update();
      return;
    }
    if (state.pendingAdd !== null && viewCrop) {
      const screen = canvasPoint(cropCanvas, event);
      const moved = Math.hypot(screen[0] - state.pendingAdd[0], screen[1] - state.pendingAdd[1]);
      state.pendingAdd = null;
      if (moved <= ADD_RADIUS_PX) {
        addGcp(viewCrop.fromScreen(screen));
      }
    }
  }

  function onCropContextMenu(event) {
    if (!viewCrop) return;
    event.preventDefault();
    const screen = canvasPoint(cropCanvas, event);
    const index = hitPointIndex(cropScreenMarkers(), screen, GRAB_RADIUS_PX);
    if (index >= 0) removeGcp(index);
  }

  function onCropKeyDown(event) {
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    if (state.selection >= 0) {
      event.preventDefault();
      removeGcp(state.selection);
    }
  }

  // ---- public surface ------------------------------------------------------

  const scene = {
    image,

    getState: () => ({
      mode: state.mode,
      centerLonLat: [...state.centerLonLat],
      frame: { ...state.frame },
      selection: state.selection,
      gcps: state.gcps.map((gcp) => {
        const p = activePixel(gcp);
        return {
          p0: [gcp.p0[0], gcp.p0[1]],
          p: [p[0], p[1]],
          warp: [gcp.warp[0], gcp.warp[1]],
          place: [gcp.place[0], gcp.place[1]],
          geo: [gcp.geo[0], gcp.geo[1]],
        };
      }),
    }),

    /** Fit input: pixels with y up (flip v), geo = A(p0). */
    getFitPairs: () =>
      state.gcps.map((gcp) => {
        const p = activePixel(gcp);
        return { pixel: [p[0], -p[1]], geo: [gcp.geo[0], gcp.geo[1]] };
      }),

    trueAffine,
    trueWorldFile: () => affineToWorldFile(trueAffine()),
    isDistorted: () =>
      state.mode === 'warp' &&
      state.gcps.some((gcp) => gcp.warp[0] !== gcp.p0[0] || gcp.warp[1] !== gcp.p0[1]),
    getWarp: () => warp,
    getPixelPolylines: () => pixelPolylines,
    getWorldPolylines: () => worldPolylines,
    getView: () => viewSource,
    getCropView: () => viewCrop,

    setProject(next, nextUnproject) {
      projectPoint = next;
      if (nextUnproject !== undefined) unprojectPoint = nextUnproject ?? null;
      syncCenterFromLonLat();
      rebuildWorldPolylines();
      rebuildPixelPolylines();
      if (viewSource !== null) {
        viewSource.fitBounds(lonLatBoundsToWorld(projectPoint, initialViewLonLat));
      }
      update();
    },

    setCenterLonLat(lonLat) {
      state.centerLonLat = [...lonLat];
      syncCenterFromLonLat();
      update();
    },

    setFrame(frame) {
      state.frame = { ...state.frame, ...frame };
      update();
    },

    setShear(radians) {
      state.frame.shear = radians;
      update();
    },

    setMode(mode) {
      state.mode = mode;
      update();
    },

    setGcps,
    addGcp,
    moveGcp,
    removeGcp,

    batch,

    zoomToFrame() {
      if (viewSource === null) return;
      const corners = frameCorners(state.frame);
      const bounds = boundsOfPoints(corners);
      const marginX = Math.max(1, (bounds.maxX - bounds.minX) * 0.15);
      const marginY = Math.max(1, (bounds.maxY - bounds.minY) * 0.15);
      viewSource.fitBounds(
        {
          minX: bounds.minX - marginX,
          maxX: bounds.maxX + marginX,
          minY: bounds.minY - marginY,
          maxY: bounds.maxY + marginY,
        },
        10,
      );
      redraw();
    },

    zoomToAll() {
      if (viewSource === null) return;
      viewSource.fitBounds(boundsOfPoints(worldPolylines.flat()), 10);
      redraw();
    },

    resetView() {
      if (viewSource === null) return;
      viewSource.fitBounds(lonLatBoundsToWorld(projectPoint, initialViewLonLat), 10);
      redraw();
    },

    redraw,
    update,
  };

  syncCenterFromLonLat();
  rebuildWorldPolylines();
  // the scene is usable right after creation, before any setGcps / setFrame / update
  rebuildPixelPolylines();
  rebuildWarp();

  if (sourceCanvas) {
    sourceCanvas.addEventListener('pointerdown', onSourcePointerDown);
    sourceCanvas.addEventListener('pointermove', onSourcePointerMove);
    sourceCanvas.addEventListener('pointerup', onSourcePointerUp);
    sourceCanvas.addEventListener('pointercancel', onSourcePointerUp);
    sourceCanvas.addEventListener('wheel', onSourceWheel, { passive: false });
  }
  if (cropCanvas) {
    cropCanvas.addEventListener('pointerdown', onCropPointerDown);
    cropCanvas.addEventListener('pointermove', onCropPointerMove);
    cropCanvas.addEventListener('pointerup', onCropPointerUp);
    cropCanvas.addEventListener('pointercancel', onCropPointerUp);
    cropCanvas.addEventListener('contextmenu', onCropContextMenu);
    cropCanvas.addEventListener('keydown', onCropKeyDown);
  }

  return scene;
}
