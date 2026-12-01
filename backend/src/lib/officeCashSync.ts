import { prisma } from './prisma.js';

let ready: Promise<void> | null = null;

async function hasColumn(table: string, column: string) {
  const rows = await prisma.$queryRawUnsafe<{ name: string }[]>(`PRAGMA table_info("${table}")`);
  return rows.some((row) => row.name === column);
}

async function addColumn(table: string, column: string) {
  if (await hasColumn(table, column)) return;
  await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ADD COLUMN "${column}" TEXT`);
}

export function ensureOfficeCashColumns() {
  if (!ready) {
    ready = (async () => {
      await addColumn('OfficeCashMovement', 'sourceType');
      await addColumn('OfficeCashMovement', 'sourceId');
      await addColumn('OfficeCashMovement', 'sourceParent');
      await addColumn('InternalStaffSalaryRecord', 'paymentMode');
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

export type OfficeCashInput = {
  sourceType: string;
  sourceId: string;
  sourceParent?: string | null;
  workspaceId?: string | null;
  mode?: string | null;
  direction: 'entree' | 'sortie';
  amount: number;
  date: Date;
  designation: string;
  purpose: 'chantier' | 'travail' | 'aleatoire' | 'alimentation';
  chantierId?: string | null;
  remark?: string | null;
  createdBy?: string | null;
};

export async function removeOfficeCash(sourceType: string, sourceId: string) {
  await ensureOfficeCashColumns();
  await prisma.$executeRawUnsafe(
    `DELETE FROM OfficeCashMovement WHERE sourceType = ? AND sourceId = ?`,
    sourceType,
    sourceId,
  );
}

export async function clearOfficeCashParent(sourceParent: string) {
  await ensureOfficeCashColumns();
  await prisma.$executeRawUnsafe(
    `DELETE FROM OfficeCashMovement WHERE sourceParent = ?`,
    sourceParent,
  );
}

/** La caisse est saisie à la main. Les autres modules ne créent plus de lignes. */
export async function syncOfficeCash(_input: OfficeCashInput) {
  await ensureOfficeCashColumns();
}
