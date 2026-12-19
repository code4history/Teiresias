/**
 * Atlas adapter.
 *
 * Dynamically imports `@c4h/atlas` and `proj-wasm` to initialize the runtime,
 * fetch CRS candidate catalogs, provide batch forward/inverse projection, and
 * build a fast cached projector for `createScene`. Never touches the DOM.
 */
import { FRAME_DEFAULT } from './scenes.js';

let atlasModulePromise;
let projWasmPromise;
let runtimePromise;
let contextPromise;
const pjCache = new Map();

/**
 * Resolves the base URL of proj-wasm runtime assets.
 * Runs only in browser environments where `document.baseURI` is defined.
 */
export function projWasmAssetBaseUrl() {
  const modulePathSegments = new URL(import.meta.url).pathname.split('/');
  if (modulePathSegments.includes('assets')) {
    return new URL('./', import.meta.url);
  }

  const pageRoot = new URL('../', document.baseURI);
  return new URL('assets/', pageRoot);
}

function loadAtlasRuntime() {
  if (!atlasModulePromise) {
    atlasModulePromise = import('@c4h/atlas');
  }
  return atlasModulePromise;
}

/**
 * Loads the proj-wasm this module resolves, and starts it.
 *
 * `initializeProjWasmRuntime` starts the proj-wasm that Atlas resolves. That is this same copy
 * when the bundler or the package manager gives both a single one, but not when Atlas is installed
 * with a copy of its own (for example linked from a checkout next to this repository). So this
 * copy is started here as well, with the call Atlas makes. proj-wasm remembers the start per copy,
 * so with a single copy this adds nothing.
 *
 * It runs after `loadEngine()`, which decides where a browser loads the runtime files from.
 */
function loadProjWasm() {
  if (!projWasmPromise) {
    projWasmPromise = (async () => {
      await loadEngine();
      const pw = await import('proj-wasm');
      await pw.init({ workers: 1 });
      return pw;
    })();
  }
  return projWasmPromise;
}

/**
 * Loads `@c4h/atlas` and awaits proj-wasm runtime initialization once.
 */
export function loadEngine() {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      const { initializeProjWasmRuntime } = await loadAtlasRuntime();
      if (typeof document !== 'undefined' && typeof document.baseURI === 'string') {
        const baseUrl = projWasmAssetBaseUrl();
        globalThis.__TEIRESIAS_PROJ_WASM_ASSET_BASE_URL__ = baseUrl.href;
        await initializeProjWasmRuntime({ projWasmAssetBaseUrl: baseUrl });
      } else {
        await initializeProjWasmRuntime();
      }
      return true;
    })();
  }
  return runtimePromise;
}

/**
 * The PROJ context of the demo's own inverse transforms, with the network turned off.
 *
 * Atlas keeps PROJ off the network by default (its own context is made the same way: create,
 * turn the network off, read the setting back). This demo calls proj-wasm directly for the inverse
 * transform, so it does the same; otherwise PROJ could fetch grids from the CDN for a definition
 * that names one.
 */
async function createOfflineContext(pw) {
  const context = await pw.contextCreate();
  await pw.projContextSetEnableNetwork({ context, enabled: 0 });
  if ((await pw.projContextIsNetworkEnabled({ context })) !== 0) {
    throw new Error('The PROJ context did not turn the network off');
  }
  return context;
}

async function sharedContext(pw) {
  if (!contextPromise) {
    const created = (async () => {
      await loadEngine();
      return createOfflineContext(pw);
    })();
    contextPromise = created;
    created.catch(() => {
      if (contextPromise === created) contextPromise = undefined;
    });
  }
  return contextPromise;
}

function extentAround(placeOrExtent) {
  if (placeOrExtent && typeof placeOrExtent === 'object' && 'west' in placeOrExtent) {
    return placeOrExtent;
  }
  if (placeOrExtent && typeof placeOrExtent === 'object' && placeOrExtent.extent) {
    return placeOrExtent.extent;
  }
  const center = Array.isArray(placeOrExtent)
    ? placeOrExtent
    : placeOrExtent?.centerLonLat ?? FRAME_DEFAULT.centerLonLat;
  return {
    west: center[0] - 0.15,
    south: center[1] - 0.1,
    east: center[0] + 0.15,
    north: center[1] + 0.1,
  };
}

/**
 * Loads CRS candidates from Atlas around the target extent or center lon/lat.
 */
