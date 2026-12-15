/** Lambert Maroc (Merchich), mêmes paramètres que topoX, puis passage en GPS. */

type Zone = { lat0: number; k0: number; x0: number; y0: number };

const ZONES: Record<'N' | 'S' | 'SN' | 'SS', Zone> = {
  N: { lat0: 33.3, k0: 0.999625769, x0: 500000, y0: 300000 },
  S: { lat0: 29.7, k0: 0.999615596, x0: 500000, y0: 300000 },
  SN: { lat0: 26.1, k0: 0.999616304, x0: 1200000, y0: 400000 },
  SS: { lat0: 22.5, k0: 0.999616437, x0: 1500000, y0: 400000 },
};

const A = 6378249.2;
const B = 6356515;
const E2 = (A * A - B * B) / (A * A);
const E = Math.sqrt(E2);
const LON0 = -5.4;
const WGS_A = 6378137;
const WGS_E2 = 0.00669437999014;

function rad(deg: number) {
  return (deg * Math.PI) / 180;
}

function deg(value: number) {
  return (value * 180) / Math.PI;
}

export function parseCoord(value?: string | number | null) {
  const raw = String(value ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function tOf(phi: number) {
  const s = Math.sin(phi);
  return Math.tan(Math.PI / 4 - phi / 2) / ((1 - E * s) / (1 + E * s)) ** (E / 2);
}

function lambertInverse(x: number, y: number, zone: Zone) {
  const phi0 = rad(zone.lat0);
  const n = Math.sin(phi0);
  const m0 = Math.cos(phi0) / Math.sqrt(1 - E2 * Math.sin(phi0) ** 2);
  const t0 = tOf(phi0);
  const F = m0 / (n * t0 ** n);
  const rho0 = A * F * zone.k0 * t0 ** n;
  const xp = x - zone.x0;
  const yp = rho0 - (y - zone.y0);
  const rho = Math.sign(n) * Math.hypot(xp, yp);
  const theta = Math.atan2(xp, yp);
  const ti = (rho / (A * F * zone.k0)) ** (1 / n);
  let phi = Math.PI / 2 - 2 * Math.atan(ti);
  for (let i = 0; i < 12; i += 1) {
    const s = Math.sin(phi);
    const next = Math.PI / 2 - 2 * Math.atan(ti * ((1 - E * s) / (1 + E * s)) ** (E / 2));
    if (Math.abs(next - phi) < 1e-12) {
      phi = next;
      break;
    }
    phi = next;
  }
  return { lat: deg(phi), lon: LON0 + deg(theta / n) };
}

function toWgs84(lat: number, lon: number) {
  const phi = rad(lat);
  const lam = rad(lon);
  const n = A / Math.sqrt(1 - E2 * Math.sin(phi) ** 2);
  const x = n * Math.cos(phi) * Math.cos(lam) + 31;
  const y = n * Math.cos(phi) * Math.sin(lam) + 146;
  const z = n * (1 - E2) * Math.sin(phi) + 47;
  const b = WGS_A * Math.sqrt(1 - WGS_E2);
  const ep2 = (WGS_A * WGS_A - b * b) / (b * b);
  const p = Math.hypot(x, y);
  const th = Math.atan2(WGS_A * z, b * p);
  const lat2 = Math.atan2(z + ep2 * b * Math.sin(th) ** 3, p - WGS_E2 * WGS_A * Math.cos(th) ** 3);
  return { lat: deg(lat2), lon: deg(Math.atan2(y, x)) };
}

function inMorocco(lat: number, lon: number) {
  return lat >= 20 && lat <= 36.2 && lon >= -17.5 && lon <= 0;
}

function fromZone(x: number, y: number, key: keyof typeof ZONES) {
  const clarke = lambertInverse(x, y, ZONES[key]);
  const wgs = toWgs84(clarke.lat, clarke.lon);
  return inMorocco(wgs.lat, wgs.lon) ? wgs : null;
}

/** X,Y Lambert → latitude, longitude. Les degrés déjà saisis sont conservés. */
export function lambertToWgs84(coordX?: string | number | null, coordY?: string | number | null) {
  const x = parseCoord(coordX);
  const y = parseCoord(coordY);
  if (x == null || y == null) return null;
  if (Math.abs(x) <= 90 && Math.abs(y) <= 180) return { lat: x, lon: y };
  if (x >= 1400000) return fromZone(x, y, 'SS');
  if (x >= 1000000) return fromZone(x, y, 'SN');
  const north = fromZone(x, y, 'N');
  const south = fromZone(x, y, 'S');
  if (north && north.lat >= 31.5) return north;
  if (south && south.lat < 31.5) return south;
  return north || south;
}

export function googleMapsUrl(parts: { address?: string | null; city?: string | null; name?: string | null; coordX?: string | null; coordY?: string | null }) {
  const point = lambertToWgs84(parts.coordX, parts.coordY);
  if (point) {
    return `https://www.google.com/maps/search/?api=1&query=${point.lat.toFixed(7)},${point.lon.toFixed(7)}`;
  }
  const query = [parts.address, parts.city, parts.name].map((part) => String(part || '').trim()).filter(Boolean).join(', ');
  return query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` : '';
}

/** Vue satellite du même point. topoX.ma ignore les coordonnées dans le lien et ouvre toujours la carte par défaut. */
export function topoxUrl(coordX?: string | null, coordY?: string | null) {
  const point = lambertToWgs84(coordX, coordY);
  if (!point) return '';
  return `https://www.google.com/maps?q=${point.lat.toFixed(7)},${point.lon.toFixed(7)}&t=k&z=18`;
}
