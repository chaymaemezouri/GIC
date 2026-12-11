export type HierarchyFloor = {
  name?: string | null;
  lot?: {
    name?: string | null;
    bloc?: {
      name?: string | null;
      tranche?: { name?: string | null } | null;
    } | null;
  } | null;
} | null | undefined;

/** Tranche › bloc › lot › étage. Vide si le bien n’est pas rattaché. */
export function propertyHierarchyPath(floor: HierarchyFloor) {
  if (!floor) return '';
  return [floor.lot?.bloc?.tranche?.name, floor.lot?.bloc?.name, floor.lot?.name, floor.name]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(' › ');
}
