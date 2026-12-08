/**
 * Teiresias interactive CRS estimation demo.
 *
 * Reuses `createScene` / `scene-kit.js` (crop frame, pan/zoom, GCPs, piecewise-affine warp)
 * from the Daedalus demo, projects panel ① via Atlas (`atlas-engine.js`), estimates and
 * ranks candidate CRSs via `estimateCrs`, and reprojects panel ② coastline pixels onto panel ①
 * using the 4-parameter similarity transform used for ranking.
 */
import * as defaultEngine from './atlas-engine.js';
import {
  clipSegmentToBoard,
  computeFixedMagnification,
  fitCandidateSimilarity,
  reprojectOverlayChain,
  runScene,
} from './estimate-scene.js';
import { formatMeasure, formatRatio, formatUnit } from './format.js';
import { PRESETS, findPreset } from './presets.js';
import {
  RESIDUAL_NOISE_METRES,
  drawArrow,
  drawPolylines,
  geojsonToPolylines,
} from './scene-kit.js';
import { createScene } from './scene.js';
import {
  DAEDALUS_DEMO_URL,
  FRAME_DEFAULT,
  IMAGE_SIZE,
  INITIAL_VIEW_LONLAT,
  PLACE_LABELS,
  QUESTION_CRS_CHOICES,
  findQuestionCrsChoice,
} from './scenes.js';
import japanLandText from './data/japan-land.geojson?raw';

const japanLand = JSON.parse(japanLandText);

/** Residuals smaller than 5 cm are sub-millimetre numerical inverse noise (draw no arrows). */
export const OVERLAY_ARROW_NOISE_METRES = 0.05;

const COLOR = {
  overlay: '#d23b2e',
  arrow: '#d35400',
};

const VERSIONS =
  typeof __C4H_VERSIONS__ === 'object' && __C4H_VERSIONS__ !== null ? __C4H_VERSIONS__ : null;

function versionsLine(versions) {
  if (!versions) return '';
  return `使っている版: @c4h/atlas ${versions.atlas}・@c4h/daedalus ${versions.daedalus}・@c4h/teiresias ${versions.teiresias}・海岸線: Natural Earth 1:10m land`;
}

function collectLonLatsForProjector(coastline, viewLonLat, centerLonLat) {
  return [
    ...geojsonToPolylines(coastline).flat(),
    ...PLACE_LABELS.map((l) => l.lonLat),
    ...PLACE_LABELS.map((l) => [l.lonLat[0], l.lonLat[1] + 0.5]),
    [viewLonLat.west, viewLonLat.south],
    [viewLonLat.west, viewLonLat.north],
    [viewLonLat.east, viewLonLat.south],
    [viewLonLat.east, viewLonLat.north],
    centerLonLat,
  ];
}

function defaultSelectedCandidateId(ranked) {
  if (!Array.isArray(ranked) || ranked.length === 0) return null;
  const top1Question =
    ranked.find((r) => r.rank === 1 && r.isQuestion) ??
    ranked.find((r) => r.rank === 1 && r.isSameDefinition);
  return top1Question?.id ?? ranked[0].id;
}

