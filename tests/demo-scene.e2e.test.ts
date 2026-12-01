/**
 * 実 Atlas engine + 海岸線シーン（demo/scene.js・scene-kit.js・estimate-scene.js）の統合テスト。
 *
 * 確認項目:
 * - 枠 → 真のアフィン・区分的アフィン変形（makeWarp）・数値フォーマットの単体検証
 * - 実 Atlas engine による出題 CRS（EPSG:6674・EPSG:30166・UTJCP:ZONE-B）の順位・同着・★・単位
 * - y 上向き × 反射正規化による識別力の崩壊と回復
 * - 3 段階再投影（画素 → 候補 world file → 経緯度 → 出題 CRS）の往復精度と下位候補のずれ
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import {
  buildAtlasProjector,
  loadCandidates,
  makeTransformer,
  projectBatch,
  unprojectBatch,
} from '../demo/atlas-engine.js';
import {
  COLLAPSE_THRESHOLD,
  discriminationOf,
  reprojectOverlayChain,
  runScene,
} from '../demo/estimate-scene.js';
import { formatCoordinate, formatMeasure, formatRatio, formatUnit } from '../demo/format.js';
import {
  affineToWorldFile,
  applyAffine,
  frameToAffine,
  geojsonToPolylines,
  invertAffine,
  makeWarp,
} from '../demo/scene-kit.js';
import { createScene } from '../demo/scene.js';
import {
  BASE_GCPS,
  FRAME_DEFAULT,
  IMAGE_SIZE,
  INITIAL_VIEW_LONLAT,
  QUESTION_CRS_CHOICES,
  findQuestionCrsChoice,
} from '../demo/scenes.js';

import { REAL_ENGINE_TEST_TIMEOUT_MS } from './fixtures/timeouts.js';

vi.setConfig({ testTimeout: REAL_ENGINE_TEST_TIMEOUT_MS });

const testsDir = dirname(fileURLToPath(import.meta.url));
const coastline = JSON.parse(
  readFileSync(join(testsDir, '..', 'demo', 'data', 'japan-land.geojson'), 'utf8'),
);
const extraLonLats: Array<readonly [number, number]> = [
  [INITIAL_VIEW_LONLAT.west, INITIAL_VIEW_LONLAT.south],
  [INITIAL_VIEW_LONLAT.west, INITIAL_VIEW_LONLAT.north],
  [INITIAL_VIEW_LONLAT.east, INITIAL_VIEW_LONLAT.south],
  [INITIAL_VIEW_LONLAT.east, INITIAL_VIEW_LONLAT.north],
  FRAME_DEFAULT.centerLonLat,
];

interface BuiltContext {
  candidates: Array<Record<string, any>>;
  qRow: Record<string, any>;
  projector: {
    project: (pt: readonly [number, number]) => [number, number];
    unproject: (pt: readonly [number, number]) => [number, number];
  };
  transformer: ReturnType<typeof makeTransformer>;
}

const contextCache = new Map<string, Promise<BuiltContext>>();

function contextFor(questionCrsId: string, mode = 'catalog-custom'): Promise<BuiltContext> {
  const key = `${questionCrsId}:${mode}`;
  if (!contextCache.has(key)) {
    contextCache.set(
      key,
      (async () => {
        const choice = findQuestionCrsChoice(questionCrsId) ?? QUESTION_CRS_CHOICES[0];
        const [candidates, catalog] = await Promise.all([
          loadCandidates(mode, choice.centerLonLat),
          loadCandidates('catalog-custom', choice.centerLonLat),
        ]);
        const qRow =
          (candidates as Array<Record<string, any>>).find((c) => c.id === questionCrsId) ??
          (catalog as Array<Record<string, any>>).find((c) => c.id === questionCrsId);
        if (!qRow) throw new Error(`出題 CRS ${questionCrsId} が見つからない`);
        const projector = await buildAtlasProjector(qRow, coastline, extraLonLats);
        return {
          candidates: candidates as Array<Record<string, any>>,
          qRow,
          projector,
          transformer: makeTransformer(candidates as never),
        };
      })(),
    );
  }
  return contextCache.get(key)!;
}

async function runForScene(options: {
  questionCrsId: string;
  mode?: string;
  yUp?: boolean;
  chirality?: 'normalize' | 'direct-only';
  distortFirstGcp?: boolean;
}) {
  const ctx = await contextFor(options.questionCrsId, options.mode ?? 'catalog-custom');
  const mpu = ctx.qRow.unit?.metresPerUnit ?? 1;
  const scene = createScene({
    image: IMAGE_SIZE,
    project: ctx.projector.project,
    unproject: ctx.projector.unproject,
    coastline,
    initialViewLonLat: findQuestionCrsChoice(options.questionCrsId)?.viewLonLat ?? INITIAL_VIEW_LONLAT,
    frame: {
      centerLonLat: [...FRAME_DEFAULT.centerLonLat],
      width: FRAME_DEFAULT.widthMetres / mpu,
      height: FRAME_DEFAULT.heightMetres / mpu,
      rotation: (FRAME_DEFAULT.rotationDeg * Math.PI) / 180,
      shear: 0,
    },
  });
  scene.setGcps([...BASE_GCPS]);
  if (options.distortFirstGcp) {
    scene.moveGcp(0, [BASE_GCPS[0][0] + 60, BASE_GCPS[0][1] - 40]);
  }
  const st = scene.getState();
  const geoLonLats = await unprojectBatch(
    ctx.qRow,
    st.gcps.map((g: { geo: [number, number] }) => g.geo),
  );
  if (!geoLonLats) throw new Error('逆変換失敗');
  const pixels = st.gcps.map((g: { p: [number, number] }) => g.p);
  const result = await runScene({
    pixels,
    geoPoints: geoLonLats,
    yUp: options.yUp ?? false,
    chirality: options.chirality ?? 'normalize',
    candidates: ctx.candidates,
    transformer: ctx.transformer,
    questionCrsId: options.questionCrsId,
  });
  return { ctx, scene, result };
}

describe('枠・区分的アフィン・数値フォーマットの単体動作', () => {
  it('frameToAffine → affineToWorldFile が中心・回転・y 反転を正しく組む', () => {
    const affine = frameToAffine(
      { cx: 1000, cy: 2000, width: 6400, height: 4800, rotation: 0, shear: 0 },
      IMAGE_SIZE,
    );
    const wf = affineToWorldFile(affine);
    expect(wf.xScale).toBeCloseTo(10, 10);
    expect(wf.yScale).toBeCloseTo(-10, 10);
    expect(wf.xSkew).toBeCloseTo(0, 10);
    expect(wf.ySkew).toBeCloseTo(0, 10);

    const centerGeo = applyAffine(affine, [IMAGE_SIZE.width / 2, IMAGE_SIZE.height / 2]);
    expect(centerGeo[0]).toBeCloseTo(1000, 8);
    expect(centerGeo[1]).toBeCloseTo(2000, 8);

    const inv = invertAffine(affine);
    const roundTrip = applyAffine(inv, centerGeo);
    expect(roundTrip[0]).toBeCloseTo(IMAGE_SIZE.width / 2, 8);
    expect(roundTrip[1]).toBeCloseTo(IMAGE_SIZE.height / 2, 8);
  });

  it('makeWarp の区分的アフィンは移動 GCP を目標位置へ写し、四隅は動かさない', () => {
    const corners: Array<[number, number]> = [
      [0, 0],
      [IMAGE_SIZE.width, 0],
      [IMAGE_SIZE.width, IMAGE_SIZE.height],
      [0, IMAGE_SIZE.height],
    ];
    const warp = makeWarp(
      [...corners, [320, 240], [120, 100]],
      [...corners, [360, 210], [120, 100]],
    );
    const moved = warp.map([320, 240]);
    expect(moved[0]).toBeCloseTo(360, 6);
    expect(moved[1]).toBeCloseTo(210, 6);

    const corner = warp.map([0, 0]);
    expect(corner[0]).toBeCloseTo(0, 6);
    expect(corner[1]).toBeCloseTo(0, 6);
  });

  it('formatCoordinate / formatRatio は大きな値でも指数表記を使わない', () => {
    expect(formatCoordinate(1234567.891)).toBe('1,234,567.89');
    expect(formatRatio(672567750.4)).toBe('672,567,750');
    expect(formatMeasure(466.881)).toBe('466.88');
    expect(formatMeasure(0.5314)).toBe('0.531');
    expect(formatUnit({ name: 'metre' })).toBe('m');
    expect(formatUnit({ name: 'yard (Japan City Plans)' })).toBe('yard');
  });
});

describe('実 Atlas engine での推定順位と 3 段階再投影', () => {
  it('出題 EPSG:6674: VI 系の同値組が 1 位同着（★）・識別力 1e6 超', async () => {
    const { result } = await runForScene({ questionCrsId: 'EPSG:6674' });
    const sameDef = result.ranked.filter((r) => r.isSameDefinition);
    expect(sameDef.map((r) => r.id).sort()).toEqual(['EPSG:2448', 'EPSG:6674', 'ESRI:112206']);
    expect(sameDef.every((r) => r.rank === 1 && r.isTied)).toBe(true);
    expect(result.discrimination.collapsed).toBe(false);
    expect(result.discrimination.ratio as number).toBeGreaterThan(1e6);
    expect(result.untransformableIds.filter((id) => id.startsWith('UTJCP:'))).toEqual([]);
  });

  it('出題 EPSG:30166（旧日本測地系 VI 系）: EPSG:30166 が単独 1 位・EPSG:6674 は下位', async () => {
    const { result } = await runForScene({ questionCrsId: 'EPSG:30166' });
    expect(result.ranked[0].id).toBe('EPSG:30166');
    expect(result.ranked[0].isSameDefinition).toBe(true);
    expect(result.ranked[0].rmsMeters).toBeLessThan(1e-6);
    const jgd = result.ranked.find((r) => r.id === 'EPSG:6674');
    expect(jgd).toBeDefined();
    expect(jgd!.rank).toBeGreaterThan(1);
    expect(jgd!.rmsMeters).toBeGreaterThan(0.1);
  });

  it('出題 UTJCP:ZONE-B（歴史グリッド B 帯）: 1 位が UTJCP:ZONE-B・単位は yard', async () => {
    const { result } = await runForScene({ questionCrsId: 'UTJCP:ZONE-B' });
    expect(result.ranked[0].id).toBe('UTJCP:ZONE-B');
    expect(result.ranked[0].isQuestion).toBe(true);
    expect(result.ranked[0].unit.name).toBe('yard (Japan City Plans)');
    expect(result.ranked[0].rmsMeters).toBeLessThan(0.01);
    expect(result.discrimination.collapsed).toBe(false);
    expect(result.discrimination.ratio as number).toBeGreaterThan(1e3);
  });

  it('y の向き × 正規化の有無で識別力の崩壊と回復が再現する', async () => {
    const collapsed = await runForScene({
      questionCrsId: 'EPSG:6674',
      yUp: false,
      chirality: 'direct-only',
    });
    expect(collapsed.result.discrimination.collapsed).toBe(true);
    expect(collapsed.result.discrimination.ratio as number).toBeLessThan(COLLAPSE_THRESHOLD);
    expect(collapsed.result.ranked[0].isSameDefinition).toBe(false);

    const restored = await runForScene({
      questionCrsId: 'EPSG:6674',
      yUp: true,
      chirality: 'direct-only',
    });
    expect(restored.result.discrimination.collapsed).toBe(false);
    expect(restored.result.ranked[0].isSameDefinition).toBe(true);

    const normDown = await runForScene({
      questionCrsId: 'EPSG:6674',
      yUp: false,
      chirality: 'normalize',
    });
    const normUp = await runForScene({
      questionCrsId: 'EPSG:6674',
      yUp: true,
      chirality: 'normalize',
    });
    expect(normDown.result.ranked.map((r) => r.id)).toEqual(normUp.result.ranked.map((r) => r.id));
    expect(
      Math.sign(normDown.result.selected?.worldFile.yScale ?? 0),
    ).toBe(-Math.sign(normUp.result.selected?.worldFile.yScale ?? 0));
  });

  it('3 段階再投影（pixel → candidate worldFile → lon/lat → question CRS）: 1 位は一致し、下位は大きくずれる', async () => {
    const { ctx, scene, result } = await runForScene({ questionCrsId: 'EPSG:6674' });
    const st = scene.getState();
    const gcpPixels = st.gcps.map((g: { p: [number, number] }) => g.p);
    const clipLines = scene.getPixelPolylines();

    // 1 位候補での 3 段階再投影は元座標と 1e-5 m 以内で一致
    const rank1Row = ctx.candidates.find((c) => c.id === result.ranked[0].id)!;
    const okChain = await reprojectOverlayChain({
      pixelPolylines: clipLines,
      gcpPixels,
      candidateWorldFile: result.selected!.worldFile,
      candidateRow: rank1Row,
      questionRow: ctx.qRow,
      yUp: false,
      unprojectBatch,
      projectBatch,
    });
    expect(okChain.gcpGeo).not.toBeNull();
    const maxErrRank1 = Math.max(
      ...okChain.gcpGeo!.map((pt: [number, number], i: number) =>
        Math.hypot(pt[0] - st.gcps[i].geo[0], pt[1] - st.gcps[i].geo[1]),
      ),
    );
    expect(maxErrRank1).toBeLessThan(1e-5);

    // 下位候補 EPSG:3832 では 100 m 以上のずれが出る
    const lowId = 'EPSG:3832';
    const lowRow = ctx.candidates.find((c) => c.id === lowId)!;
    const { estimateCrs } = await import('../src/index.js');
    const geoLonLats = await unprojectBatch(ctx.qRow, st.gcps.map((g: { geo: [number, number] }) => g.geo));
    const single = await estimateCrs(
      gcpPixels.map((pixel: [number, number], i: number) => ({ pixel, geo: geoLonLats![i] })),
      [lowRow] as never,
      { transformer: ctx.transformer, chirality: 'normalize' },
    );
    const lowChain = await reprojectOverlayChain({
      pixelPolylines: clipLines,
      gcpPixels,
      candidateWorldFile: single.selected!.worldFile,
      candidateRow: lowRow,
      questionRow: ctx.qRow,
      yUp: false,
      unprojectBatch,
      projectBatch,
    });
    const maxErrLow = Math.max(
      ...lowChain.gcpGeo!.map((pt: [number, number], i: number) =>
        Math.hypot(pt[0] - st.gcps[i].geo[0], pt[1] - st.gcps[i].geo[1]),
      ),
    );
    expect(maxErrLow).toBeGreaterThan(100);
  });

  it('UTJCP:ZONE-B でも 3 段階再投影の往復差が 0.02 m 未満に収まる', async () => {
    const { ctx, scene, result } = await runForScene({ questionCrsId: 'UTJCP:ZONE-B' });
    const st = scene.getState();
    const gcpPixels = st.gcps.map((g: { p: [number, number] }) => g.p);
    const mpu = ctx.qRow.unit?.metresPerUnit ?? 1;
    const chain = await reprojectOverlayChain({
      pixelPolylines: scene.getPixelPolylines(),
      gcpPixels,
      candidateWorldFile: result.selected!.worldFile,
      candidateRow: ctx.qRow,
      questionRow: ctx.qRow,
      yUp: false,
      unprojectBatch,
      projectBatch,
    });
    const maxErrMetres = Math.max(
      ...chain.gcpGeo!.map(
        (pt: [number, number], i: number) =>
          Math.hypot(pt[0] - st.gcps[i].geo[0], pt[1] - st.gcps[i].geo[1]) * mpu,
      ),
    );
    expect(maxErrMetres).toBeLessThan(0.02);
  });

  it('GCP を動かして地図を歪ませると isDistorted() が true になり、RMS が増加する', async () => {
    const clean = await runForScene({ questionCrsId: 'EPSG:6674', distortFirstGcp: false });
    const distorted = await runForScene({ questionCrsId: 'EPSG:6674', distortFirstGcp: true });
    expect(clean.scene.isDistorted()).toBe(false);
    expect(distorted.scene.isDistorted()).toBe(true);
    expect(distorted.result.ranked[0].rmsMeters).toBeGreaterThan(clean.result.ranked[0].rmsMeters + 100);
    expect(geojsonToPolylines(coastline).length).toBeGreaterThan(0);
  });
});

describe('discriminationOf の境界', () => {
  it('候補が 1 件以下なら null、0 m 除算は Infinity、閾値前後で collapsed が切り替わる', () => {
    expect(discriminationOf([])).toMatchObject({ ratio: null, collapsed: null });
    expect(discriminationOf([{ rmsMeters: 1 }])).toMatchObject({ ratio: null, collapsed: null });
    expect(discriminationOf([{ rmsMeters: 0 }, { rmsMeters: 3 }])).toMatchObject({
      ratio: Infinity,
      collapsed: false,
    });
    expect(discriminationOf([{ rmsMeters: 1 }, { rmsMeters: COLLAPSE_THRESHOLD - 1e-6 }]).collapsed).toBe(true);
    expect(discriminationOf([{ rmsMeters: 1 }, { rmsMeters: COLLAPSE_THRESHOLD + 1e-6 }]).collapsed).toBe(false);
  });
});
