/**
 * Number and unit formatting for the Teiresias demo.
 *
 * - Coordinate / large values: never exponential.
 * - RMS / residuals: 2 decimals at 1 m or more, 3 decimals below 1 m;
 *   exponential only below 1e-6.
 */

function groupThousands(text) {
  const negative = text.startsWith('-');
  const body = negative ? text.slice(1) : text;
  const [intPart, fracPart] = body.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}${fracPart === undefined ? '' : `.${fracPart}`}`;
}

/** Coordinates without unit, decimal 2 digits with thousands separators, never exponential. */
export function formatCoordinate(value) {
  if (value === undefined || value === null) return '—';
  if (!Number.isFinite(value)) return String(value);
  return groupThousands(value.toFixed(2));
}

/** RMS / residual in metres: >= 1 m -> 2 decimals, < 1 m -> 3 decimals, only < 1e-6 exponential. */
export function formatMeasure(value) {
  if (value === undefined || value === null) return '—';
  if (!Number.isFinite(value)) return String(value);
  const abs = Math.abs(value);
  if (abs !== 0 && abs < 1e-6) return value.toExponential(2);
  return abs >= 1 ? groupThousands(value.toFixed(2)) : value.toFixed(3);
}

/** Concise unit label for the ranking table. */
export function formatUnit(unit) {
  const name = unit?.name;
  if (!name) return '—';
  if (name === 'metre') return 'm';
  if (name.startsWith('yard')) return 'yard';
  return name;
}

/** Ratio (`score[compared] / score[1st]`): never exponential. */
export function formatRatio(ratio) {
  if (ratio === null || ratio === undefined) return '—';
  if (!Number.isFinite(ratio)) return '∞';
  if (ratio >= 100) return groupThousands(ratio.toFixed(0));
  return ratio.toFixed(2);
}
