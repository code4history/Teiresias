/**
 * Pure calculation layer for the Teiresias demo.
 *
 * Calls `estimateCrs` from `src/index.ts`, computes tie indicators, discrimination and setup recommendations,
 * fits the 4-parameter similarity transform used for ranking (matching Daedalus/Teiresias),
 * and reprojects panel ② coastline pixels onto panel ① via:
 *   panel ② pixel -> candidate similarity world file -> candidate CRS coords -> Atlas inverse lon/lat -> question CRS coords.
 */
import { estimateCrs, recommendTransformSetup } from '../src/index.ts';
import { applyAffine, worldFileFlipY, worldFileToAffine } from './scene-kit.js';

/** Display threshold below which candidate discrimination is considered collapsed. */
export const COLLAPSE_THRESHOLD = 1.5;

/** Target screen length (px) for the longest residual arrow among non-top-1 candidates. */
export const ARROW_FIXED_TARGET_PX = 60;

/** Residuals smaller than this (metres) do not trigger arrow magnification. */
const ARROW_NOISE_METRES = 1e-6;

/** Matches `TIE_EPSILON_FACTOR` (64) in `src/estimate-crs.ts`. */
const TIE_EPSILON_FACTOR = 64;

export function areScoresTied(a, b) {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return Math.abs(a - b) <= TIE_EPSILON_FACTOR * Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b));
}

/** Flips pixel y to y-up when `yUp` is true; otherwise keeps image y-down pixels as-is. */
export function applyYUp(pixels, yUp) {
  return pixels.map(([x, y]) => (yUp ? [x, -y] : [x, y]));
}

export function toGcpPairs(pixels, geoPoints) {
  if (pixels.length !== geoPoints.length) {
    throw new Error('toGcpPairs: pixel and geo point counts differ');
  }
  return pixels.map((pixel, index) => ({
    pixel: [pixel[0], pixel[1]],
    geo: [geoPoints[index][0], geoPoints[index][1]],
  }));
}

function identityOf(entry) {
  if (entry?.id !== undefined) return entry.id;
  if (entry?.authority === undefined || entry?.code === undefined) return undefined;
  return `${entry.authority}:${entry.code}`;
}

function definitionOf(entry, proj4ById) {
  if (!(proj4ById instanceof Map)) return null;
  const proj4 = proj4ById.get(identityOf(entry));
  return typeof proj4 === 'string' ? proj4 : null;
}

/**
 * Computes `score[compared] / score[1st]`, skipping leading entries that share 1st's `proj4` definition.
 */
export function discriminationOf(ranked, proj4ById) {
  if (!Array.isArray(ranked) || ranked.length < 2) {
    return {
      ratio: null,
      top1Rms: ranked?.[0]?.rmsMeters ?? null,
      top2Rms: null,
      collapsed: null,
      against: null,
    };
  }

  const top1Rms = ranked[0].rmsMeters;
  let compared = ranked[1];
  if (proj4ById instanceof Map) {
    const topDefinition = definitionOf(ranked[0], proj4ById);
    const different = ranked.slice(1).find((entry) => {
      const definition = definitionOf(entry, proj4ById);
      return topDefinition === null || definition === null || definition !== topDefinition;
    });
    if (different === undefined) {
      return {
        ratio: null,
        top1Rms,
        top2Rms: null,
        collapsed: null,
        against: null,
      };
    }
    compared = different;
  }

  const top2Rms = compared.rmsMeters;
  const top1Score = ranked[0].score;
  const comparedScore = compared.score;
  const ratio =
    typeof top1Score !== 'number' || !Number.isFinite(top1Score) ||
    typeof comparedScore !== 'number' || !Number.isFinite(comparedScore)
      ? null
      : top1Score === 0
        ? Infinity
        : comparedScore / top1Score;
  return {
    ratio,
    top1Rms,
    top2Rms,
    collapsed: ratio === null ? null : ratio < COLLAPSE_THRESHOLD,
    against: identityOf(compared) ?? null,
  };
}

/**
 * Fits a 4-parameter Helmert similarity transform (`pixel -> geo metres`) using the exact
 * closed-form least squares formula from Daedalus `src/fitting/similarity.ts`.
 */
