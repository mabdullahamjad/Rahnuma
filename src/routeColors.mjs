const COLORS = Object.freeze({
  red: '#E31B23',
  orange: '#F28C00',
  blue: '#1976D2',
  green: '#2E9B4B',
  feeder: Object.freeze({
    1: '#123A8C', 2: '#17C9D2', 3: '#B73168', 4: '#E64A8D',
    5: '#F28C00', 6: '#FF6F61', 7: '#75E62A',
  }),
  feederPalette: Object.freeze(['#6B5FB5', '#008A8A', '#C06B2E', '#397A55', '#587DA8']),
  other: '#64748B',
});

/** @param {{code?: string; name?: string|null; network?: string|null}|null|undefined} route */
export function routeColor(route) {
  const code = String(route?.code || '').toUpperCase().replace(/\s/g, '');
  const name = String(route?.name || '').toLowerCase();
  const match = code.match(/^(RED|ORANGE|BLUE|GREEN)(?:[-_].*)?$/) || name.match(/\b(red|orange|blue|green) line\b/);
  if (match) return COLORS[match[1].toLowerCase()];

  const feeder = code.match(/^FR-?0?(\d+)(?:[A-Z])?$/) || code.match(/^FRB-?0?(\d+)(?:[A-Z])?$/) || code.match(/^FRG-?0?(\d+)(?:[A-Z])?$/);
  if (feeder) {
    const number = Number(feeder[1]);
    return COLORS.feeder[number] || COLORS.feederPalette[(number - 1) % COLORS.feederPalette.length];
  }
  if (/^(ST|ST-|ST_)/.test(code)) return '#8B6F47';
  return COLORS.other;
}

export function routeFamily(route) {
  const code = String(route?.code || '').toUpperCase();
  const network = String(route?.network || '').toLowerCase();
  const name = String(route?.name || '').toLowerCase();
  if (/^(RED|ORANGE|BLUE|GREEN)(?:[-_]|$)/.test(code) || /metrobus/.test(network) || /\b(red|orange|blue|green) line\b/.test(name)) return 'metrobus';
  if (/rawalpindi electric bus/.test(network)) return 'rawalpindi-electric';
  if (/^(FR|FRB|FRG|ST)-?/i.test(code) || /islamabad electric feeder|cda feeder/.test(network)) return 'islamabad';
  return 'hidden';
}

/** Public catalogue eligibility is deliberately narrower than the internal source dataset. */
export function isPublicRoute(route) {
  if (!route?.public_catalogue || !['operational', 'unverified'].includes(route.status)) return false;
  return ['metrobus', 'islamabad', 'rawalpindi-electric'].includes(routeFamily(route));
}

export const routeColors = COLORS;
