/**
 * デモの逆変換（`unprojectBatch`）は、自分が読む proj-wasm を自分で起動してから使う。
 *
 * Atlas の `initializeProjWasmRuntime` が起動するのは、Atlas が読む proj-wasm である。Atlas を
 * 隣の checkout から link で入れたときなど、Atlas とデモが別々の proj-wasm を読む配置では、
 * デモが読む側は起動されないまま残る。ここでは Atlas の起動を何もしない stub に差し替えて、
 * 「Atlas はデモの proj-wasm を起動しない」配置を作る（proj-wasm は実物を使う）。
 */
import { describe, expect, it, vi } from 'vitest';

import { REAL_ENGINE_TEST_TIMEOUT_MS } from './fixtures/timeouts.js';

vi.setConfig({ testTimeout: REAL_ENGINE_TEST_TIMEOUT_MS });

const initializeProjWasmRuntime = vi.fn(async () => {});

vi.mock('@c4h/atlas', () => ({ initializeProjWasmRuntime }));

/** 平面直角座標系 VI 系（JGD2011）。原点は北緯 36 度・東経 136 度。 */
const ZONE_VI = {
  id: 'EPSG:6674',
  proj4: '+proj=tmerc +lat_0=36 +lon_0=136 +k=0.9999 +x_0=0 +y_0=0 +ellps=GRS80 +units=m +no_defs +type=crs',
};

describe('デモの逆変換と proj-wasm の起動', () => {
  it('Atlas がデモの proj-wasm を起動しない配置でも、逆変換できる', async () => {
    const { unprojectBatch } = await import('../demo/atlas-engine.js');

    const lonLats = await unprojectBatch(ZONE_VI, [[0, 0]]);

    // Atlas の起動も省かない（asset の場所を決めるのは Atlas の起動である）。
    expect(initializeProjWasmRuntime).toHaveBeenCalledTimes(1);
    expect(lonLats).not.toBeNull();
    expect(lonLats![0][0]).toBeCloseTo(136, 9);
    expect(lonLats![0][1]).toBeCloseTo(36, 9);
  });
});
