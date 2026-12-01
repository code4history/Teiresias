/**
 * 4 つのプリセット（demo/presets.js）が実 Atlas engine で期待どおりの順位・識別力・単位を出すことを固定する。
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
import { fitCandidateSimilarity, reprojectOverlayChain, runScene } from '../demo/estimate-scene.js';
import { PRESETS, findPreset } from '../demo/presets.js';
import { createScene } from '../demo/scene.js';
import { FRAME_DEFAULT, IMAGE_SIZE } from '../demo/scenes.js';

import { REAL_ENGINE_TEST_TIMEOUT_MS } from './fixtures/timeouts.js';

vi.setConfig({ testTimeout: REAL_ENGINE_TEST_TIMEOUT_MS });

const testsDir = dirname(fileURLToPath(import.meta.url));
const coastline = JSON.parse(
  readFileSync(join(testsDir, '..', 'demo', 'data', 'japan-land.geojson'), 'utf8'),
);

async function runPreset(key: string) {
  const preset = findPreset(key);
  if (!preset) throw new Error(`プリセット ${key} が無い`);
  const candidates = (await loadCandidates(
    preset.candidateMode,
    preset.centerLonLat,
  )) as Array<Record<string, any>>;
  const qRow = candidates.find((c) => c.id === preset.questionCrsId);
  if (!qRow) throw new Error(`候補に ${preset.questionCrsId} が無い`);

  const extraLonLats: Array<readonly [number, number]> = [
    [preset.viewLonLat.west, preset.viewLonLat.south],
    [preset.viewLonLat.west, preset.viewLonLat.north],
    [preset.viewLonLat.east, preset.viewLonLat.south],
    [preset.viewLonLat.east, preset.viewLonLat.north],
    preset.centerLonLat,
  ];
  const projector = await buildAtlasProjector(qRow, coastline, extraLonLats);
  const mpu = qRow.unit?.metresPerUnit ?? 1;
  const scene = createScene({
    image: IMAGE_SIZE,
    project: projector.project,
    unproject: projector.unproject,
    coastline,
    initialViewLonLat: preset.viewLonLat,
    frame: {
      centerLonLat: [...preset.centerLonLat],
      width: FRAME_DEFAULT.widthMetres / mpu,
      height: FRAME_DEFAULT.heightMetres / mpu,
      rotation: (FRAME_DEFAULT.rotationDeg * Math.PI) / 180,
      shear: (preset.shearDeg * Math.PI) / 180,
    },
  });
  scene.setGcps([...preset.points]);

  const st = scene.getState();
  const geoLonLats = await unprojectBatch(
    qRow,
    st.gcps.map((g: { geo: [number, number] }) => g.geo),
  );
  if (!geoLonLats) throw new Error('逆変換に失敗');

  const result = await runScene({
    pixels: st.gcps.map((g: { p: [number, number] }) => g.p),
    geoPoints: geoLonLats,
    yUp: preset.yUp,
    chirality: preset.chirality,
    candidates,
    transformer: makeTransformer(candidates as never),
    questionCrsId: preset.questionCrsId,
  });

  return { preset, candidates, qRow, scene, result };
}

describe('デモのプリセット（実 Atlas engine）', () => {
  it('必須 4 プリセットが存在し、それぞれ異なる狙いを持つ', () => {
    expect(PRESETS.map((p) => p.key)).toEqual([
      'kyoto',
      'tokyo',
      'historical-grid',
      'unnormalized',
    ]);
  });

  it('kyoto: VI 系の同着組（★）が 1 位で、高い識別力を持つ', async () => {
    const { result } = await runPreset('kyoto');
    const topIds = result.ranked.filter((r) => r.rank === 1).map((r) => r.id).sort();
    expect(topIds).toEqual(['EPSG:2448', 'EPSG:6674', 'ESRI:112206']);
    expect(result.ranked.filter((r) => r.rank === 1).every((r) => r.isSameDefinition)).toBe(true);
    expect(result.discrimination.collapsed).toBe(false);
    expect(result.discrimination.ratio as number).toBeGreaterThan(1e6);
  });

  it('tokyo: IX 系の同着組（★）が 1 位で、京都の組と重ならない', async () => {
    const { result } = await runPreset('tokyo');
    const topIds = result.ranked.filter((r) => r.rank === 1).map((r) => r.id).sort();
    expect(topIds).toContain('EPSG:6677');
    expect(topIds).not.toContain('EPSG:6674');
    expect(result.ranked.filter((r) => r.rank === 1).every((r) => r.isSameDefinition)).toBe(true);
    expect(result.discrimination.collapsed).toBe(false);
  });

  it('historical-grid: 戦前の市街図（B 帯）が yard 単位で 1 位になり、変換不能にならない', async () => {
    const { qRow, scene, result } = await runPreset('historical-grid');
    expect(result.ranked[0].id).toBe('UTJCP:ZONE-B');
    expect(result.ranked[0].isQuestion).toBe(true);
    expect(result.ranked[0].unit.name).toBe('yard (Japan City Plans)');
    expect(result.discrimination.collapsed).toBe(false);
    expect(result.untransformableIds.filter((id) => id.startsWith('UTJCP:'))).toEqual([]);

    const st = scene.getState();
    const chain = await reprojectOverlayChain({
      pixelPolylines: scene.getPixelPolylines(),
      gcpPixels: st.gcps.map((g: { p: [number, number] }) => g.p),
      candidateWorldFile: result.selected!.worldFile,
      candidateRow: qRow,
      questionRow: qRow,
      yUp: false,
      unprojectBatch,
      projectBatch,
    });
    const maxErrM = Math.max(
      ...chain.gcpGeo!.map(
        (pt: [number, number], i: number) =>
          Math.hypot(pt[0] - st.gcps[i].geo[0], pt[1] - st.gcps[i].geo[1]) * qRow.unit.metresPerUnit,
      ),
    );
    expect(maxErrM).toBeLessThan(0.02);
  });

  it('unnormalized: 正規化なし（画素の y は下向き）では真値（VI 系）が 1 位から落ち、識別力が潰れる', async () => {
    const { result } = await runPreset('unnormalized');
    expect(result.discrimination.collapsed).toBe(true);
    expect(result.discrimination.ratio as number).toBeLessThan(1.5);
    expect(result.ranked[0].isSameDefinition).toBe(false);
    expect(result.ranked.some((r) => r.isSameDefinition && r.rank > 1)).toBe(true);
  });
});
