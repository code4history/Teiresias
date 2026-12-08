/**
 * Question CRSs, default crop geometry, map bounds, and place labels for the demo.
 * Data only — never touches DOM or engines.
 */

export const IMAGE_SIZE = Object.freeze({ width: 640, height: 480 });

export const BASE_GCPS = Object.freeze([
  Object.freeze([110, 90]),
  Object.freeze([530, 70]),
  Object.freeze([560, 380]),
  Object.freeze([140, 410]),
  Object.freeze([330, 220]),
]);

export const INITIAL_VIEW_LONLAT = Object.freeze({
  west: 133.3,
  south: 33.1,
  east: 137.5,
  north: 36.0,
});

export const TOKYO_VIEW_LONLAT = Object.freeze({
  west: 137.8,
  south: 34.3,
  east: 141.8,
  north: 36.9,
});

export const FRAME_DEFAULT = Object.freeze({
  centerLonLat: Object.freeze([135.4, 34.65]),
  widthMetres: 220000,
  heightMetres: 165000,
  rotationDeg: 8,
  shearDeg: 0,
});

export const PLACE_LABELS = Object.freeze([
  Object.freeze({ lonLat: Object.freeze([135.75, 35.78]), text: '若狭湾' }),
  Object.freeze({ lonLat: Object.freeze([136.72, 34.72]), text: '伊勢湾' }),
  Object.freeze({ lonLat: Object.freeze([135.18, 34.47]), text: '大阪湾' }),
  Object.freeze({ lonLat: Object.freeze([134.82, 34.3]), text: '淡路島' }),
  Object.freeze({ lonLat: Object.freeze([135.75, 34.0]), text: '紀伊半島' }),
  Object.freeze({ lonLat: Object.freeze([133.9, 33.75]), text: '四国' }),
  Object.freeze({ lonLat: Object.freeze([139.85, 35.55]), text: '東京湾' }),
  Object.freeze({ lonLat: Object.freeze([140.25, 35.2]), text: '房総半島' }),
  Object.freeze({ lonLat: Object.freeze([139.4, 35.2]), text: '相模湾' }),
]);

/** Question CRSs offered in the dropdown; every entry is in Atlas's regional catalog. */
export const QUESTION_CRS_CHOICES = Object.freeze([
  Object.freeze({
    id: 'EPSG:6674',
    label: '平面直角 VI 系（JGD2011）',
    region: 'kansai',
    centerLonLat: Object.freeze([135.4, 34.65]),
    viewLonLat: INITIAL_VIEW_LONLAT,
  }),
  Object.freeze({
    id: 'EPSG:30166',
    label: '平面直角 VI 系（旧日本測地系）',
    region: 'kansai',
    centerLonLat: Object.freeze([135.4, 34.65]),
    viewLonLat: INITIAL_VIEW_LONLAT,
  }),
  Object.freeze({
    id: 'UTJCP:ZONE-B',
    label: '歴史グリッド B 帯（yard）',
    region: 'kansai',
    centerLonLat: Object.freeze([135.4, 34.65]),
    viewLonLat: INITIAL_VIEW_LONLAT,
  }),
  Object.freeze({
    id: 'EPSG:6677',
    label: '平面直角 IX 系（JGD2011・関東）',
    region: 'tokyo',
    centerLonLat: Object.freeze([139.75, 35.55]),
    viewLonLat: TOKYO_VIEW_LONLAT,
  }),
]);

export function findQuestionCrsChoice(id) {
  return QUESTION_CRS_CHOICES.find((choice) => choice.id === id);
}

/** Relative link to the Daedalus demo (same site layout for local/CI preview and Pages). */
export const DAEDALUS_DEMO_URL = '../../Daedalus/demo/worldfile-fit.html';
