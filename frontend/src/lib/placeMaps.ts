/** Lien Google Maps : adresse, ou latitude/longitude si les nombres sont en WGS84. */
export function googleMapsUrl(parts: { address?: string | null; city?: string | null; name?: string | null; coordX?: string | null; coordY?: string | null }) {
  const x = Number(parts.coordX);
  const y = Number(parts.coordY);
  if (parts.coordX && parts.coordY && Number.isFinite(x) && Number.isFinite(y) && Math.abs(x) <= 90 && Math.abs(y) <= 180) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${x},${y}`)}`;
  }
  const query = [parts.address, parts.city, parts.name].map((part) => String(part || '').trim()).filter(Boolean).join(', ');
  return query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` : '';
}

/** topoX localise un point X,Y (Lambert / Merchich). */
export function topoxUrl(coordX?: string | null, coordY?: string | null) {
  const x = String(coordX || '').trim();
  const y = String(coordY || '').trim();
  if (!x || !y) return '';
  return `https://topox.ma/?x=${encodeURIComponent(x)}&y=${encodeURIComponent(y)}`;
}