export function fitSimilarity(gcps) {
  const n = gcps?.length ?? 0;
  if (n < 2) return null;

  let sumU = 0;
  let sumV = 0;
  let sumX = 0;
  let sumY = 0;
  let sumGeoSq = 0;
  for (let i = 0; i < n; i += 1) {
    const { pixel, geo } = gcps[i];
    if (
      !Number.isFinite(pixel[0]) ||
      !Number.isFinite(pixel[1]) ||
      !Number.isFinite(geo[0]) ||
      !Number.isFinite(geo[1])
    ) {
      return null;
    }
    sumU += pixel[0];
    sumV += pixel[1];
    sumX += geo[0];
    sumY += geo[1];
    sumGeoSq += geo[0] * geo[0] + geo[1] * geo[1];
  }

  const uBar = sumU / n;
  const vBar = sumV / n;
  const xBar = sumX / n;
  const yBar = sumY / n;

  let D = 0;
  let sumUPrimeXPrime = 0;
  let sumVPrimeYPrime = 0;
  let sumUPrimeYPrime = 0;
  let sumVPrimeXPrime = 0;
  for (let i = 0; i < n; i += 1) {
    const { pixel, geo } = gcps[i];
    const uPrime = pixel[0] - uBar;
    const vPrime = pixel[1] - vBar;
    const xPrime = geo[0] - xBar;
    const yPrime = geo[1] - yBar;
    D += uPrime * uPrime + vPrime * vPrime;
    sumUPrimeXPrime += uPrime * xPrime;
    sumVPrimeYPrime += vPrime * yPrime;
    sumUPrimeYPrime += uPrime * yPrime;
    sumVPrimeXPrime += vPrime * xPrime;
  }

  if (!(D > 0) || !Number.isFinite(D)) return null;

  const a = (sumUPrimeXPrime + sumVPrimeYPrime) / D;
  const b = (sumUPrimeYPrime - sumVPrimeXPrime) / D;
  const tx = xBar - a * uBar + b * vBar;
  const ty = yBar - b * uBar - a * vBar;

  const worldFile = {
    xScale: a,
    xSkew: -b,
    xOrigin: tx,
    ySkew: b,
    yScale: a,
    yOrigin: ty,
  };

  const det = worldFile.xScale * worldFile.yScale - worldFile.xSkew * worldFile.ySkew;
  if (
    !Number.isFinite(worldFile.xScale) ||
    !Number.isFinite(worldFile.xSkew) ||
    !Number.isFinite(worldFile.xOrigin) ||
    !Number.isFinite(worldFile.ySkew) ||
    !Number.isFinite(worldFile.yScale) ||
    !Number.isFinite(worldFile.yOrigin) ||
    !Number.isFinite(det) ||
    det === 0
  ) {
    return null;
  }

  let sse = 0;
  let maxResidualMetres = 0;
  for (let i = 0; i < n; i += 1) {
    const u = gcps[i].pixel[0];
    const v = gcps[i].pixel[1];
    const X = worldFile.xScale * u + worldFile.xSkew * v + worldFile.xOrigin;
    const Y = worldFile.ySkew * u + worldFile.yScale * v + worldFile.yOrigin;
    const dx = gcps[i].geo[0] - X;
    const dy = gcps[i].geo[1] - Y;
    const sq = dx * dx + dy * dy;
    sse += sq;
    const dist = Math.sqrt(sq);
    if (dist > maxResidualMetres) maxResidualMetres = dist;
  }

  const rmsMeters = Math.sqrt(sse / n);
  if (!Number.isFinite(rmsMeters)) return null;

  return { worldFile, sse, rmsMeters, maxResidualMetres, sumGeoSq };
}

/**
 * Applies `chirality` (`'normalize'` vs `'direct-only'`) to `fitSimilarity`, matching
 * `prefersFlip` / `unflipFit` in `src/estimate-crs.ts`.
 */
export function fitSimilarityWithChirality(gcpMetrePairs, chirality = 'normalize') {
  const direct = fitSimilarity(gcpMetrePairs);
  if (chirality !== 'normalize') {
    return direct;
  }
  const flipPairs = gcpMetrePairs.map((pair) => ({
    pixel: [pair.pixel[0], -pair.pixel[1]],
    geo: pair.geo,
  }));
  const flip = fitSimilarity(flipPairs);
  if (flip === null) return direct;
  if (direct === null) {
    return {
      ...flip,
      worldFile: {
        ...flip.worldFile,
        xSkew: 0 - flip.worldFile.xSkew,
        yScale: 0 - flip.worldFile.yScale,
      },
    };
  }
  const tolerance = 1024 * Number.EPSILON * Number.EPSILON * direct.sumGeoSq;
  if (Math.abs(direct.sse - flip.sse) > tolerance && flip.sse < direct.sse) {
    return {
      ...flip,
      worldFile: {
        ...flip.worldFile,
        xSkew: 0 - flip.worldFile.xSkew,
        yScale: 0 - flip.worldFile.yScale,
      },
    };
  }
  return direct;
}

