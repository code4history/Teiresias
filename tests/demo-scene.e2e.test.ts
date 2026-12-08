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
  clipSegmentToBoard,
  computeFixedMagnification,
  discriminationOf,
  fitCandidateSimilarity,
  fitSimilarity,
  fitSimilarityWithChirality,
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
  worldFileToAffine,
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
  shearDeg?: number;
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
      shear: ((options.shearDeg ?? 0) * Math.PI) / 180,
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
  return { ctx, scene, result, geoLonLats };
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
    const geoLonLats = await unprojectBatch(ctx.qRow, st.gcps.map((g: { geo: [number, number] }) => g.geo));
    const lowSim = await fitCandidateSimilarity({
      effectivePixels: result.effectivePixels,
      geoLonLats: geoLonLats!,
      candidateId: lowId,
      transformer: ctx.transformer,
      chirality: 'normalize',
    });
    const lowChain = await reprojectOverlayChain({
      pixelPolylines: clipLines,
      gcpPixels,
      candidateWorldFile: lowSim!.worldFile,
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
  it('候補が 1 件以下なら null、0 score 除算は Infinity、閾値前後で collapsed が切り替わる', () => {
    expect(discriminationOf([])).toMatchObject({ ratio: null, collapsed: null });
    expect(discriminationOf([{ score: 1, rmsMeters: 1 }])).toMatchObject({ ratio: null, collapsed: null });
    expect(discriminationOf([{ score: 0, rmsMeters: 0 }, { score: 3, rmsMeters: 3 }])).toMatchObject({
      ratio: Infinity,
      collapsed: false,
    });
    expect(discriminationOf([{ score: 1 }, { score: COLLAPSE_THRESHOLD - 1e-6 }]).collapsed).toBe(true);
    expect(discriminationOf([{ score: 1 }, { score: COLLAPSE_THRESHOLD + 1e-6 }]).collapsed).toBe(false);
  });
});

describe('赤線の相似モデルと表の RMS の一致（実 Atlas engine）', () => {
  it('正規化あり・正規化なし・シアー 5° の各場面で、全行の赤線相似の GCP 残差 RMS が表の rmsMeters と一致する', async () => {
    const scenarios = [
      { label: '正規化あり', chirality: 'normalize' as const, shearDeg: 0 },
      { label: '正規化なし', chirality: 'direct-only' as const, shearDeg: 0 },
      { label: 'シアー 5°', chirality: 'normalize' as const, shearDeg: 5 },
    ];

    for (const scenario of scenarios) {
      const { ctx, scene, result, geoLonLats } = await runForScene({
        questionCrsId: 'EPSG:6674',
        chirality: scenario.chirality,
        shearDeg: scenario.shearDeg,
      });
      const st = scene.getState();

      for (const row of result.ranked) {
        const sim = await fitCandidateSimilarity({
          effectivePixels: result.effectivePixels,
          geoLonLats,
          candidateId: row.id,
          transformer: ctx.transformer,
          chirality: scenario.chirality,
        });
        expect(sim, `${scenario.label} / ${row.id}`).not.toBeNull();

        // 赤線と同じ相似モデルから求めた候補座標での GCP 残差 RMS が表の rmsMeters と一致（相対 1e-6 以内）
        const transformed = await ctx.transformer(row.id, geoLonLats, {
          kind: 'lonlat_deg',
          axisOrder: 'lon-lat',
        });
        const mpu = row.unit?.metresPerUnit ?? 1;
        const pts = (Array.isArray(transformed) ? transformed : transformed.points) as Array<[number, number]>;
        const toCand = worldFileToAffine(sim!.worldFile);
        let sseMetres = 0;
        for (let i = 0; i < st.gcps.length; i += 1) {
          const pred = applyAffine(toCand, result.effectivePixels[i]);
          const dx = (pred[0] - pts[i][0]) * mpu;
          const dy = (pred[1] - pts[i][1]) * mpu;
          sseMetres += dx * dx + dy * dy;
        }
        const simRmsMetres = Math.sqrt(sseMetres / st.gcps.length);
        const relDiff = Math.abs(simRmsMetres - row.rmsMeters) / Math.max(row.rmsMeters, 1e-12);
        expect(relDiff, `${scenario.label} / ${row.id}`).toBeLessThan(1e-6);
      }

      // 出題 CRS 本人に対する 3 段階再投影（pixel -> candidate worldFile -> lon/lat -> question CRS）でも一致する
      const questionRow = result.ranked.find((r) => r.isQuestion)!;
      const qSim = await fitCandidateSimilarity({
        effectivePixels: result.effectivePixels,
        geoLonLats,
        candidateId: questionRow.id,
        transformer: ctx.transformer,
        chirality: scenario.chirality,
      });
      const qChain = await reprojectOverlayChain({
        pixelPolylines: [],
        gcpPixels: st.gcps.map((g: { p: [number, number] }) => g.p),
        candidateWorldFile: qSim!.worldFile,
        candidateRow: ctx.qRow,
        questionRow: ctx.qRow,
        yUp: false,
        unprojectBatch,
        projectBatch,
      });
      const qRms = Math.sqrt(
        qChain.gcpGeo!.reduce(
          (acc: number, pt: [number, number], i: number) =>
            acc + (pt[0] - st.gcps[i].geo[0]) ** 2 + (pt[1] - st.gcps[i].geo[1]) ** 2,
          0,
        ) / st.gcps.length,
      );
      expect(Math.abs(qRms - questionRow.rmsMeters), `${scenario.label} / reprojectOverlayChain`).toBeLessThanOrEqual(
        Math.max(1e-6, questionRow.rmsMeters * 1e-6),
      );
    }
  });
});

