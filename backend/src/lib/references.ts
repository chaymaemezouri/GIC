import { prisma } from './prisma.js';

/** Tables où chaque préfixe est unique. Le compteur seul peut être en retard sur des données déjà créées. */
const REFERENCE_COLUMNS: Record<string, Array<[table: string, column: string]>> = {
  CLI: [['Client', 'reference']],
  AGT: [['Agent', 'reference']],
  MAN: [['Mandant', 'reference']],
  REC: [['Reconnu', 'reference'], ['Payment', 'receiptNo']],
  PRJ: [['Project', 'reference']],
  BIEN: [['Property', 'reference']],
  VNT: [['Sale', 'reference']],
  VTE: [['Sale', 'reference']],
  LOC: [['Rental', 'reference']],
  FRN: [['Supplier', 'reference']],
  ACH: [['Purchase', 'reference']],
  MO: [['Workforce', 'reference']],
  COL: [['InternalStaff', 'reference']],
  ENT: [['Entreprise', 'reference']],
  ENG: [['Engin', 'code']],
  MAT: [['Engin', 'code']],
  PAY: [['Payment', 'receiptNo']],
  BO: [['ArchiveEntry', 'registerNo']],
};

function formatReference(prefix: string, year: number, value: number) {
  return `${prefix}-${year}-${String(value).padStart(6, '0')}`;
}

function suffixOf(reference: string) {
  const n = Number(String(reference).split('-').pop());
  return Number.isFinite(n) ? n : 0;
}

async function highestUsed(prefix: string, year: number) {
  const columns = REFERENCE_COLUMNS[prefix] || [];
  const like = `${prefix}-${year}-%`;
  let highest = 0;
  for (const [table, column] of columns) {
    const rows = await prisma.$queryRawUnsafe<Array<{ reference: string | null }>>(
      `SELECT "${column}" AS reference FROM "${table}" WHERE "${column}" LIKE ?`,
      like,
    );
    for (const row of rows) {
      if (row.reference) highest = Math.max(highest, suffixOf(row.reference));
    }
  }
  return highest;
}

async function referenceTaken(prefix: string, reference: string) {
  const columns = REFERENCE_COLUMNS[prefix] || [];
  for (const [table, column] of columns) {
    const rows = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM "${table}" WHERE "${column}" = ? LIMIT 1`,
      reference,
    );
    if (rows.length) return true;
  }
  return false;
}

export async function nextReference(prefix: string): Promise<string> {
  const year = new Date().getFullYear();
  const highest = await highestUsed(prefix, year);
  await prisma.$executeRawUnsafe(
    `INSERT INTO "Counter" ("id", "prefix", "year", "value")
     VALUES (?, ?, ?, ?)
     ON CONFLICT("prefix", "year") DO UPDATE SET
       "value" = MAX("Counter"."value", excluded."value")`,
    `${prefix}-${year}`,
    prefix,
    year,
    highest,
  );

  for (let attempt = 0; attempt < 200; attempt++) {
    const counter = await prisma.counter.update({
      where: { prefix_year: { prefix, year } },
      data: { value: { increment: 1 } },
    });
    const reference = formatReference(prefix, year, counter.value);
    if (!(await referenceTaken(prefix, reference))) return reference;
  }
  throw new Error('Impossible de générer une référence libre');
}

/** Reçu d'une vente ou d'une location : REC-{référence du contrat}-{n}. Ne réutilise pas la série REC des reconnus. */
export async function nextContractPaymentReceipt(contractReference: string, taken: string[]) {
  const used = new Set(taken.filter(Boolean));
  for (let n = 1; n < used.size + 40; n++) {
    const candidate = `REC-${contractReference}-${n}`;
    if (used.has(candidate)) continue;
    const clash = await prisma.payment.findUnique({ where: { receiptNo: candidate }, select: { id: true } });
    if (!clash) return candidate;
  }
  for (let i = 0; i < 30; i++) {
    const fallback = await nextReference('PAY');
    const clash = await prisma.payment.findUnique({ where: { receiptNo: fallback }, select: { id: true } });
    if (!clash) return fallback;
  }
  throw new Error('Impossible de générer un numéro de reçu');
}
