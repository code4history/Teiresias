/**
 * デモの逆変換（`unprojectBatch`）は、通信を切った PROJ の context で変換の object を作る
 * （Teiresias#31）。
 *
 * Atlas 本体は既定で PROJ の通信を切っている。デモは逆変換で proj-wasm を直接呼ぶので、
 * 同じ手順（context を作る→通信を切る→読み返す）を自分でも踏む。proj-wasm は実物を使い、
 * 作成の関数だけを包んで「どの context で作ったか・その context の通信の設定」を記録する。
 */
import { describe, expect, it, vi } from 'vitest';

import { REAL_ENGINE_TEST_TIMEOUT_MS } from './fixtures/timeouts.js';

vi.setConfig({ testTimeout: REAL_ENGINE_TEST_TIMEOUT_MS });

const recorded = vi.hoisted(() => ({
  creations: [] as Array<{ fn: string; hasContext: boolean; networkEnabled: number | undefined }>,
}));

vi.mock('@c4h/atlas', () => ({ initializeProjWasmRuntime: async () => {} }));

vi.mock('proj-wasm', async (importOriginal) => {
  const actual = await importOriginal<Record<string, (args: { context?: unknown }) => Promise<unknown>>>();
  const record = (fn: string) => async (args: { context?: unknown }) => {
    const hasContext = args?.context !== undefined && args.context !== null;
    const networkEnabled = hasContext
      ? ((await actual.projContextIsNetworkEnabled({ context: args.context })) as number)
      : undefined;
    recorded.creations.push({ fn, hasContext, networkEnabled });
    return actual[fn](args);
  };
  return {
    ...actual,
    projCreate: record('projCreate'),
    projCreateCrsToCrs: record('projCreateCrsToCrs'),
  };
});

/** 平面直角座標系 VI 系（JGD2011）。原点は北緯 36 度・東経 136 度。 */
const ZONE_VI = {
  id: 'EPSG:6674',
  proj4: '+proj=tmerc +lat_0=36 +lon_0=136 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs +type=crs',
};

/** pipeline の定義は `projCreate` の経路を通る。 */
const PIPELINE = {
  id: 'TEST:PIPELINE',
  proj4: '+proj=pipeline +step +inv +proj=tmerc +lat_0=36 +lon_0=136 +k=0.9999 +ellps=GRS80 +step +proj=unitconvert +xy_in=rad +xy_out=deg',
};

describe('デモの逆変換と PROJ の通信', () => {
  it('CRS 対 CRS と pipeline のどちらも、通信を切った context で作る', async () => {
    const { unprojectBatch } = await import('../demo/atlas-engine.js');

    const viaCrs = await unprojectBatch(ZONE_VI, [[0, 0]]);
    const viaPipeline = await unprojectBatch(PIPELINE, [[0, 0]]);

    expect(viaCrs).not.toBeNull();
    expect(viaCrs![0][0]).toBeCloseTo(136, 9);
    expect(viaPipeline).not.toBeNull();
    expect(viaPipeline![0][0]).toBeCloseTo(136, 9);

    const fns = recorded.creations.map((c) => c.fn);
    expect(fns).toContain('projCreateCrsToCrs');
    expect(fns).toContain('projCreate');
    for (const creation of recorded.creations) {
      expect(creation).toMatchObject({ hasContext: true, networkEnabled: 0 });
    }
  });
});
