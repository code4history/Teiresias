/**
 * デモ配備の静的検査。
 *
 * `Atlas/tests/publish-and-demo.test.ts`（125 行 / 8 個の `it`）の**適応**である。
 * 適応差分の要点:
 *
 * - Atlas の `it` #1（npm metadata / publish scripts）と #2（bilingual README）は**落とす**
 *   （初期の版では publish しない方針で、`README.ja.md` も無かったため、どちらも取り込まなかった。
 *   今は publish する。公開の設定（`private: false`・`publishConfig.access`・`files`）と
 *   `scripts` / `devDependencies` の assert は `package-shape.test.ts` が、英日 2 本の README は
 *   本ファイル末尾の「README 体制と license 表記」が持つ ∴ ここでは二重定義しない）。
 * - Atlas の #4 は対象ファイルを `demo/atlas-engine.js` へ差し替える（engine と DOM 結線層を分けたモジュール分割）。
 * - `benchmark.html` / `option value="japan" selected` の否定 assert は Atlas 固有 ∴ 落とす。
 * - `packedScript`（`verify-packed-browser-runtime.mjs`）の 4 行は落とし、
 *   `verify-demo-browser-bundle.mjs` を読む形へ置き換える（初期の版では publish しない方針だったため、
 *   npm pack の経路を持たない形にした。この検査が見るのは demo のバンドルで、公開する tarball ではない）。
 *
 * **新規 2 項目**（Atlas に対応物なし）:
 * - `demo/*.js` に HTML sink が 0 件であること
 * - ワークフローの静的検査
 *
 * ⚠️ **Atlas `deploy.yml` の `master` 化はここでは検査しない。**
 * 3 repo を分離した後に相対パス参照が解決不能になるため、Atlas 内で閉じる検査として
 * `Atlas/tests/publish-and-demo.test.ts` 側へ置いた。
 */
import { access, readFile } from 'node:fs/promises';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const testsDir = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(testsDir, '..');

const readText = (...segments: string[]): Promise<string> =>
  readFile(join(packageRoot, ...segments), 'utf8');