/**
 * Fits the ranking similarity world file (in the candidate CRS's linear unit) for one candidate.
 */
export async function fitCandidateSimilarity({
  effectivePixels,
  geoLonLats,
  candidateId,
  transformer,
  chirality = 'normalize',
}) {
  if (!transformer || !candidateId || !Array.isArray(effectivePixels) || effectivePixels.length < 2) {
    return null;
  }
  const transformed = await transformer(candidateId, geoLonLats, {
    kind: 'lonlat_deg',
    axisOrder: 'lon-lat',
  });
  if (!transformed) return null;

  let rawPoints;
  let metresPerUnit = 1;
  if (Array.isArray(transformed)) {
    rawPoints = transformed;
  } else if (
    Array.isArray(transformed.points) &&
    typeof transformed.unit?.metresPerUnit === 'number' &&
    transformed.unit.metresPerUnit > 0
  ) {
    rawPoints = transformed.points;
    metresPerUnit = transformed.unit.metresPerUnit;
  } else {
    return null;
  }
  if (rawPoints.length !== effectivePixels.length) return null;

  const gcpMetrePairs = effectivePixels.map((pixel, index) => ({
    pixel: [pixel[0], pixel[1]],
    geo: [rawPoints[index][0] * metresPerUnit, rawPoints[index][1] * metresPerUnit],
  }));
  const fit = fitSimilarityWithChirality(gcpMetrePairs, chirality);
  if (!fit) return null;

  const wf = fit.worldFile;
  return {
    worldFile: {
      xScale: wf.xScale / metresPerUnit,
      xSkew: wf.xSkew / metresPerUnit,
      xOrigin: wf.xOrigin / metresPerUnit,
      ySkew: wf.ySkew / metresPerUnit,
      yScale: wf.yScale / metresPerUnit,
      yOrigin: wf.yOrigin / metresPerUnit,
    },
    rmsMeters: fit.rmsMeters,
    maxResidualMetres: fit.maxResidualMetres,
  };
}

/**
 * Computes a fixed arrow magnification for a problem so the largest residual among non-top-1
 * candidates is roughly `ARROW_FIXED_TARGET_PX` screen pixels. Never shrinks below 1 when non-zero.
 */
export function computeFixedMagnification(ranked, boardPxPerMetre, targetPx = ARROW_FIXED_TARGET_PX) {
  if (!Array.isArray(ranked) || ranked.length === 0) return 0;
  const nonTop1 = ranked.filter((r) => r.rank > 1 && Number.isFinite(r.rmsMeters));
  const pool = nonTop1.length > 0 ? nonTop1 : ranked;
  let maxRms = 0;
  for (const entry of pool) {
    if (Number.isFinite(entry.rmsMeters) && entry.rmsMeters > maxRms) {
      maxRms = entry.rmsMeters;
    }
  }
  if (!(maxRms >= ARROW_NOISE_METRES)) return 0;
  if (!(boardPxPerMetre > 0)) return 1;
  const k = targetPx / (maxRms * boardPxPerMetre);
  return k < 1 ? 1 : Math.round(k);
}

/**
 * Clips a screen-space segment `[fromScreen, toScreen]` to `[pad, width - pad] x [pad, height - pad]`
 * so excessively long residual arrows terminate with their head at the board edge.
 * Returns `null` when the entire segment lies outside the rectangle.
 */
export function clipSegmentToBoard(fromScreen, toScreen, width, height, pad = 4) {
  if (!(width > 2 * pad) || !(height > 2 * pad)) {
    return [fromScreen, toScreen];
  }
  const xmin = pad;
  const xmax = width - pad;
  const ymin = pad;
  const ymax = height - pad;
  const fx = fromScreen[0];
  const fy = fromScreen[1];
  const dx = toScreen[0] - fx;
  const dy = toScreen[1] - fy;

  let uStart = 0;
  let uEnd = 1;
  const checks = [
    [-dx, fx - xmin],
    [dx, xmax - fx],
    [-dy, fy - ymin],
    [dy, ymax - fy],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > uEnd) return null;
        if (r > uStart) uStart = r;
      } else {
        if (r < uStart) return null;
        if (r < uEnd) uEnd = r;
      }
    }
  }
  return [
    [fx + uStart * dx, fy + uStart * dy],
    [fx + uEnd * dx, fy + uEnd * dy],
  ];
}

/**
 * Estimates CRS rankings and annotates competition ranks, ties, and question-definition matches.
 */
