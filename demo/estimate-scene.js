/**
 * Pure calculation layer for the Teiresias demo.
 *
 * Calls `estimateCrs` from `src/index.ts`, computes tie indicators and discrimination,
 * and reprojects panel ② coastline pixels onto panel ① via:
 *   panel ② pixel -> candidate world file -> candidate CRS coords -> Atlas inverse lon/lat -> question CRS coords.
 */
import { estimateCrs } from '../src/index.ts';
import { applyAffine, worldFileFlipY, worldFileToAffine } from './scene-kit.js';

/** Display threshold below which candidate discrimination is considered collapsed. */
export const COLLAPSE_THRESHOLD = 1.01;

/** Matches Teiresias's `TIE_EPSILON_FACTOR` in `src/estimate-crs.ts`. */
const TIE_EPSILON_FACTOR = 1024;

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
 * Computes `rms[compared] / rms[1st]`, skipping leading entries that share 1st's `proj4` definition.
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
  const ratio = top1Rms === 0 ? Infinity : top2Rms / top1Rms;
  return {
    ratio,
    top1Rms,
    top2Rms,
    collapsed: ratio < COLLAPSE_THRESHOLD,
    against: identityOf(compared) ?? null,
  };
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

  return {
    status: result.status,
    ranked,
    selected: result.selected,
    warnings: result.warnings,
    untransformableIds: result.untransformableIds,
    failure: result.failure ?? null,
    discrimination: discriminationOf(result.ranked, proj4ById),
    effectivePixels,
    questionCrsId,
  };
}

/**
 * Reprojects panel ② polylines and GCP pixels through a candidate CRS back into the question CRS:
 *   1. pixel -> candidate world file -> candidate CRS coordinates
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