describe('publish and demo packaging', () => {
  it('includes GitHub Actions for CI and Pages deployment', async () => {
    await access(join(packageRoot, '.github', 'workflows', 'test.yml'));
    await access(join(packageRoot, '.github', 'workflows', 'deploy.yml'));
  });

  it('keeps demo shell independent from lookup runtime at module load', async () => {
    const engineJs = await readText('demo', 'atlas-engine.js');
    const mainJs = await readText('demo', 'main.js');

    expect(engineJs).toContain("import('@c4h/atlas')");
    expect(engineJs).toContain('initializeProjWasmRuntime');
    expect(engineJs).toContain('listProjectedCrsFromProjWasm');
    expect(engineJs).toContain('projectBatch');
    expect(engineJs).toContain('unprojectBatch');
    expect(engineJs).toContain('buildAtlasProjector');
    // transformer はローカルに組まず、Atlas の公開 adapter で作る
    expect(engineJs).toContain('createCandidateTransformer');
    expect(engineJs).toContain('projWasmAssetBaseUrl');
    expect(engineJs).toContain("new URL('assets/', pageRoot)");

    // モジュール分割（engine と DOM 結線層を分ける）が守られていること: DOM 結線層は engine を直接触らない。
    expect(mainJs).not.toMatch(/from\s*['"]@c4h\/atlas['"]|import\s*\(\s*['"]@c4h\/atlas['"]/);
    expect(mainJs).toContain("from './atlas-engine.js'");
  });

  it('the real-engine E2E builds its transformer with the public Atlas adapter', async () => {
    const e2e = await readText('tests', 'estimate-crs.real-engine.e2e.test.ts');
    expect(e2e).toContain('createCandidateTransformer');
    expect(e2e).not.toContain('function makeTransformer');
  });

  it('uses the C4H demo boilerplate shell and relative Daedalus link', async () => {
    const portal = await readText('index.html');
    const demoPage = await readText('demo', 'crs-estimate-ranking.html');
    const scenesJs = await readText('demo', 'scenes.js');

    expect(portal).toContain('class="c4h-portal"');
    expect(portal).toContain('class="c4h-demo-card"');
    expect(portal).toContain('href="./demo/crs-estimate-ranking.html"');

    expect(demoPage).toContain('class="c4h-app teiresias-app"');
    expect(demoPage).toContain('class="c4h-back-link"');
    expect(demoPage).toContain('href="../index.html"');
    expect(demoPage).toContain('href="./demo-shell.css"');
    expect(demoPage).toContain('href="./style.css"');
    expect(demoPage).toContain('src="./main.js"');
    for (const id of [
      'preset-bar',
      'candidate-mode',
      'question-crs',
      'shear',
      'shear-value',
      'y-up',
      'chirality',
      'reset-scene',
      'zoom-frame',
      'zoom-all',
      'source-canvas',
      'crop-canvas',
      'overlay-legend',
      'gcp-count',
      'ranked-body',
      'discrimination',
      'result-count',
      'untransformable',
      'daedalus-link',
      'version',
      'status',
    ]) {
      expect(demoPage).toContain(`id="${id}"`);
    }
    expect(demoPage).toContain('c4h-header');
    expect(demoPage).toContain('c4h-panel-label');
    expect(demoPage).toContain('c4h-panel');
    // Daedalus へのリンクは相対パス（本番サイト直リンクを含めない）
    expect(demoPage).toContain('href="../../Daedalus/demo/worldfile-fit.html"');
    expect(scenesJs).toContain("../../Daedalus/demo/worldfile-fit.html");
    expect(demoPage).not.toContain('code4history.dev');
    expect(scenesJs).not.toContain('code4history.dev');
    // 削除対象の長い解説・経過行が残っていない
    expect(demoPage).not.toContain('c4h-info-box');
    expect(demoPage).not.toContain('selected-body');
    expect(demoPage).not.toContain('top-rms');
    expect(demoPage).not.toContain('Cross-Origin-Opener-Policy');
    expect(demoPage).not.toContain('Cross-Origin-Embedder-Policy');
    expect(demoPage).not.toContain('coi-serviceworker');
  });

  it('adds no new c4h-* shell classes of its own', async () => {
    const style = await readText('demo', 'style.css');
    expect(style).not.toContain('c4h-');
    expect(style).toContain('.teiresias-');
    expect(style).toContain('.teiresias-legend-line');
    expect(style).toContain('.teiresias-table');
  });

  it('copies Daedalus scene modules and coastline provenance data', async () => {
    const sceneKit = await readText('demo', 'scene-kit.js');
    const scene = await readText('demo', 'scene.js');
    expect(sceneKit.split('\n')[0]).toContain('// Copied from the Daedalus demo (demo/scene-kit.js)');
    expect(scene.split('\n')[0]).toContain('// Copied from the Daedalus demo (demo/scene.js)');

    const coastline = JSON.parse(await readText('demo', 'data', 'japan-land.geojson')) as {
      type?: string;
    };
    const provenance = JSON.parse(await readText('demo', 'data', 'japan-land.provenance.json')) as Record<
      string,
      unknown
    >;
    expect(coastline.type).toBe('FeatureCollection');
    expect(Object.keys(provenance).length).toBeGreaterThan(0);
  });

  it('never uses HTML string sinks in demo scripts', async () => {
    const demoDir = join(packageRoot, 'demo');
    const scripts = readdirSync(demoDir).filter((name) => name.endsWith('.js')).sort();
    expect(scripts).toEqual([
      'atlas-engine.js',
      'estimate-scene.js',
      'format.js',
      'main.js',
      'presets.js',
      'scene-kit.js',
      'scene.js',
      'scenes.js',
    ]);

    const sinks = ['innerHTML', 'outerHTML', 'insertAdjacentHTML'];
    const hits: string[] = [];
    for (const name of scripts) {
      const text = await readText('demo', name);
      for (const sink of sinks) {
        if (text.includes(sink)) hits.push(`${name}: ${sink}`);
      }
    }
    expect(hits).toEqual([]);

    const mainJs = await readText('demo', 'main.js');
    expect(mainJs).toContain('textContent');
    expect(mainJs).toContain('createElement');
    expect(sinks.filter((sink) => 'node.innerHTML = x;'.includes(sink))).toEqual(['innerHTML']);
  });

  it('keeps demo build inputs limited to the portal and estimate subpage', async () => {
    const viteConfig = await readText('vite.config.ts');
    expect(viteConfig).toContain('index: resolve(__dirname, "index.html")');
    expect(viteConfig).toContain('crsEstimateRanking: resolve(__dirname, "demo/crs-estimate-ranking.html")');
    expect(viteConfig).not.toContain('demoIndex');
  });

  it('serves package-distributed runtime assets without isolation headers', async () => {
    const viteConfig = await readText('vite.config.ts');
    for (const asset of ['proj.db', 'proj.ini', 'proj-worker.mjs', 'proj-emscripten.js', 'proj-emscripten.wasm']) {
      expect(viteConfig).toContain(`"${asset}"`);
    }
    expect(viteConfig).toContain('copy-runtime-assets');
    expect(viteConfig).toContain('serve-proj-wasm-demo-assets');
    expect(viteConfig).toContain('alias-proj-wasm-browser-runtime');
    expect(viteConfig).toContain('PROJ_WASM_BROWSER_ID');
    // Atlas と名前空間を分ける
    expect(viteConfig).toContain('__TEIRESIAS_PROJ_WASM_ASSET_BASE_URL__');
    expect(viteConfig).not.toContain('__ATLAS_PROJ_WASM_ASSET_BASE_URL__');
    // 規約 ∴ 緩めない（Atlas から 1 文字も変えていない 3 本）
    expect(viteConfig).not.toContain('Cross-Origin-Opener-Policy');
    expect(viteConfig).not.toContain('Cross-Origin-Embedder-Policy');
    expect(viteConfig).not.toContain('coi-serviceworker');
  });

  it('has artifact-level Pages verification', async () => {
    const script = await readText('scripts', 'verify-demo-pages-build.mjs');
    const bundleScript = await readText('scripts', 'verify-demo-browser-bundle.mjs');
    const ci = await readText('.github', 'workflows', 'test.yml');
    const deploy = await readText('.github', 'workflows', 'deploy.yml');

    expect(script).toContain('assets/proj.db');
    expect(script).toContain('/Teiresias/assets/');
    expect(script).toContain('origin-rooted /assets/');
    expect(script).toContain('unexpectedly small');

    // Atlas の packedScript 4 行の置き換え（npm pack の経路を通さず demo のバンドルを見るため）
    expect(bundleScript).toContain('affineSkippedCollinear');
    expect(bundleScript).toContain('自己検証');
    expect(bundleScript).toContain('__vite-browser-external');

    expect(ci).toContain('pnpm run verify:demo');
    expect(ci).toContain('pnpm run verify:demo-bundle');
    expect(deploy).toContain('pnpm run verify:demo');
    expect(deploy).toContain('pnpm run verify:demo-bundle');
  });
});

/**
 * ワークフローの静的検査。
 *
 * 検査はすべて
 * 「ファイルを文字列として読み `toContain` / `not.toContain` する」形に限る
 * （Node に YAML パーサは無く、`js-yaml` を入れない方針である）。
 *
 * ⚠️ 「手元で動いた」は CI の検証にならない ∴ **これは CI の検証ではない。**
 * 「静的に妥当な yml を置いた」までしか主張しない。初回実行の観測は CI の側で行う。
 */
describe('ワークフローの静的検査（CI の検証ではない）', () => {
  it('Teiresias deploy.yml が master 起動・npm の版で build・Pages 配備を満たす', async () => {
    const deploy = await readText('.github', 'workflows', 'deploy.yml');
    for (const needle of [
      '- master',
      'pnpm run verify:demo',
      'pnpm run verify:demo-bundle',
      'path: ./dist-demo',
      'cp ci/pnpm-workspace.ci.yaml pnpm-workspace.yaml',
      'pnpm install --frozen-lockfile',
      'persist-credentials: false',
    ]) {
      expect(deploy).toContain(needle);
    }
    // Atlas と Daedalus は npm の版から取る ∴ 兄弟の checkout は無い（Teiresias#31）
    expect(deploy).not.toContain('repository: code4history/');
    expect(deploy).not.toContain('select-sibling-ref.mjs');
    expect(deploy).not.toContain('path: Teiresias');
    // Pages の action は 40 桁の SHA で固定し、SHA が指す正確なタグを注記する（Teiresias#33）
    expect(deploy).toMatch(/actions\/configure-pages@[0-9a-f]{40} # v5\.0\.0$/m);
    expect(deploy).toMatch(/actions\/upload-pages-artifact@[0-9a-f]{40} # v4\.0\.0$/m);
    expect(deploy).toMatch(/actions\/deploy-pages@[0-9a-f]{40} # v4\.0\.5$/m);
    // 起動ブランチの取り違え検出
    expect(deploy).not.toContain('- main');
    expect(deploy).not.toContain('coi-serviceworker');
    expect(deploy).not.toContain('Cross-Origin-Opener-Policy');
  });

  it('Teiresias deploy.yml は build と deploy の job を分け、Pages の権限を deploy の job だけに渡す', async () => {
    const deploy = await readText('.github', 'workflows', 'deploy.yml');
    const jobsAt = deploy.indexOf('\njobs:\n');
    const buildAt = deploy.indexOf('\n  build:\n');
    const deployAt = deploy.indexOf('\n  deploy:\n');
    expect(jobsAt).toBeGreaterThan(-1);
    expect(buildAt).toBeGreaterThan(jobsAt);
    expect(deployAt).toBeGreaterThan(buildAt);
    const top = deploy.slice(0, jobsAt);
    const build = deploy.slice(buildAt, deployAt);
    const deployJob = deploy.slice(deployAt);
    // 最上位と build の job は読むだけ
    expect(top).toMatch(/^permissions:\n  contents: read\n\n/m);
    expect(build).toMatch(/\n    permissions:\n      contents: read\n    steps:/);
    expect(build).not.toContain('pages: write');
    expect(build).not.toContain('id-token: write');
    expect(build).not.toContain('actions/deploy-pages@');
    // deploy の job は needs: build・Pages の 2 つの権限・repo のコードを動かさない
    expect(deployJob).toContain('needs: build');
    expect(deployJob).toMatch(
      /\n    permissions:\n      contents: read\n      pages: write\n      id-token: write\n/,
    );
    expect(deployJob).toContain('actions/deploy-pages@');
    expect(deployJob).not.toContain('actions/checkout@');
    expect(deployJob).not.toContain('run:');
  });

  /**
   * 「ci 設定の overrides に兄弟の link: が在る ⇔ test.yml が兄弟を checkout する」を 1 つの
   * 不変条件にする。release の枝で link: を外したら、兄弟の checkout も外す（外さなければ赤）。
   */
  it('Teiresias test.yml は link: の override があるときだけ兄弟 checkout を持ち、ブランチ非限定である', async () => {
    const ci = await readText('.github', 'workflows', 'test.yml');
    const ciSettings = await readText('ci', 'pnpm-workspace.ci.yaml');
    const linksSiblings = /^\s+"@c4h\/(daedalus|atlas)":\s*"link:/m.test(ciSettings);
    const siblingNeedles = [
      'path: Teiresias',
      'repository: code4history/Daedalus',
      'repository: code4history/Atlas',
      'node Teiresias/scripts/select-sibling-ref.mjs code4history/Daedalus code4history/Atlas',
      'ref: ${{ steps.sibling.outputs.daedalus }}',
      'ref: ${{ steps.sibling.outputs.atlas }}',
      'working-directory: Teiresias',
      'cache-dependency-path',
    ];
    if (linksSiblings) {
      for (const needle of siblingNeedles) expect(ci).toContain(needle);
    } else {
      expect(ci).not.toContain('repository: code4history/');
    }
    for (const needle of [
      'cp ci/pnpm-workspace.ci.yaml pnpm-workspace.yaml',
      'pnpm install --frozen-lockfile',
      'pnpm run smoke:consumer',
      'pnpm run test',
      'pnpm run typecheck',
      'pnpm run test:types',
      'pnpm run test:types:atlas',
      'pnpm run build',
      'pnpm run verify:demo',
      'pnpm run verify:demo-bundle',
    ]) {
      expect(ci).toContain(needle);
    }
    // 本ファイルはブランチ非限定である（Atlas 前例と同一）
    expect(ci).not.toContain('branches:');
    // 兄弟の ref は固定せず、select-sibling-ref.mjs が選ぶ
    expect(ci).not.toContain('ref: master');
  });

});

/**
 * 公開 README は英語正・日本語ミラーの 2 本体制であることと
 * README のライセンス表記が実ライセンスに合うことを **repo 内で閉じる形**で固定する。
 * 親の作業場所の文書検査は private な monorepo の中にしかない ∴
 * 分離後の公開リポジトリ単体でも走る検査をここへ置く。
 */
describe('README 体制と license 表記', () => {
  it('英日 2 本の README が実在し、相互の言語切替リンクを持つ', async () => {
    await access(join(packageRoot, 'README.md'));
    await access(join(packageRoot, 'README.ja.md'));

    const readme = await readText('README.md');
    const readmeJa = await readText('README.ja.md');

    expect(readme).toContain('](./README.ja.md)');
    expect(readmeJa).toContain('](./README.md)');
  });

  it('README ×2 が package.json / LICENSE と同じ MIT を表示する', async () => {
    const packageJson = JSON.parse(await readText('package.json')) as { license?: string };
    const license = await readText('LICENSE');

    expect(packageJson.license).toBe('MIT');
    expect(license).toContain('MIT License');

    // ⚠️ 禁止語をソースへ**逐語で置かない**（連結して組み立てる）。公開リポジトリの文書検査は「3 repo 全域で
    // 当該語が 0 件」を走査で固定する ∴ 検査の実装元が自分でヒットすると、走査は「検査が存在すること」を
    // 欠陥として数えてしまう。ファイルごと走査から除外するより、実装元だけを走査面から外すこの形の方が、
    // 同ファイルの他の行に対する走査を弱めない（実装元は除外し、実装元の側で規律を強制する）。
    const forbiddenLicenseNames = ['maplat ' + 'limited', 'limited ' + 'license'];

    for (const name of ['README.md', 'README.ja.md']) {
      const text = await readText(name);
      expect(text, `${name}: MIT 表記`).toContain('MIT License');
      expect(text, `${name}: LICENSE への参照`).toContain('[LICENSE](./LICENSE)');
      for (const forbidden of forbiddenLicenseNames) {
        expect(text.toLowerCase(), `${name}: 制限ライセンス名の残存`).not.toContain(forbidden);
      }
    }
  });
});