export async function runScene({
  pixels,
  geoPoints,
  yUp = false,
  chirality = 'normalize',
  candidates,
  transformer,
  options,
  questionCrsId = 'EPSG:6674',
}) {
  const effectivePixels = applyYUp(pixels, yUp);
  const gcpPairs = toGcpPairs(effectivePixels, geoPoints);
  const result = await estimateCrs(gcpPairs, candidates, {
    transformer,
    chirality,
    ...(options ?? {}),
  });

  const proj4ById = new Map();
  for (const row of candidates ?? []) {
    if (row && typeof row.id === 'string' && typeof row.proj4 === 'string') {
      proj4ById.set(row.id, row.proj4);
    }
  }
  const questionDefinition = proj4ById.get(questionCrsId) ?? null;

  // Group tied entries to assign competition ranks (1, 1, 1, 4...) and tie badges.
  const groups = [];
  for (const entry of result.ranked) {
    const prevGroup = groups[groups.length - 1];
    if (prevGroup && areScoresTied(prevGroup[prevGroup.length - 1].score, entry.score)) {
      prevGroup.push(entry);
    } else {
      groups.push([entry]);
    }
  }

  const ranked = [];
  let cursor = 1;
  for (const group of groups) {
    const groupRank = cursor;
    const isTied = group.length > 1;
    for (const entry of group) {
      const id = `${entry.authority}:${entry.code}`;
      const definition = proj4ById.get(id) ?? null;
      const isQuestion = id === questionCrsId;
      const isSameDefinition =
        isQuestion ||
        (definition !== null && questionDefinition !== null && definition === questionDefinition);
      ranked.push({
        rank: groupRank,
        isTied,
        id,
        authority: entry.authority,
        code: entry.code,
        score: entry.score,
        rmsMeters: entry.rmsMeters,
        unit: entry.unit,
        isQuestion,
        isSameDefinition,
      });
    }
    cursor += group.length;
  }

  const baseDisc = discriminationOf(result.ranked, proj4ById);
  const hasQuestionInRanked = ranked.some((r) => r.isSameDefinition);
  const top1HasQuestion = ranked.some((r) => r.rank === 1 && r.isSameDefinition);
  const collapsed =
    baseDisc.ratio === null && !hasQuestionInRanked
      ? null
      : baseDisc.collapsed === true || (hasQuestionInRanked && !top1HasQuestion);

  return {
    status: result.status,
    ranked,
    selected: result.selected,
    warnings: result.warnings,
    untransformableIds: result.untransformableIds,
    failure: result.failure ?? null,
    discrimination: {
      ...baseDisc,
      top1HasQuestion,
      collapsed,
    },
    recommendation: recommendTransformSetup(result),
    effectivePixels,
    questionCrsId,
  };
}

/**
 * Reprojects panel ② polylines and GCP pixels through a candidate CRS back into the question CRS:
 *   1. pixel -> candidate similarity world file -> candidate CRS coordinates
 *   2. candidate CRS coordinates -> WGS84 lon/lat (Atlas inverse)
 *   3. WGS84 lon/lat -> question CRS coordinates (Atlas forward)
 */
export async function reprojectOverlayChain({
  pixelPolylines,
  gcpPixels = [],
  candidateWorldFile,
  candidateRow,
  questionRow,
  yUp = false,
  unprojectBatch,
  projectBatch,
}) {
  if (!candidateWorldFile || !candidateRow || !questionRow) {
    return { polylines: [], gcpGeo: null };
  }

  const imageWf = yUp ? worldFileFlipY(candidateWorldFile) : candidateWorldFile;
  const toCandidate = worldFileToAffine(imageWf);

  const flatCandidate = [];
  const lineLengths = [];
  for (const line of pixelPolylines) {
    lineLengths.push(line.length);
    for (const pt of line) {
      flatCandidate.push(applyAffine(toCandidate, pt));
    }
  }
  const gcpOffset = flatCandidate.length;
  for (const pt of gcpPixels) {
    flatCandidate.push(applyAffine(toCandidate, pt));
  }

  if (flatCandidate.length === 0) {
    return { polylines: [], gcpGeo: [] };
  }

  const lonLats = await unprojectBatch(candidateRow, flatCandidate);
  if (lonLats === null) {
    return { polylines: [], gcpGeo: null };
  }
  const projected = await projectBatch(questionRow, lonLats);
  if (projected === null) {
    return { polylines: [], gcpGeo: null };
  }

  const polylines = [];
  let offset = 0;
  for (const len of lineLengths) {
    polylines.push(projected.slice(offset, offset + len));
    offset += len;
  }
  const gcpGeo = projected.slice(gcpOffset);
  return { polylines, gcpGeo };
}
