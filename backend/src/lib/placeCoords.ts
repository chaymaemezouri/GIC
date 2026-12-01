import { prisma } from './prisma.js';
import { getWorkspaceId } from './workspace.js';

export const PLACE_TABLES = ['Location', 'Project', 'Property', 'Chantier'] as const;
export type PlaceTable = (typeof PLACE_TABLES)[number];

function normalizeCoord(value: unknown) {
  return String(value ?? '').trim().replace(/\s/g, '').replace(',', '.');
}

function isCoord(value: string) {
  return /^-?\d+(\.\d+)?$/.test(value);
}

/** Vide autorisé. Sinon X et Y ensemble, nombres décimaux. */
export function readCoordPair(body: Record<string, unknown>) {
  const coordX = normalizeCoord(body.coordX);
  const coordY = normalizeCoord(body.coordY);
  if (!coordX && !coordY) return { coordX: null, coordY: null, error: null as string | null };
  if (!coordX || !coordY) {
    return { coordX: null, coordY: null, error: 'Indiquez les deux coordonnées X et Y, ou laissez-les vides.' };
  }
  if (!isCoord(coordX) || !isCoord(coordY)) {
    return { coordX: null, coordY: null, error: 'Coordonnées invalides.' };
  }
  return { coordX, coordY, error: null as string | null };
}

export async function savePlaceCoords(table: PlaceTable, id: string, coordX: string | null, coordY: string | null) {
  await prisma.$executeRawUnsafe(
    `UPDATE "${table}" SET coordX = ?, coordY = ? WHERE id = ? AND workspaceId = ?`,
    coordX,
    coordY,
    id,
    getWorkspaceId(),
  );
}

export async function attachPlaceCoords<T extends { id: string }>(table: PlaceTable, rows: T[]) {
  const ids = [...new Set(rows.map((row) => row.id).filter(Boolean))];
  if (!ids.length) return rows;
  try {
    const found = await prisma.$queryRawUnsafe(
      `SELECT id, coordX, coordY FROM "${table}" WHERE workspaceId = ? AND id IN (${ids.map(() => '?').join(',')})`,
      getWorkspaceId(),
      ...ids,
    ) as { id: string; coordX: string | null; coordY: string | null }[];
    const byId = new Map(found.map((row) => [row.id, row]));
    for (const row of rows) {
      const hit = byId.get(row.id);
      Object.assign(row, { coordX: hit?.coordX || null, coordY: hit?.coordY || null });
    }
  } catch {
    for (const row of rows) Object.assign(row, { coordX: null, coordY: null });
  }
  return rows;
}