describe('相似当てはめ・倍率固定・矢印クリップの単体動作', () => {
  it('fitSimilarityWithChirality は direct-only で反転を吸収せず、normalize で反転を吸収する', () => {
    const pairs = [
      { pixel: [0, 0], geo: [1000, 2000] },
      { pixel: [200, 0], geo: [3000, 2000] },
      { pixel: [200, 100], geo: [3000, 1000] },
      { pixel: [0, 100], geo: [1000, 1000] },
    ];
    const direct = fitSimilarityWithChirality(pairs, 'direct-only')!;
    expect(direct.rmsMeters).toBeGreaterThan(100);

    const normalized = fitSimilarityWithChirality(pairs, 'normalize')!;
    expect(normalized.rmsMeters).toBeLessThan(1e-9);
    expect(normalized.worldFile.yScale).toBeCloseTo(-10, 9);
  });

  it('fitSimilarity は点数が 2 未満または同一点のとき null を返す', () => {
    expect(fitSimilarity([{ pixel: [0, 0], geo: [0, 0] }])).toBeNull();
    expect(
      fitSimilarity([
        { pixel: [10, 10], geo: [0, 0] },
        { pixel: [10, 10], geo: [100, 100] },
      ]),
    ).toBeNull();
  });

  it('computeFixedMagnification は 1 位以外の最大残差が 60 px になる倍率を返し、最小 1 に丸める', () => {
    const ranked = [
      { rank: 1, rmsMeters: 0 },
      { rank: 2, rmsMeters: 10 },
      { rank: 3, rmsMeters: 300 },
    ];
    expect(computeFixedMagnification(ranked, 0.002)).toBe(100);
    expect(computeFixedMagnification([{ rank: 1, rmsMeters: 50000 }], 0.002)).toBe(1);
    expect(computeFixedMagnification([{ rank: 1, rmsMeters: 0 }], 0.002)).toBe(0);
  });

  it('clipSegmentToBoard は板からはみ出す矢印を板の端で止める', () => {
    const clipped = clipSegmentToBoard([100, 100], [1000, 100], 500, 400, 4);
    expect(clipped).toEqual([
      [100, 100],
      [496, 100],
    ]);
    expect(clipSegmentToBoard([600, 100], [800, 100], 500, 400, 4)).toBeNull();
  });

  it('1 位の score が 0 のとき discriminationOf は ratio = Infinity を返す', () => {
    expect(
      discriminationOf([
        { score: 0, rmsMeters: 0 },
        { score: 0.5, rmsMeters: 0.5 },
      ]),
    ).toMatchObject({ ratio: Infinity, collapsed: false });
  });

  it('score が null または非有限なら比と判定を出さない', () => {
    for (const bad of [null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(discriminationOf([{ score: 1 }, { score: bad }])).toMatchObject({ ratio: null, collapsed: null });
      expect(discriminationOf([{ score: bad }, { score: 1 }])).toMatchObject({ ratio: null, collapsed: null });
    }
  });

  it('比べた相手の score が 0 なら比は 0', () => {
    expect(discriminationOf([{ score: 1 }, { score: 0 }])).toMatchObject({ ratio: 0, collapsed: true });
  });
});