export async function loadCandidates(mode = 'catalog-custom', placeOrExtent = FRAME_DEFAULT.centerLonLat) {
  const { listProjectedCrsFromProjWasm } = await loadAtlasRuntime();
  const extent = extentAround(placeOrExtent);
  if (mode === 'zones') {
    const wide = await listProjectedCrsFromProjWasm({
      extent,
      area: 'Japan',
      onshoreOnly: true,
      bboxPaddingDeg: 0.7,
    });
    if (placeOrExtent && Array.isArray(placeOrExtent.zones)) {
      const byId = new Map(wide.map((row) => [row.id, row]));
      return placeOrExtent.zones.filter((id) => byId.has(id)).map((id) => byId.get(id));
    }
    return wide;
  }

  if (mode === 'catalog-custom') {
    return listProjectedCrsFromProjWasm({
      extent,
      area: 'Japan',
      onshoreOnly: false,
      includeCustomProjections: true,
    });
  }

  return listProjectedCrsFromProjWasm({
    extent,
    area: 'Japan',
    onshoreOnly: true,
  });
}

/**
 * Creates a `CandidateTransformer` via Atlas's public adapter.
 */
export function makeTransformer(rows) {
  const snapshot = rows.map((row) => ({
    id: row.id,
    proj4: row.proj4,
    ...(row.unit ? { unit: { ...row.unit } } : {}),
  }));
  const transformerPromise = loadAtlasRuntime().then(({ createCandidateTransformer }) =>
    createCandidateTransformer(snapshot),
  );
  return async (id, points, geoBasis) => (await transformerPromise)(id, points, geoBasis);
}

/**
 * Batch forward transforms `[lon, lat]` (WGS84 degrees) into `crsRow` coordinates
 * in the candidate's linear unit.
 */
export async function projectBatch(crsRow, lonLats) {
  if (!crsRow || !Array.isArray(lonLats)) return null;
  if (lonLats.length === 0) return [];
  const { transformLonLatToCandidate } = await loadAtlasRuntime();
  const converted = await transformLonLatToCandidate(crsRow, lonLats);
  return converted ? converted.points : null;
}

const WGS84_LONLAT_CRS = '+proj=longlat +datum=WGS84 +no_defs +type=crs';
const PIPELINE_PREFIX = /^\s*\+proj=pipeline\b/;

async function getInversePj(pw, proj4Def) {
  if (!pjCache.has(proj4Def)) {
    const promise = (async () => {
      const context = await sharedContext(pw);
      if (PIPELINE_PREFIX.test(proj4Def)) {
        return pw.projCreate({ context, definition: proj4Def });
      }
      return pw.projCreateCrsToCrs({
        context,
        source_crs: proj4Def,
        target_crs: WGS84_LONLAT_CRS,
      });
    })();
    pjCache.set(proj4Def, promise);
    promise.catch(() => pjCache.delete(proj4Def));
  }
  return pjCache.get(proj4Def);
}

/**
 * Batch inverse transforms `crsRow` coordinates (in the candidate's linear unit)
 * back to `[lon, lat]` (WGS84 degrees).
 */
export async function unprojectBatch(crsRow, points) {
  if (!crsRow || typeof crsRow.proj4 !== 'string' || !Array.isArray(points)) return null;
  if (points.length === 0) return [];
  for (const pt of points) {
    if (!Array.isArray(pt) || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) return null;
  }
  try {
    const pw = await loadProjWasm();
    const pj = await getInversePj(pw, crsRow.proj4);
    if (!pj) return null;
    const coord = await pw.coordArray(points.length);
    await pw.setCoords(coord, points.map(([x, y]) => [x, y, 0, 0]));
    await pw.projTransArray({
      p: pj,
      direction: pw.PJ_FWD,
      n: points.length,
      coord,
    });
    const out = [];
    for (let i = 0; i < points.length; i += 1) {
      const c = await pw.getCoords(coord, i);
      const lon = c?.[0];
      const lat = c?.[1];
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
      out.push([lon, lat]);
    }
    return out;
  } catch {
    return null;
  }
}

function collectGeojsonLonLats(geojson) {
  const pts = [];
  const visitCoords = (coords) => {
    if (!Array.isArray(coords) || coords.length === 0) return;
    if (typeof coords[0] === 'number') {
      pts.push([coords[0], coords[1]]);
    } else {
      for (const child of coords) visitCoords(child);
    }
  };
  if (geojson?.type === 'FeatureCollection') {
    for (const f of geojson.features ?? []) visitCoords(f.geometry?.coordinates);
  } else if (geojson?.type === 'Feature') {
    visitCoords(geojson.geometry?.coordinates);
  } else if (geojson?.coordinates) {
    visitCoords(geojson.coordinates);
  }
  return pts;
}

const GRID_LON_MIN = 120;
const GRID_LON_MAX = 155;
const GRID_LAT_MIN = 20;
const GRID_LAT_MAX = 47;
const GRID_COLS = GRID_LON_MAX - GRID_LON_MIN + 1;
const GRID_ROWS = GRID_LAT_MAX - GRID_LAT_MIN + 1;

/**
 * Builds synchronous `{ project, unproject }` callbacks for `createScene` by batch-projecting
 * all coastline vertices, view bounds, labels, and a 1-degree Japan grid in a single Atlas call.
 */
