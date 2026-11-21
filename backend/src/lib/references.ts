import { prisma } from './prisma.js';

export async function nextReference(prefix: string): Promise<string> {
  const year = new Date().getFullYear();
  const counter = await prisma.counter.upsert({
    where: { prefix_year: { prefix, year } },
    create: { id: `${prefix}-${year}`, prefix, year, value: 1 },
    update: { value: { increment: 1 } },
  });
  const padded = String(counter.value).padStart(6, '0');
  return `${prefix}-${year}-${padded}`;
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