export function initDemo(config = {}) {
  const doc = config.document ?? globalThis.document;
  const engine = config.engine ?? defaultEngine;
  const coastline = config.coastline ?? japanLand;
  const image = config.image ?? IMAGE_SIZE;
  const $ = (id) => doc.getElementById(id);

  const el = {
    presetBar: $('preset-bar'),
    candidateMode: $('candidate-mode'),
    status: $('status'),
    questionCrs: $('question-crs'),
    shear: $('shear'),
    shearValue: $('shear-value'),
    yUp: $('y-up'),
    chirality: $('chirality'),
    reset: $('reset-scene'),
    zoomFrame: $('zoom-frame'),
    zoomAll: $('zoom-all'),
    error: $('error'),
    boardArea: $('board-area'),
    overlayLegend: $('overlay-legend'),
    gcpCount: $('gcp-count'),
    resultCount: $('result-count'),
    discrimination: $('discrimination'),
    transformRecommendation: $('transform-recommendation'),
    rankedBody: $('ranked-body'),
    untransformable: $('untransformable'),
    daedalusLink: $('daedalus-link'),
    version: $('version'),
  };

  const state = {
    ready: false,
    activePreset: null,
    applyingPreset: false,
    questionCrsId: PRESETS[0].questionCrsId,
    candidateMode: el.candidateMode?.value ?? 'catalog-custom',
    yUp: Boolean(el.yUp?.checked),
    chirality: el.chirality?.checked === false ? 'direct-only' : 'normalize',
    candidates: [],
    questionCatalog: [],
    candidatesCenter: null,
    transformer: null,
    result: null,
    geoLonLats: [],
    selectedCandidateId: null,
    followTop1: true,
    fixedMagnification: 0,
    worldFileCache: new Map(),
    overlay: {
      candidateId: null,
      polylines: [],
      gcpPredicted: null,
      rmsMetres: null,
      maxResidualMetres: 0,
      magnification: 0,
    },
    seq: 0,
    recalcCount: 0,
    settled: Promise.resolve(),
  };

  const setText = (node, text) => {
    if (node) node.textContent = text;
  };
  const clear = (node) => {
    while (node?.firstChild) node.removeChild(node.firstChild);
  };
  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // Fallback linear projector before Atlas finishes booting.
  let projector = {
    project: ([lon, lat]) => [
      (lon - FRAME_DEFAULT.centerLonLat[0]) * 91000,
      (lat - FRAME_DEFAULT.centerLonLat[1]) * 111000,
    ],
    unproject: ([x, y]) => [
      FRAME_DEFAULT.centerLonLat[0] + x / 91000,
      FRAME_DEFAULT.centerLonLat[1] + y / 111000,
    ],
  };

  let scene = null;

  function questionCrsRow() {
    return (
      state.candidates.find((c) => c.id === state.questionCrsId) ??
      state.questionCatalog.find((c) => c.id === state.questionCrsId) ??
      null
    );
  }

  function questionMetresPerUnit() {
    return questionCrsRow()?.unit?.metresPerUnit ?? 1;
  }

  function candidateById(id) {
    return state.candidates.find((c) => c.id === id) ?? null;
  }

  // ---- drawing on panel ① --------------------------------------------------

  function drawOverlay(ctx, view) {
    const ov = state.overlay;
    if (!ov || ov.polylines.length === 0) return;

    drawPolylines(ctx, ov.polylines, view, {
      strokeStyle: COLOR.overlay,
      lineWidth: 1.5,
    });

    if (!ov.gcpPredicted || !(ov.maxResidualMetres >= OVERLAY_ARROW_NOISE_METRES)) return;
    const gcps = scene?.getState().gcps ?? [];
    const k = ov.magnification;
    if (!(k > 0)) return;
    const boardW = view.width ?? 0;
    const boardH = view.height ?? 0;
    for (let i = 0; i < gcps.length; i += 1) {
      const predicted = ov.gcpPredicted[i];
      if (!predicted) continue;
      const gcp = gcps[i];
      const dx = predicted[0] - gcp.geo[0];
      const dy = predicted[1] - gcp.geo[1];
      if (!(Math.hypot(dx, dy) * questionMetresPerUnit() >= RESIDUAL_NOISE_METRES)) continue;
      const from = view.toScreen(gcp.geo);
      const to = view.toScreen([gcp.geo[0] + k * dx, gcp.geo[1] + k * dy]);
      const clipped = clipSegmentToBoard(from, to, boardW, boardH, 4);
      if (!clipped) continue;
      drawArrow(ctx, clipped[0], clipped[1], { strokeStyle: COLOR.arrow, lineWidth: 2 });
    }
  }

  scene = createScene({
    sourceCanvas: $('source-canvas'),
    cropCanvas: $('crop-canvas'),
    image,
    project: (pt) => projector.project(pt),
    unproject: (pt) => projector.unproject(pt),
    coastline,
    onChange: () => {
      if (state.applyingPreset) return;
      leavePreset();
      if (state.ready) void scheduleRecalc();
    },
    drawOverlay,
    initialViewLonLat: INITIAL_VIEW_LONLAT,
    frame: {
      centerLonLat: [...FRAME_DEFAULT.centerLonLat],
      width: FRAME_DEFAULT.widthMetres,
      height: FRAME_DEFAULT.heightMetres,
      rotation: (FRAME_DEFAULT.rotationDeg * Math.PI) / 180,
      shear: 0,
    },
    labels: PLACE_LABELS,
  });

  // ---- UI rendering --------------------------------------------------------

  function renderDiscrimination() {
    const node = el.discrimination;
    if (!node) return;
    const result = state.result;
    if (!result || result.ranked.length === 0) {
      clear(node);
      node.classList.remove('teiresias-discrimination-collapsed');
      return;
    }
    const d = result.discrimination;
    const top1 = result.ranked[0];
    clear(node);
    if (d.ratio === null || d.against === null) {
      node.appendChild(
        make(
          'span',
          'teiresias-discrimination-main',
          `識別力: —（1 位 ${top1.id} / 比べた相手なし）`,
        ),
      );
      if (d.collapsed) {
        node.appendChild(
          make(
            'span',
            'teiresias-discrimination-note',
          `地上の距離で比べた候補どうしの score 差より、GCP の誤差（1 位 RMS ${formatMeasure(top1.rmsMeters)} m）が大きい`,
          ),
        );
      }
      node.classList.toggle('teiresias-discrimination-collapsed', Boolean(d.collapsed));
      return;
    }
    const ratioBadge = Number.isFinite(d.ratio) ? `${formatRatio(d.ratio)}×` : '∞';
    const prefix = d.collapsed ? '識別力 潰れている' : '識別力';
    node.appendChild(
      make(
        'span',
        'teiresias-discrimination-main',
        `${prefix} score 比: ${ratioBadge}（相手 ${d.against} / 1 位 ${top1.id}。候補座標での RMS は ${formatMeasure(d.top1Rms)} m / ${formatMeasure(d.top2Rms)} m）`,
      ),
    );
    if (d.collapsed) {
      node.appendChild(
        make(
          'span',
          'teiresias-discrimination-note',
          `地上の距離で比べた候補どうしの score 差より、GCP の誤差（1 位 RMS ${formatMeasure(d.top1Rms)} m）が大きい`,
        ),
      );
    }
    node.classList.toggle('teiresias-discrimination-collapsed', Boolean(d.collapsed));
  }

  function renderTransformRecommendation() {
    const node = el.transformRecommendation;
    if (!node) return;
    clear(node);
    const recommendation = state.result?.recommendation;
    if (!recommendation || recommendation.reason === 'unavailable') {
      setText(node, '変換の形: 推奨なし（推定結果を利用できません）');
      return;
    }
    const labels = {
      worldFileOnly: 'world file のみ',
      tinGlobal: '三角網＋大域モデル',
      tinFan: '三角網＋扇形',
    };
    const choices = recommendation.setups.map((setup) => labels[setup]).join(' または ');
    const suffix = recommendation.reason === 'borderline' ? '（境界付近のため候補を併記）' : '';
    setText(node, `変換の形の推奨: ${choices}${suffix} — score ${formatMeasure(recommendation.score)}`);
  }

  function renderRankingTable() {
    clear(el.rankedBody);
    const result = state.result;
    if (!result) {
      setText(el.resultCount, '');
      return;
    }
    setText(el.resultCount, `候補 ${state.candidates.length} 件`);

    const defaultId = defaultSelectedCandidateId(result.ranked);
    for (const row of result.ranked) {
      const tr = make('tr');
      tr.dataset.crsId = row.id;
      if (row.isSameDefinition) tr.classList.add('teiresias-question-row');
      if (row.id === state.selectedCandidateId) tr.classList.add('teiresias-selected-row');

      const rankTd = make('td', '', String(row.rank));
      if (row.isTied) {
        rankTd.appendChild(make('span', 'teiresias-tie-badge', '同着'));
      }
      tr.appendChild(rankTd);

      tr.appendChild(make('td', '', row.id));
      tr.appendChild(make('td', 'teiresias-num', formatMeasure(row.rmsMeters)));

      const unitTd = make('td', '', formatUnit(row.unit));
      if (row.unit?.name) unitTd.title = row.unit.name;
      tr.appendChild(unitTd);

      const starTd = make('td', 'teiresias-center' + (row.isSameDefinition ? ' teiresias-star' : ''));
      starTd.textContent = row.isSameDefinition ? '★' : '';
      if (row.isSameDefinition) {
        starTd.title = row.isQuestion ? '出題の CRS' : '出題の CRS と同じ定義';
      }
      tr.appendChild(starTd);

      tr.addEventListener('click', () => {
        state.followTop1 = row.id === defaultId;
        state.selectedCandidateId = row.id;
        void scheduleOverlaySelection();
      });
      el.rankedBody?.appendChild(tr);
    }

    if (el.untransformable) {
      const bad = result.untransformableIds ?? [];
      el.untransformable.hidden = bad.length === 0;
      setText(el.untransformable, bad.length > 0 ? `変換できなかった候補: ${bad.join(', ')}` : '');
    }

    const wrap = el.rankedBody?.closest?.('.teiresias-table-wrap');
    if (wrap && state.followTop1) wrap.scrollTop = 0;
  }

  function renderLegend() {
    const gcps = scene.getState().gcps;
    setText(el.gcpCount, gcps.length > 0 ? `GCP ${gcps.length} 点` : '');

    const sel = state.selectedCandidateId;
    if (!sel) {
      setText(el.overlayLegend, '灰＝出題 CRS の元地図');
      return;
    }
    const ov = state.overlay;
    const residualText =
      ov.rmsMetres !== null && ov.rmsMetres !== undefined
        ? ` GCP でのずれ 最大 ${formatMeasure(ov.maxResidualMetres)} m・RMS ${formatMeasure(ov.rmsMetres)} m`
        : '';
    const arrowText = ov.magnification > 0 ? `（矢印 ×${ov.magnification}）` : '';
    setText(
      el.overlayLegend,
      `灰＝元地図（${state.questionCrsId}） 赤＝候補（${sel}）${residualText}${arrowText}`,
    );
  }

  function renderSelectionHighlight() {
    if (!el.rankedBody) return;
    for (const tr of el.rankedBody.querySelectorAll('tr[data-crs-id]')) {
      tr.classList.toggle('teiresias-selected-row', tr.dataset.crsId === state.selectedCandidateId);
    }
  }

  // ---- calculation & reprojection ------------------------------------------

  async function similarityFitForCandidate(candidateId, effectivePixels) {
    if (state.worldFileCache.has(candidateId)) {
      return state.worldFileCache.get(candidateId);
    }
    const row = candidateById(candidateId);
    if (!row || !state.transformer) return null;

    const fit = await fitCandidateSimilarity({
      effectivePixels,
      geoLonLats: state.geoLonLats,
      candidateId,
      transformer: state.transformer,
      chirality: state.chirality,
    });
    if (fit) state.worldFileCache.set(candidateId, fit);
    return fit;
  }

  async function updateSelectedOverlay(mySeq) {
    const selId = state.selectedCandidateId;
    const candidateRow = selId ? candidateById(selId) : null;
    const qRow = questionCrsRow();
    if (!selId || !candidateRow || !qRow || !state.result) {
      state.overlay = {
        candidateId: null,
        polylines: [],
        gcpPredicted: null,
        rmsMetres: null,
        maxResidualMetres: 0,
        magnification: 0,
      };
      renderLegend();
      scene.redraw();
      return;
    }

    const simFit = await similarityFitForCandidate(selId, state.result.effectivePixels);
    if (mySeq !== state.seq) return;
    const wf = simFit?.worldFile ?? null;

    if (!wf) {
      state.overlay = {
        candidateId: selId,
        polylines: [],
        gcpPredicted: null,
        rmsMetres: null,
        maxResidualMetres: 0,
        magnification: 0,
      };
      renderLegend();
      scene.redraw();
      return;
    }

    const sceneState = scene.getState();
    const warp = scene.getWarp();
    const pixelPolylines =
      sceneState.mode === 'warp' ? warp.mapPolylines(scene.getPixelPolylines()) : scene.getPixelPolylines();
    const gcpPixels = sceneState.gcps.map((g) => g.p);

    const reprojected = await reprojectOverlayChain({
      pixelPolylines,
      gcpPixels,
      candidateWorldFile: wf,
      candidateRow,
      questionRow: qRow,
      yUp: state.yUp,
      unprojectBatch: engine.unprojectBatch,
      projectBatch: engine.projectBatch,
    });
    if (mySeq !== state.seq) return;

    const maxResidualMetres = simFit.maxResidualMetres;
    const rmsMetres = simFit.rmsMeters;
    const magnification =
      maxResidualMetres >= OVERLAY_ARROW_NOISE_METRES ? state.fixedMagnification || 1 : 0;

    state.overlay = {
      candidateId: selId,
      polylines: reprojected.polylines,
      gcpPredicted: reprojected.gcpGeo,
      rmsMetres,
      maxResidualMetres,
      magnification,
    };
    renderSelectionHighlight();
    renderLegend();
    scene.redraw();
  }

  async function refreshCatalogIfMoved(centerLonLat) {
    if (
      state.candidatesCenter !== null &&
      Math.hypot(centerLonLat[0] - state.candidatesCenter[0], centerLonLat[1] - state.candidatesCenter[1]) < 0.08
    ) {
      return;
    }
    state.candidatesCenter = [...centerLonLat];
    const [candidates, questionCatalog] = await Promise.all([
      engine.loadCandidates(state.candidateMode, centerLonLat),
      engine.loadCandidates('catalog-custom', centerLonLat),
    ]);
    state.candidates = candidates;
    state.questionCatalog = questionCatalog;
    state.transformer = engine.makeTransformer(candidates);
  }

  async function recalculate() {
    const mySeq = (state.seq += 1);
    state.recalcCount += 1;
    state.worldFileCache.clear();
    setText(el.error, '');

    try {
      const sceneState = scene.getState();
      await refreshCatalogIfMoved(sceneState.centerLonLat);
      if (mySeq !== state.seq) return;

      const qRow = questionCrsRow();
      if (!qRow) {
        throw new Error(`出題 CRS ${state.questionCrsId} が候補カタログに見つからない`);
      }

      const gcpGeo = sceneState.gcps.map((g) => g.geo);
      const geoLonLats = await engine.unprojectBatch(qRow, gcpGeo);
      if (mySeq !== state.seq) return;
      if (geoLonLats === null) {
        throw new Error(`出題 CRS ${state.questionCrsId} からの逆変換に失敗した`);
      }
      state.geoLonLats = geoLonLats;

      const pixels = sceneState.gcps.map((g) => g.p);
      const result = await runScene({
        pixels,
        geoPoints: geoLonLats,
        yUp: state.yUp,
        chirality: state.chirality,
        candidates: state.candidates,
        transformer: state.transformer,
        questionCrsId: state.questionCrsId,
      });
      if (mySeq !== state.seq) return;

      state.result = result;
      const viewScale = scene.getView()?.scale ?? 0;
      state.fixedMagnification = computeFixedMagnification(
        result.ranked,
        // px per metre = (px per question-CRS unit) / (metres per question-CRS unit)
        viewScale / questionMetresPerUnit(),
      );
      if (
        state.followTop1 ||
        !state.selectedCandidateId ||
        !result.ranked.some((r) => r.id === state.selectedCandidateId)
      ) {
        state.selectedCandidateId = defaultSelectedCandidateId(result.ranked);
      }

      renderDiscrimination();
      renderTransformRecommendation();
      renderRankingTable();
      await updateSelectedOverlay(mySeq);
      setText(el.status, '計算完了');
    } catch (error) {
      if (mySeq !== state.seq) return;
      setText(el.error, error instanceof Error ? error.message : String(error));
      setText(el.status, '計算エラー');
    }
  }

  function scheduleRecalc() {
    state.settled = state.settled.then(() => recalculate());
    return state.settled;
  }

  function scheduleOverlaySelection() {
    const mySeq = (state.seq += 1);
    renderSelectionHighlight();
    state.settled = state.settled.then(() => updateSelectedOverlay(mySeq));
    return state.settled;
  }

  // ---- projectors & presets ------------------------------------------------

  async function switchQuestionProjector(viewLonLat, centerLonLat) {
    await refreshCatalogIfMoved(centerLonLat);
    const qRow = questionCrsRow();
    if (!qRow) {
      throw new Error(`出題 CRS ${state.questionCrsId} が見当たらない`);
    }
    const extraPts = collectLonLatsForProjector(coastline, viewLonLat, centerLonLat);
    projector = await engine.buildAtlasProjector(qRow, coastline, extraPts);
  }

  const presetButtons = [];

  function markPressed(key) {
    for (const button of presetButtons) {
      const pressed = button.dataset.preset === key;
      button.setAttribute('aria-pressed', String(pressed));
      button.classList.toggle('active', pressed);
    }
  }

  function leavePreset() {
    if (state.activePreset === null) return;
    state.activePreset = null;
    markPressed(null);
  }

  function syncControlsFromState(shearDeg = 0) {
    if (el.questionCrs) el.questionCrs.value = state.questionCrsId;
    if (el.candidateMode) el.candidateMode.value = state.candidateMode;
    if (el.yUp) el.yUp.checked = state.yUp;
    if (el.chirality) el.chirality.checked = state.chirality === 'normalize';
    if (el.shear) el.shear.value = String(shearDeg);
    setText(el.shearValue, `${shearDeg}°`);
  }

  async function applyPreset(key) {
    const preset = findPreset(key);
    if (!preset) return;
    state.activePreset = preset.key;
    state.questionCrsId = preset.questionCrsId;
    state.candidateMode = preset.candidateMode;
    state.yUp = preset.yUp;
    state.chirality = preset.chirality;
    state.followTop1 = true;
    state.selectedCandidateId = null;
    state.candidatesCenter = null;

    syncControlsFromState(preset.shearDeg);
    markPressed(preset.key);
    setText(el.status, '計算中...');

    state.applyingPreset = true;
    try {
      await switchQuestionProjector(preset.viewLonLat, preset.centerLonLat);
      const mpu = questionMetresPerUnit();
      scene.batch(() => {
        scene.setMode(preset.mode);
        scene.setProject(projector.project, projector.unproject);
        scene.setFrame({
          width: FRAME_DEFAULT.widthMetres / mpu,
          height: FRAME_DEFAULT.heightMetres / mpu,
          rotation: (FRAME_DEFAULT.rotationDeg * Math.PI) / 180,
          shear: (preset.shearDeg * Math.PI) / 180,
        });
        scene.setCenterLonLat([...preset.centerLonLat]);
        scene.setGcps([...preset.points], {}, {});
      });
      scene.redraw();
      if (scene.getView()) {
        const corners = [
          [preset.viewLonLat.west, preset.viewLonLat.south],
          [preset.viewLonLat.west, preset.viewLonLat.north],
          [preset.viewLonLat.east, preset.viewLonLat.south],
          [preset.viewLonLat.east, preset.viewLonLat.north],
        ].map((pt) => projector.project(pt));
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const [x, y] of corners) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        scene.getView().fitBounds({ minX, maxX, minY, maxY }, 10);
      }
      scene.redraw();
    } finally {
      state.applyingPreset = false;
    }
    await recalculate();
  }

  function schedulePreset(key) {
    state.settled = state.settled.then(() => applyPreset(key));
    return state.settled;
  }

  async function onQuestionCrsChange() {
    leavePreset();
    const prevMpu = questionMetresPerUnit();
    const nextId = el.questionCrs?.value ?? state.questionCrsId;
    const choice = findQuestionCrsChoice(nextId) ?? QUESTION_CRS_CHOICES[0];
    state.questionCrsId = choice.id;
    state.followTop1 = true;
    state.selectedCandidateId = null;

    const currentCenter = scene.getState().centerLonLat;
    const inTokyoLon = currentCenter[0] >= 137.8;
    const wantTokyo = choice.region === 'tokyo';
    const nextCenter = inTokyoLon !== wantTokyo ? [...choice.centerLonLat] : currentCenter;
    const viewLonLat = choice.viewLonLat;

    state.candidatesCenter = null;
    state.applyingPreset = true;
    try {
      await switchQuestionProjector(viewLonLat, nextCenter);
      const nextMpu = questionMetresPerUnit();
      const ratio = prevMpu / nextMpu;
      const curFrame = scene.getState().frame;
      scene.batch(() => {
        scene.setProject(projector.project, projector.unproject);
        scene.setFrame({
          width: curFrame.width * ratio,
          height: curFrame.height * ratio,
        });
        scene.setCenterLonLat(nextCenter);
      });
      if (inTokyoLon !== wantTokyo) {
        scene.zoomToFrame();
      }
    } finally {
      state.applyingPreset = false;
    }
    await recalculate();
  }

  // ---- setup & bindings ----------------------------------------------------

  if (el.questionCrs) {
    clear(el.questionCrs);
    for (const choice of QUESTION_CRS_CHOICES) {
      const option = make('option', '', `${choice.label}（${choice.id}）`);
      option.value = choice.id;
      el.questionCrs.appendChild(option);
    }
  }

  if (el.presetBar) {
    clear(el.presetBar);
    for (const preset of PRESETS) {
      const button = make('button', 'c4h-header-btn', preset.label);
      button.type = 'button';
      button.dataset.preset = preset.key;
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => void schedulePreset(preset.key));
      presetButtons.push(button);
      el.presetBar.appendChild(button);
    }
  }

  if (el.daedalusLink) {
    el.daedalusLink.setAttribute('href', DAEDALUS_DEMO_URL);
  }
  setText(el.version, versionsLine(VERSIONS));

  el.questionCrs?.addEventListener('change', () => {
    state.settled = state.settled.then(() => onQuestionCrsChange());
  });
  el.candidateMode?.addEventListener('change', () => {
    leavePreset();
    state.candidateMode = el.candidateMode.value;
    state.candidatesCenter = null;
    void scheduleRecalc();
  });
  el.shear?.addEventListener('input', () => {
    leavePreset();
    const deg = Number(el.shear.value ?? 0);
    setText(el.shearValue, `${deg}°`);
    scene.setShear((deg * Math.PI) / 180);
  });
  el.yUp?.addEventListener('change', () => {
    leavePreset();
    state.yUp = Boolean(el.yUp.checked);
    void scheduleRecalc();
  });
  el.chirality?.addEventListener('change', () => {
    leavePreset();
    state.chirality = el.chirality.checked ? 'normalize' : 'direct-only';
    void scheduleRecalc();
  });
  el.reset?.addEventListener('click', () => void schedulePreset(PRESETS[0].key));
  el.zoomFrame?.addEventListener('click', () => scene.zoomToFrame());
  el.zoomAll?.addEventListener('click', () => scene.zoomToAll());

  const redraw = () => scene.redraw();
  globalThis.addEventListener?.('resize', redraw);
  if (typeof ResizeObserver !== 'undefined' && el.boardArea) {
    new ResizeObserver(redraw).observe(el.boardArea);
  }

  async function boot() {
    setText(el.status, '初期化中...');
    try {
      await engine.loadEngine();
      await applyPreset(PRESETS[0].key);
      state.ready = true;
    } catch (error) {
      setText(el.error, error instanceof Error ? error.message : String(error));
      setText(el.status, '初期化に失敗しました');
    }
  }

  state.settled = boot();

  return {
    whenSettled: () => state.settled,
    getRecalcCount: () => state.recalcCount,
    applyPreset: schedulePreset,
    selectCandidate: (id) => {
      state.followTop1 = id === defaultSelectedCandidateId(state.result?.ranked);
      state.selectedCandidateId = id;
      return scheduleOverlaySelection();
    },
    scene,
    getState: () => {
      const sceneState = scene.getState();
      return {
        ready: state.ready,
        activePreset: state.activePreset,
        questionCrsId: state.questionCrsId,
        candidateMode: state.candidateMode,
        yUp: state.yUp,
        chirality: state.chirality,
        selectedCandidateId: state.selectedCandidateId,
        overlay: {
          candidateId: state.overlay.candidateId,
          polylineCount: state.overlay.polylines.length,
          rmsMetres: state.overlay.rmsMetres,
          maxResidualMetres: state.overlay.maxResidualMetres,
          magnification: state.overlay.magnification,
        },
        gcps: sceneState.gcps,
        candidateCount: state.candidates.length,
        hasContext: {
          source: ($('source-canvas')?.getContext?.('2d') ?? null) !== null,
          crop: ($('crop-canvas')?.getContext?.('2d') ?? null) !== null,
        },
        result: state.result,
      };
    },
  };
}

if (typeof document !== 'undefined' && document.body?.dataset?.demoAutoInit === 'true') {
  initDemo();
}