export async function buildAtlasProjector(crsRow, geojson, extraLonLats = []) {
  const uniqueMap = new Map();
  const uniqueList = [];
  const addPoint = ([lon, lat]) => {
    const key = `${lon},${lat}`;
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, uniqueList.length);
      uniqueList.push([lon, lat]);
    }
  };

  for (const pt of collectGeojsonLonLats(geojson)) addPoint(pt);
  for (const pt of extraLonLats) addPoint(pt);

  const gridStart = uniqueList.length;
  for (let r = 0; r < GRID_ROWS; r += 1) {
    const lat = GRID_LAT_MIN + r;
    for (let c = 0; c < GRID_COLS; c += 1) {
      const lon = GRID_LON_MIN + c;
      uniqueList.push([lon, lat]);
    }
  }

  const projected = await projectBatch(crsRow, uniqueList);
  if (projected === null) {
    throw new Error(`Atlas could not project points for ${crsRow?.id ?? 'unknown CRS'}`);
  }

  const cache = new Map();
  for (let i = 0; i < gridStart; i += 1) {
    const [lon, lat] = uniqueList[i];
    cache.set(`${lon},${lat}`, projected[i]);
  }

  const grid = new Array(GRID_ROWS * GRID_COLS);
  for (let k = 0; k < GRID_ROWS * GRID_COLS; k += 1) {
    grid[k] = projected[gridStart + k];
  }

  const gridAt = (c, r) => grid[r * GRID_COLS + c];

  const evalCell = (c, r, u, v) => {
    const p00 = gridAt(c, r);
    const p10 = gridAt(c + 1, r);
    const p01 = gridAt(c, r + 1);
    const p11 = gridAt(c + 1, r + 1);
    const w00 = (1 - u) * (1 - v);
    const w10 = u * (1 - v);
    const w01 = (1 - u) * v;
    const w11 = u * v;
    return [
      w00 * p00[0] + w10 * p10[0] + w01 * p01[0] + w11 * p11[0],
      w00 * p00[1] + w10 * p10[1] + w01 * p01[1] + w11 * p11[1],
    ];
  };

  function project([lon, lat]) {
    const hit = cache.get(`${lon},${lat}`);
    if (hit !== undefined) return hit;
    const clampedLon = Math.min(Math.max(lon, GRID_LON_MIN), GRID_LON_MAX - 1e-9);
    const clampedLat = Math.min(Math.max(lat, GRID_LAT_MIN), GRID_LAT_MAX - 1e-9);
    const c = Math.min(GRID_COLS - 2, Math.max(0, Math.floor(clampedLon - GRID_LON_MIN)));
    const r = Math.min(GRID_ROWS - 2, Math.max(0, Math.floor(clampedLat - GRID_LAT_MIN)));
    return evalCell(c, r, clampedLon - (GRID_LON_MIN + c), clampedLat - (GRID_LAT_MIN + r));
  }

  function unproject([x, y]) {
    let bestC = 0;
    let bestR = 0;
    let bestDist = Infinity;
    for (let r = 0; r < GRID_ROWS - 1; r += 1) {
      for (let c = 0; c < GRID_COLS - 1; c += 1) {
        const mid = evalCell(c, r, 0.5, 0.5);
        const d = (mid[0] - x) ** 2 + (mid[1] - y) ** 2;
        if (d < bestDist) {
          bestDist = d;
          bestC = c;
          bestR = r;
        }
      }
    }
    let u = 0.5;
    let v = 0.5;
    for (let iter = 0; iter < 6; iter += 1) {
      const [fx, fy] = evalCell(bestC, bestR, u, v);
      const ex = x - fx;
      const ey = y - fy;
      if (Math.hypot(ex, ey) < 1e-6) break;
      const p00 = gridAt(bestC, bestR);
      const p10 = gridAt(bestC + 1, bestR);
      const p01 = gridAt(bestC, bestR + 1);
      const p11 = gridAt(bestC + 1, bestR + 1);
      const dxdu = (1 - v) * (p10[0] - p00[0]) + v * (p11[0] - p01[0]);
      const dxdv = (1 - u) * (p01[0] - p00[0]) + u * (p11[0] - p10[0]);
      const dydu = (1 - v) * (p10[1] - p00[1]) + v * (p11[1] - p01[1]);
      const dydv = (1 - u) * (p01[1] - p00[1]) + u * (p11[1] - p10[1]);
      const det = dxdu * dydv - dxdv * dydu;
      if (Math.abs(det) < 1e-12) break;
      u += (dydv * ex - dxdv * ey) / det;
      v += (-dydu * ex + dxdu * ey) / det;
    }
    return [GRID_LON_MIN + bestC + u, GRID_LAT_MIN + bestR + v];
  }

  return { project, unproject };
}
