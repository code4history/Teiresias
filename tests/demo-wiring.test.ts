// @vitest-environment jsdom
/**
 * デモの DOM 結線テスト（jsdom / stub engine 注入）。
 *
 * 確認項目:
 * - jsdom（canvas 2D が null）でも initDemo が例外なく初期化する
 * - 不要な説明ボックス・経過文・score 列が消え、Daedalus リンクが相対パスである
 * - ③ 順位表の列（順位・ID・RMS (m)・単位・出題）、同着バッジ、★ 印、初期選択（1 位）
 * - 行クリックで 3 段階の再投影（unprojectBatch → projectBatch）が走り、#overlay-legend と選択行が変わる
 * - 出題の CRS・候補の集め方・シアー・y 上向き・反射を吸収の各操作で再計算される
 * - プリセット 4 種（kyoto / tokyo / historical-grid / unnormalized）の切替
 * - リセット・枠へ・日本全体の各ボタン、および data-demo-auto-init 自動起動
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { formatMeasure } from '../demo/format.js';
import { initDemo } from '../demo/main.js';
import { PRESETS } from '../demo/presets.js';
import { QUESTION_CRS_CHOICES } from '../demo/scenes.js';

const LON0 = 135.4;
const LAT0 = 34.65;
const SCALE = 100_000;
const YARD = 0.9143985307444408;

const DEF_VI = '+proj=tmerc +lat_0=36 +lon_0=135 +k=0.9999 +ellps=GRS80 +units=m';
const DEF_BESSEL_VI = '+proj=tmerc +lat_0=36 +lon_0=135 +k=0.9999 +ellps=bessel +units=m';
const DEF_VI_EAST = '+proj=tmerc +lat_0=36 +lon_0=135.5 +k=0.9999 +ellps=GRS80 +units=m';
const DEF_IX = '+proj=tmerc +lat_0=36 +lon_0=139.833333 +k=0.9999 +ellps=GRS80 +units=m';
const DEF_HIST_B = '+proj=poly +lat_0=40.5 +lon_0=135 +to_meter=0.9143985307444408';
const DEF_MERC = '+proj=merc +lon_0=150 +units=m';

const HISTORICAL_UNIT = Object.freeze({
  name: 'yard (Japan City Plans)',
  metresPerUnit: YARD,
});

const autoInitStub = vi.hoisted(() => ({ loadCandidatesCalls: 0 }));

vi.mock('../demo/atlas-engine.js', () => {
  const lon0 = 135.4;
  const lat0 = 34.65;
  const scale = 100_000;
  const row = {
    id: 'EPSG:6674',
    authority: 'EPSG',
    code: '6674',
    proj4: '+proj=tmerc +lat_0=36 +lon_0=135 +k=0.9999 +ellps=GRS80 +units=m',
    unit: { name: 'metre', metresPerUnit: 1 },
  };
  const project = ([lon, lat]: readonly [number, number]) => [
    (lon - lon0) * scale,
    (lat - lat0) * scale,
  ];
  const unproject = ([x, y]: readonly [number, number]) => [
    lon0 + x / scale,
    lat0 + y / scale,
  ];
  return {
    projWasmAssetBaseUrl: () => 'http://localhost/assets/',
    loadEngine: async () => true,
    loadCandidates: async () => {
      autoInitStub.loadCandidatesCalls += 1;
      return [row];
    },
    makeTransformer: () => (_id: string, pts: ReadonlyArray<readonly [number, number]>) =>
      pts.map(project),
    projectBatch: async (_row: unknown, pts: ReadonlyArray<readonly [number, number]>) =>
      pts.map(project),
    unprojectBatch: async (_row: unknown, pts: ReadonlyArray<readonly [number, number]>) =>
      pts.map(unproject),
    buildAtlasProjector: async () => ({ project, unproject }),
  };
});

interface StubRow {
  id: string;
  authority: string;
  code: string;
  sx: number;
  sy: number;
  bend?: number;
  lon0?: number;
  lat0?: number;
  proj4?: string;
  unit?: { name: string; metresPerUnit: number };
  untransformable?: boolean;
}

const STUB_KANSAI: StubRow[] = [
  { id: 'EPSG:2448', authority: 'EPSG', code: '2448', sx: SCALE, sy: SCALE, proj4: DEF_VI },
  { id: 'EPSG:6674', authority: 'EPSG', code: '6674', sx: SCALE, sy: SCALE, proj4: DEF_VI },
  {
    id: 'EPSG:30166',
    authority: 'EPSG',
    code: '30166',
    sx: SCALE * 1.001,
    sy: SCALE * 0.999,
    proj4: DEF_BESSEL_VI,
  },
  {
    id: 'EPSG:6673',
    authority: 'EPSG',
    code: '6673',
    sx: SCALE * 1.008,
    sy: SCALE,
    proj4: DEF_VI_EAST,
  },
  {
    id: 'EPSG:3832',
    authority: 'EPSG',
    code: '3832',
    sx: SCALE * 1.05,
    sy: SCALE * 0.95,
    proj4: DEF_MERC,
  },
  {
    id: 'EPSG:9991',
    authority: 'EPSG',
    code: '9991',
    sx: SCALE,
    sy: SCALE,
    untransformable: true,
  },
];

const STUB_HISTORICAL: StubRow = {
  id: 'UTJCP:ZONE-B',
  authority: 'UTJCP',
  code: 'ZONE-B',
  sx: SCALE / YARD,
  sy: SCALE / YARD,
  bend: 0.15,
  proj4: DEF_HIST_B,
  unit: HISTORICAL_UNIT,
};

const STUB_TOKYO: StubRow[] = [
  {
    id: 'EPSG:6677',
    authority: 'EPSG',
    code: '6677',
    sx: SCALE,
    sy: SCALE,
    lon0: 139.75,
    lat0: 35.55,
    proj4: DEF_IX,
  },
  {
    id: 'EPSG:2451',
    authority: 'EPSG',
    code: '2451',
    sx: SCALE,
    sy: SCALE,
    lon0: 139.75,
    lat0: 35.55,
    proj4: DEF_IX,
  },
  {
    id: 'EPSG:6674',
    authority: 'EPSG',
    code: '6674',
    sx: SCALE * 1.008,
    sy: SCALE,
    proj4: DEF_VI,
  },
];

function projectRow(row: StubRow, [lon, lat]: readonly [number, number]): [number, number] {
  const lon0 = row.lon0 ?? LON0;
  const lat0 = row.lat0 ?? LAT0;
  const dx = lon - lon0;
  const dy = lat - lat0;
  const b = row.bend ?? 0;
  return [(dx + b * dy * dy) * row.sx, (dy + b * dx * dx) * row.sy];
}

function unprojectRow(row: StubRow, [x, y]: readonly [number, number]): [number, number] {
  const lon0 = row.lon0 ?? LON0;
  const lat0 = row.lat0 ?? LAT0;
  const u = x / row.sx;
  const v = y / row.sy;
  const b = row.bend ?? 0;
  if (b === 0) return [lon0 + u, lat0 + v];
  let dx = u;
  let dy = v;
  for (let i = 0; i < 8; i += 1) {
    dx = u - b * dy * dy;
    dy = v - b * dx * dx;
  }
  return [lon0 + dx, lat0 + dy];
}

function makeStubEngine() {
  const loadCandidates = vi.fn(async (mode: string, centerLonLat?: readonly [number, number]) => {
    const inTokyo = (centerLonLat?.[0] ?? LON0) >= 137.8;
    const base = inTokyo ? STUB_TOKYO : STUB_KANSAI;
    if (mode === 'zones') return base.slice(0, 4);
    if (mode === 'catalog') return base;
    const extras = inTokyo ? [] : [STUB_HISTORICAL];
    return [...base, ...extras].map((row) => ({
      ...row,
      unit: row.unit ?? { name: 'metre', metresPerUnit: 1 },
    }));
  });

  const projectBatch = vi.fn(async (row: StubRow, pts: ReadonlyArray<readonly [number, number]>) => {
    if (row.untransformable) return null;
    return pts.map((pt) => projectRow(row, pt));
  });

  const unprojectBatch = vi.fn(async (row: StubRow, pts: ReadonlyArray<readonly [number, number]>) => {
    if (row.untransformable) return null;
    return pts.map((pt) => unprojectRow(row, pt));
  });

  const buildAtlasProjector = vi.fn(async (row: StubRow) => ({
    project: (pt: readonly [number, number]) => projectRow(row, pt),
    unproject: (pt: readonly [number, number]) => unprojectRow(row, pt),
  }));

  const makeTransformer = vi.fn((rows: StubRow[]) => {
    const byId = new Map(rows.map((r) => [r.id, r]));
    return (
      id: string,
      points: ReadonlyArray<readonly [number, number]>,
      geoBasis: { kind: string; axisOrder: string },
    ) => {
      if (geoBasis.kind !== 'lonlat_deg' || geoBasis.axisOrder !== 'lon-lat') return null;
      const target = byId.get(id);
      if (!target || target.untransformable) return null;
      const projected = points.map((pt) => projectRow(target, pt));
      return target.unit?.metresPerUnit && target.unit.metresPerUnit !== 1
        ? { points: projected, unit: { ...target.unit } }
        : projected;
    };
  });

  return {
    loadEngine: vi.fn(async () => true),
    loadCandidates,
    makeTransformer,
    projectBatch,
    unprojectBatch,
    buildAtlasProjector,
  };
}

const testsDir = dirname(fileURLToPath(import.meta.url));
const pageHtml = readFileSync(join(testsDir, '..', 'demo', 'crs-estimate-ranking.html'), 'utf8');
const bodyInner = /<body[^>]*>([\s\S]*)<\/body>/i.exec(pageHtml)?.[1];

function mountPage(): void {
  if (bodyInner === undefined) throw new Error('crs-estimate-ranking.html から body を取り出せない');
  document.body.innerHTML = bodyInner.replace(/<script[\s\S]*?<\/script>/gi, '');
  const src = document.getElementById('source-canvas') as HTMLCanvasElement;
  const crop = document.getElementById('crop-canvas') as HTMLCanvasElement;
  src.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  crop.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 480, bottom: 360, width: 480, height: 360, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
}

describe('デモの DOM 結線（jsdom / stub engine 注入）', () => {
  beforeEach(() => {
    mountPage();
  });

  it('canvas 2D が無い jsdom 環境でも例外なく初期化を完了する', async () => {
    const engine = makeStubEngine();
    const demo = initDemo({ engine });
    await demo.whenSettled();

    const state = demo.getState();
    expect(state.hasContext).toEqual({ source: false, crop: false });
    expect(state.ready).toBe(true);
    expect(document.getElementById('error')?.textContent).toBe('');
    expect(document.getElementById('status')?.textContent).toBe('計算完了');
    expect(state.gcps.length).toBe(5);
  });

  it('解説ボックス・経過文・score 列を置かず、Daedalus リンクは相対パスである', async () => {
    const engine = makeStubEngine();
    const demo = initDemo({ engine });
    await demo.whenSettled();

    expect(document.querySelectorAll('.c4h-info-box').length).toBe(0);
    expect(document.body.textContent).not.toContain('見え方:');
    expect(document.body.textContent).not.toContain('Atlas: 候補');

    const headers = Array.from(document.querySelectorAll('.teiresias-table thead th')).map((th) =>
      th.textContent?.trim(),
    );
    expect(headers).toEqual(['順位', 'ID', 'RMS (m)', '単位', '出題']);

    const link = document.getElementById('daedalus-link') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('../../Daedalus/demo/worldfile-fit.html');
    expect(link.getAttribute('href')).not.toContain('code4history.dev');
  });

  it('③ 順位表に同着・★・単位が出て、最初は 1 位が選択されている', async () => {
    const engine = makeStubEngine();
    const demo = initDemo({ engine });
    await demo.whenSettled();

    const rows = Array.from(document.querySelectorAll('#ranked-body tr')) as HTMLTableRowElement[];
    expect(rows.length).toBe(demo.getState().result.ranked.length);
    expect(document.getElementById('result-count')?.textContent).toBe(
      `候補 ${demo.getState().candidateCount} 件`,
    );

    // 1 位と同定義の EPSG:2448・EPSG:6674 が同着 1 位 + ★。出題 CRS 本人（EPSG:6674）が選ばれる
    expect(rows[0].cells[0].textContent).toContain('1');
    expect(rows[0].cells[0].textContent).toContain('同着');
    expect(rows[0].classList.contains('teiresias-selected-row')).toBe(false);
    expect(rows[0].cells[4].textContent).toBe('★');
    expect(rows[1].cells[0].textContent).toContain('1');
    expect(rows[1].cells[1].textContent).toBe('EPSG:6674');
    expect(rows[1].classList.contains('teiresias-selected-row')).toBe(true);
    expect(rows[1].cells[4].textContent).toBe('★');
    // 3 番目の行は競争順位 3 で ★ なし
    expect(rows[2].cells[0].textContent?.trim()).toBe('3');
    expect(rows[2].cells[4].textContent).toBe('');
    // 単位列と指数表記抑制
    expect(rows[2].cells[3].textContent).toBe('m');
    expect(rows[2].cells[2].textContent).not.toMatch(/e\+/i);
    // 変換不能候補の表示
    expect(document.getElementById('untransformable')?.hidden).toBe(false);
    expect(document.getElementById('untransformable')?.textContent).toContain('EPSG:9991');
  });

  it('行をクリックすると選択行が切り替わり、3 段階再投影（unprojectBatch → projectBatch）が走る', async () => {
    const engine = makeStubEngine();
    const demo = initDemo({ engine });
    await demo.whenSettled();

    const unprojBefore = engine.unprojectBatch.mock.calls.length;
    const projBefore = engine.projectBatch.mock.calls.length;

    const targetRow = document.querySelector('#ranked-body tr[data-crs-id="EPSG:3832"]') as HTMLTableRowElement;
    expect(targetRow).not.toBeNull();
    targetRow.click();
    await demo.whenSettled();

    expect(demo.getState().selectedCandidateId).toBe('EPSG:3832');
    expect(targetRow.classList.contains('teiresias-selected-row')).toBe(true);
    const legend1 = document.getElementById('overlay-legend')?.textContent ?? '';
    expect(legend1).toContain('赤＝候補（EPSG:3832）');
    expect(legend1).toContain('GCP でのずれ 最大');
    expect(legend1).toContain('RMS ');
    const magFor3832 = demo.getState().overlay.magnification;
    expect(magFor3832).toBeGreaterThan(0);
    expect(legend1).toContain(`矢印 ×${magFor3832}`);
    expect(engine.unprojectBatch.mock.calls.length).toBeGreaterThan(unprojBefore);
    expect(engine.projectBatch.mock.calls.length).toBeGreaterThan(projBefore);
    expect(demo.getState().overlay.polylineCount).toBeGreaterThan(0);

    // 別の下位候補へ切り替えても矢印倍率は変わらない
    const row30166 = document.querySelector('#ranked-body tr[data-crs-id="EPSG:30166"]') as HTMLTableRowElement;
    row30166.click();
    await demo.whenSettled();
    expect(demo.getState().overlay.magnification).toBe(magFor3832);
  });

  it('出題の CRS 選択欄が必須 3 件を含み、切替で再計算される', async () => {
    const engine = makeStubEngine();
    const demo = initDemo({ engine });
    await demo.whenSettled();

    const optionIds = Array.from(
      document.querySelectorAll('#question-crs option'),
    ).map((opt) => (opt as HTMLOptionElement).value);
    expect(optionIds).toEqual(QUESTION_CRS_CHOICES.map((c) => c.id));
    expect(optionIds).toContain('EPSG:6674');
    expect(optionIds).toContain('EPSG:30166');
    expect(optionIds).toContain('UTJCP:ZONE-B');

    const qSelect = document.getElementById('question-crs') as HTMLSelectElement;
    qSelect.value = 'UTJCP:ZONE-B';
    qSelect.dispatchEvent(new Event('change'));
    await demo.whenSettled();

    expect(demo.getState().questionCrsId).toBe('UTJCP:ZONE-B');
    expect(demo.getState().result.ranked[0].id).toBe('UTJCP:ZONE-B');
    const firstRow = document.querySelector('#ranked-body tr') as HTMLTableRowElement;
    expect(firstRow.cells[3].textContent).toBe('yard');
    expect(firstRow.cells[4].textContent).toBe('★');
  });

  it('y 上向き・反射を吸収（正規化）トグルで識別力の潰れと回復を切り替えられる', async () => {
    const engine = makeStubEngine();
    const demo = initDemo({ engine });
    await demo.whenSettled();

    const yUp = document.getElementById('y-up') as HTMLInputElement;
    const chirality = document.getElementById('chirality') as HTMLInputElement;
    const disc = document.getElementById('discrimination') as HTMLElement;

    // 初期状態（yUp: false, normalize）は識別できている。浮動小数点残差はゼロでないこともある。
    expect(disc.classList.contains('teiresias-discrimination-collapsed')).toBe(false);
    expect(disc.textContent).toContain('識別力 score 比:');
    const displayedRatio = disc.textContent.match(/識別力 score 比: ([\d,]+(?:\.\d+)?)/)?.[1];
    expect(Number(displayedRatio?.replaceAll(',', ''))).toBeGreaterThan(1e6);
    expect(document.getElementById('transform-recommendation')?.textContent).toContain('変換の形の推奨:');

    // 正規化を外す（y-down のまま direct-only）→ 反射で潰れ、事実の 1 行が添えられる
    chirality.checked = false;
    chirality.dispatchEvent(new Event('change'));
    await demo.whenSettled();

    expect(demo.getState().chirality).toBe('direct-only');
    expect(demo.getState().result.discrimination.collapsed).toBe(true);
    expect(disc.classList.contains('teiresias-discrimination-collapsed')).toBe(true);
    expect(disc.textContent).toContain('識別力 潰れている');
    expect(disc.textContent).toContain('地上の距離で比べた候補どうしの score 差より');

    // 画素の y を上向きで渡す（yUp: true, direct-only）→ 反射が消えて回復
    yUp.checked = true;
    yUp.dispatchEvent(new Event('change'));
    await demo.whenSettled();

    expect(demo.getState().yUp).toBe(true);
    expect(demo.getState().result.discrimination.collapsed).toBe(false);
    expect(disc.classList.contains('teiresias-discrimination-collapsed')).toBe(false);
  });

  it('4 つのプリセットがすべてヘッダに並び、押すと状態とランキングが切り替わる', async () => {
    const engine = makeStubEngine();
    const demo = initDemo({ engine });
    await demo.whenSettled();

    const buttons = Array.from(
      document.querySelectorAll('#preset-bar button[data-preset]'),
    ) as HTMLButtonElement[];
    expect(buttons.map((b) => b.dataset.preset)).toEqual(PRESETS.map((p) => p.key));

    // historical-grid プリセット
    buttons.find((b) => b.dataset.preset === 'historical-grid')?.click();
    await demo.whenSettled();
    expect(demo.getState().questionCrsId).toBe('UTJCP:ZONE-B');
    expect(demo.getState().result.ranked[0].id).toBe('UTJCP:ZONE-B');

    // unnormalized プリセット
    buttons.find((b) => b.dataset.preset === 'unnormalized')?.click();
    await demo.whenSettled();
    expect(demo.getState().chirality).toBe('direct-only');
    expect(demo.getState().result.discrimination.collapsed).toBe(true);

    // tokyo プリセット
    buttons.find((b) => b.dataset.preset === 'tokyo')?.click();
    await demo.whenSettled();
    expect(demo.getState().questionCrsId).toBe('EPSG:6677');
    expect(
      demo.getState().result.ranked.slice(0, 2).some((r: { id: string }) => r.id === 'EPSG:6677'),
    ).toBe(true);
  });

  it('シアー変更・候補モード変更・リセット・数値表記（formatMeasure）が破綻しない', async () => {
    const engine = makeStubEngine();
    const demo = initDemo({ engine });
    await demo.whenSettled();

    const shear = document.getElementById('shear') as HTMLInputElement;
    shear.value = '10';
    shear.dispatchEvent(new Event('input'));
    await demo.whenSettled();
    expect(document.getElementById('shear-value')?.textContent).toBe('10°');
    expect(demo.getState().activePreset).toBeNull();

    const modeSelect = document.getElementById('candidate-mode') as HTMLSelectElement;
    modeSelect.value = 'zones';
    modeSelect.dispatchEvent(new Event('change'));
    await demo.whenSettled();
    expect(demo.getState().candidateMode).toBe('zones');

    document.getElementById('reset-scene')?.click();
    await demo.whenSettled();
    expect(demo.getState().activePreset).toBe('kyoto');
    expect(document.getElementById('shear-value')?.textContent).toBe('0°');

    expect(formatMeasure(1234.56)).toBe('1,234.56');
    expect(formatMeasure(0.5312)).toBe('0.531');
  });

  it('起動・プリセット切替・出題 CRS 切替のそれぞれで計算が 1 回だけ走る', async () => {
    const engine = makeStubEngine();
    const demo = initDemo({ engine });
    await demo.whenSettled();
    expect(demo.getRecalcCount()).toBe(1);

    const beforePreset = demo.getRecalcCount();
    const tokyoBtn = document.querySelector('#preset-bar button[data-preset="tokyo"]') as HTMLButtonElement;
    tokyoBtn.click();
    await demo.whenSettled();
    expect(demo.getRecalcCount() - beforePreset).toBe(1);

    const beforeQuestion = demo.getRecalcCount();
    const qSelect = document.getElementById('question-crs') as HTMLSelectElement;
    qSelect.value = 'EPSG:6674';
    qSelect.dispatchEvent(new Event('change'));
    await demo.whenSettled();
    expect(demo.getRecalcCount() - beforeQuestion).toBe(1);
  });
});

describe('ページの起動（data-demo-auto-init）', () => {
  beforeEach(() => {
    mountPage();
  });

  it('合図があるときだけ initDemo が起動し、無いときは起動しない', async () => {
    const before = autoInitStub.loadCandidatesCalls;
    delete document.body.dataset.demoAutoInit;
    vi.resetModules();
    await import('../demo/main.js');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(autoInitStub.loadCandidatesCalls).toBe(before);

    document.body.dataset.demoAutoInit = 'true';
    vi.resetModules();
    await import('../demo/main.js');
    await vi.waitFor(() => expect(autoInitStub.loadCandidatesCalls).toBeGreaterThan(before));
    expect(document.querySelectorAll('#preset-bar button[data-preset]').length).toBe(PRESETS.length);
  });
});
