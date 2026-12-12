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
  let found: Array<{ id: string; reference: string | null; cashAccountId?: string | null }> = [];
  try {
    found = await prisma.$queryRawUnsafe(
      `SELECT id, reference, cashAccountId FROM "SubcontractorPayment" WHERE id IN (${ids.map(() => '?').join(',')})`,
      ...ids,
    );
  } catch {
    found = await prisma.$queryRawUnsafe(
      `SELECT id, reference FROM "SubcontractorPayment" WHERE id IN (${ids.map(() => '?').join(',')})`,
      ...ids,
    );
  }
  const byId = new Map(found.map((row) => [row.id, row]));
  return rows.map((row) => ({
    ...row,
    payments: (row.payments || []).map((pay) => {
      const extra = byId.get(pay.id);
      return {
        ...pay,
        reference: extra?.reference ?? null,
        cashAccountId: extra?.cashAccountId ?? (pay as { cashAccountId?: string | null }).cashAccountId ?? null,
      };
    }),
  }));
}
