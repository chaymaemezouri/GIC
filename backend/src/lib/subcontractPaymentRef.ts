import { prisma } from './prisma.js';

export async function ensureSubcontractPaymentReference() {
  try {
    await prisma.$executeRawUnsafe('ALTER TABLE "SubcontractorPayment" ADD COLUMN reference TEXT');
  } catch {
    /* colonne déjà présente */
  }
}

export async function saveSubcontractPaymentReference(id: string, reference: string | null) {
  await ensureSubcontractPaymentReference();
  await prisma.$executeRawUnsafe(
    'UPDATE "SubcontractorPayment" SET reference = ? WHERE id = ?',
    reference,
    id,
  );
}

export async function attachSubcontractPaymentRefs<T extends { payments?: Array<{ id: string }> | null }>(rows: T[]) {
  const ids = rows.flatMap((row) => (row.payments || []).map((pay) => pay.id));
  if (!ids.length) return rows;
  await ensureSubcontractPaymentReference();
  const found = await prisma.$queryRawUnsafe<Array<{ id: string; reference: string | null }>>(
    `SELECT id, reference FROM "SubcontractorPayment" WHERE id IN (${ids.map(() => '?').join(',')})`,
    ...ids,
  );
  const byId = new Map(found.map((row) => [row.id, row.reference || null]));
  return rows.map((row) => ({
    ...row,
    payments: (row.payments || []).map((pay) => ({ ...pay, reference: byId.get(pay.id) ?? null })),
  }));
}
