/**
 * Demo presets (data only — never touches the DOM).
 * Each preset names the state it constructs and the expected result to demonstrate.
 */
import { BASE_GCPS, FRAME_DEFAULT, INITIAL_VIEW_LONLAT, TOKYO_VIEW_LONLAT } from './scenes.js';

export const PRESETS = Object.freeze([
  Object.freeze({
    key: 'kyoto',
    label: '京都（VI 系）',
    questionCrsId: 'EPSG:6674',
    centerLonLat: FRAME_DEFAULT.centerLonLat,
    viewLonLat: INITIAL_VIEW_LONLAT,
    shearDeg: 0,
    mode: 'warp',
    yUp: false,
    chirality: 'normalize',
    candidateMode: 'catalog-custom',
    points: BASE_GCPS,
  }),
  Object.freeze({
    key: 'tokyo',
    label: '東京（IX 系）',
    questionCrsId: 'EPSG:6677',
    centerLonLat: Object.freeze([139.75, 35.55]),
    viewLonLat: TOKYO_VIEW_LONLAT,
    shearDeg: 0,
    mode: 'warp',
    yUp: false,
    chirality: 'normalize',
    candidateMode: 'catalog-custom',
    points: BASE_GCPS,
  }),
  Object.freeze({
    key: 'historical-grid',
    label: '戦前の市街図（B 帯・yard）',
    questionCrsId: 'UTJCP:ZONE-B',
    centerLonLat: FRAME_DEFAULT.centerLonLat,
    viewLonLat: INITIAL_VIEW_LONLAT,
    shearDeg: 0,
    mode: 'warp',
    yUp: false,
    chirality: 'normalize',
    candidateMode: 'catalog-custom',
    points: BASE_GCPS,
  }),
  Object.freeze({
    key: 'unnormalized',
    label: '正規化なし（画素の y は下向き）',
    questionCrsId: 'EPSG:6674',
    centerLonLat: FRAME_DEFAULT.centerLonLat,
    viewLonLat: INITIAL_VIEW_LONLAT,
    shearDeg: 0,
    mode: 'warp',
    yUp: false,
    chirality: 'direct-only',
    candidateMode: 'catalog-custom',
    points: BASE_GCPS,
  }),
]);

export function findPreset(key) {
  return PRESETS.find((preset) => preset.key === key);
}
