import { Router, type Request, type Response } from 'express';
import { prisma } from '../lib/prisma.js';
import { nextContractPaymentReceipt, nextReference } from '../lib/references.js';
import { printUserName, requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { audit } from '../lib/audit.js';
import {
  assertUniquePaymentRefs,
  normalizePaymentRef,
  uniquePaymentViolationMessage,
} from '../lib/uniqueness.js';
import { notifyAllAdmins } from '../lib/notifications.js';
import { sendExcel } from '../lib/exportExcel.js';
import { sendPdfTable } from '../lib/exportPdf.js';
import { assertBankAccount, removeAutomaticMovement, syncEncaissementMovement } from '../lib/cashSync.js';
import { upload } from '../lib/upload.js';
import { DEMO_WORKSPACE, runWithWorkspace } from '../lib/workspace.js';
import { entityTypeVariants } from '../lib/documentEntity.js';
import { addMonths, monthKey, monthLabelFr, startOfMonth } from '../lib/rentMonths.js';
import {
  attachCoClients,
  formatPartyNames,
  propertyReceiptSelect,
  markParties,
  rentalSearchExtras,
  resolvePartyIds,
  saleSearchExtras,
  savePartyIds,
} from '../lib/dealParties.js';

const router = Router();
router.use(requireAuth);
router.use(requirePermission);

const SCHEDULE_KINDS = ['mensuel', 'trimestriel', 'semestriel', 'annuel', 'versement'] as const;

async function duplicatePaymentRefMessage(refs: { operationNo?: string | null; internalRef?: string | null; excludeId?: string }) {
  try {
    await assertUniquePaymentRefs(refs);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : "Ce N° d'opération existe déjà";
  }
}

function versementOperationNoError(operationType: unknown, operationNo: unknown) {
  if (String(operationType || '').toLowerCase() !== 'versement') return null;
  if (normalizePaymentRef(operationNo == null ? null : String(operationNo))) return null;
  return "Le numéro d'opération est obligatoire pour un versement.";
}
const SCHEDULE_KIND_MONTHS: Record<(typeof SCHEDULE_KINDS)[number], number> = {
  mensuel: 1,
  trimestriel: 3,
  semestriel: 6,
  annuel: 12,
  versement: 1,
};

function scheduleKindOf(value: unknown) {
  const kind = String(value || '');
  return (SCHEDULE_KINDS as readonly string[]).includes(kind) ? kind : null;
}

async function saveScheduleKind(id: string, kind: string | null) {
  await prisma.$executeRawUnsafe('UPDATE PaymentSchedule SET kind = ? WHERE id = ?', kind, id);
}

async function attachScheduleKinds<T extends { id: string }>(rows: T[]) {
  if (!rows.length) return rows;
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(',');
  const kinds = await prisma.$queryRawUnsafe<{ id: string; kind: string | null }[]>(
    `SELECT id, kind FROM PaymentSchedule WHERE id IN (${placeholders})`,
    ...ids,
  );
  const byId = new Map(kinds.map((row) => [row.id, row.kind]));
  return rows.map((row) => ({ ...row, kind: byId.get(row.id) || null }));
}

async function syncPropertyOccupancy(propertyId: string) {
  const [sale, rental] = await Promise.all([
    prisma.sale.findFirst({
      where: { propertyId, status: { notIn: ['résiliée', 'annulée'] } },
      orderBy: { updatedAt: 'desc' },
    }),
    prisma.rental.findFirst({
      where: { propertyId, status: { notIn: ['terminée'] } },
      orderBy: { updatedAt: 'desc' },
    }),
  ]);
  let status = 'disponible';
  if (sale) status = sale.status === 'brouillon' ? 'réservé' : 'vendu';
  else if (rental) status = 'loué';
  await prisma.property.update({ where: { id: propertyId }, data: { status } });
}

function occupancyFromBody(raw: unknown) {
  const value = String(raw || '').trim();
  if (['disponible', 'réservé', 'vendu', 'loué'].includes(value)) return value;
  return null;
}

function occupancyForDeal(deal: 'vente' | 'location', raw: unknown) {
  const status = occupancyFromBody(raw);
  if (deal === 'location') {
    if (status === 'vendu') return 'disponible';
    return status || 'loué';
  }
  if (status === 'loué') return 'disponible';
  return status || 'vendu';
}

async function activeSaleOf(propertyId: string) {
  return prisma.sale.findFirst({
    where: { propertyId, status: { notIn: ['annulée', 'résiliée'] } },
    select: { id: true, status: true },
  });
}

/** Un bien à vendre ou déjà vendu ne se loue pas. */
async function rentalRefusal(propertyId: string, mode: 'create' | 'edit') {
  const property = await prisma.property.findUnique({
    where: { id: propertyId },
    select: { status: true, type: true },
  });
  if (!property) return 'Bien introuvable';
  const sale = await activeSaleOf(propertyId);
  const sold = property.status === 'vendu' || (!!sale && sale.status !== 'brouillon');
  if (sold) {
    return mode === 'edit'
      ? 'Bien vendu — la location ne se modifie pas.'
      : 'Bien vendu — location impossible.';
  }
  if (mode === 'create' && (property.type === 'vente' || sale)) {
    return 'Ce bien est à vendre — location impossible.';
  }
  return '';
}

async function applyPropertyOccupancy(propertyId: string, explicit?: unknown, deal: 'vente' | 'location' = 'vente') {
  const status = occupancyFromBody(explicit) ? occupancyForDeal(deal, explicit) : null;
  if (status) {
    await prisma.property.update({ where: { id: propertyId }, data: { status } });
    return;
  }
  await syncPropertyOccupancy(propertyId);
}

function rentMonthSettled(row: { status: string; amount: number; payments?: { amount: number }[] }) {
  if (row.status === 'paid') return true;
  const paid = schedulePaidTotal(row.payments || []);
  return paid + 0.01 >= Number(row.amount || 0);
}

/** Un seul mois ouvert : le suivant n’est créé que lorsque le mois en cours est soldé. */
async function syncRentalMonthSchedules(
  rentalId: string,
  opts?: { startDate?: Date | null; endDate?: Date | null; monthlyRent?: number },
) {
  const rental = await prisma.rental.findUnique({ where: { id: rentalId } });
  if (!rental) return [];

  const start = startOfMonth(opts?.startDate ?? rental.startDate ?? rental.contractDate ?? rental.createdAt);
  const end = opts?.endDate !== undefined ? opts.endDate : rental.endDate;
  const endMonth = end ? startOfMonth(end) : null;
  const rent = Number(opts?.monthlyRent ?? rental.monthlyRent);

  let existing = await prisma.paymentSchedule.findMany({
    where: { rentalId },
    include: { payments: true },
    orderBy: { dueDate: 'asc' },
  });
  const rentalPayments = await prisma.payment.findMany({
    where: { rentalId },
    select: { amount: true, scheduleId: true },
  });

  let guard = 0;
  while (guard < 36) {
    guard += 1;
    const covered = coverSchedules(existing, rentalPayments);
    const open = covered.find((month) => month.reste > 0.01);
    if (open) break;
    const last = existing[existing.length - 1];
    const next = last ? addMonths(startOfMonth(new Date(last.dueDate)), 1) : start;
    const withinLease = !endMonth || next.getTime() <= endMonth.getTime();
    const alreadyThere = existing.some((row) => monthKey(startOfMonth(new Date(row.dueDate))) === monthKey(next));
    if (!withinLease || alreadyThere) break;
    const created = await prisma.paymentSchedule.create({
      data: {
        rentalId,
        dueDate: next,
        amount: rent,
        label: `Loyer ${monthLabelFr(next)}`,
        status: 'pending',
      },
      include: { payments: true },
    });
    existing.push(created);
  }

  const stillOpen = coverSchedules(existing, rentalPayments).find((month) => month.reste > 0.01);
  if (stillOpen && Math.abs(Number(stillOpen.amount) - rent) > 0.01) {
    const linked = schedulePaidTotal(existing.find((row) => row.id === stillOpen.id)?.payments || []);
    if (linked <= 0.001) {
      await prisma.paymentSchedule.update({
        where: { id: stillOpen.id },
        data: { amount: rent, label: stillOpen.label || `Loyer ${monthLabelFr(new Date(stillOpen.dueDate || start))}` },
      });
    }
  }

  return recalculateRentalBalances(rentalId);
}

function roundMad(n: number) {
  return Math.round(Number(n || 0) * 100) / 100;
}

function schedulePaidTotal(payments: Array<{ amount: number }>) {
  return roundMad(payments.reduce((sum, pay) => sum + Number(pay.amount || 0), 0));
}

type RentMoney = { amount: number; scheduleId?: string | null };

/** L’argent lié à un mois d’abord, puis les paiements libres sur les mois dans l’ordre. */
function coverSchedules<T extends { id: string; amount: number; dueDate?: Date | string | null }>(
  schedules: T[],
  payments: RentMoney[],
) {
  const months = [...schedules].sort(
    (a, b) => new Date(a.dueDate || 0).getTime() - new Date(b.dueDate || 0).getTime(),
  );
  const ids = new Set(months.map((month) => month.id));
  const linked = new Map<string, number>();
  let loose = 0;
  for (const pay of payments) {
    const amount = Number(pay.amount || 0);
    if (!(amount > 0)) continue;
    if (pay.scheduleId && ids.has(pay.scheduleId)) {
      linked.set(pay.scheduleId, roundMad((linked.get(pay.scheduleId) || 0) + amount));
    } else {
      loose = roundMad(loose + amount);
    }
  }
  return months.map((month) => {
    let paid = roundMad(linked.get(month.id) || 0);
    const due = Number(month.amount || 0);
    if (paid + 0.01 < due && loose > 0) {
      const take = roundMad(Math.min(due - paid, loose));
      paid = roundMad(paid + take);
      loose = roundMad(Math.max(0, loose - take));
    }
    return { ...month, paidAmount: paid, reste: roundMad(Math.max(0, due - paid)) };
  });
}

function scheduleStatusFromPaid(amount: number, paid: number) {
  if (paid <= 0.001) return 'pending' as const;
  if (paid + 0.01 >= amount) return 'paid' as const;
  return 'partial' as const;
}

async function refreshScheduleFromPayments(scheduleId: string) {
  const schedule = await prisma.paymentSchedule.findUnique({
    where: { id: scheduleId },
    include: { payments: true },
  });
  if (!schedule) return null;
  const paid = schedulePaidTotal(schedule.payments);
  const status = scheduleStatusFromPaid(schedule.amount, paid);
  return prisma.paymentSchedule.update({
    where: { id: scheduleId },
    data: {
      status,
      paidAt: status === 'paid' ? (schedule.paidAt || new Date()) : null,
    },
    include: { payments: { orderBy: { date: 'desc' } } },
  });
}

async function recalculateRentalBalances(rentalId: string) {
  const [schedules, payments] = await Promise.all([
    prisma.paymentSchedule.findMany({
      where: { rentalId },
      include: { payments: true },
    }),
    prisma.payment.findMany({
      where: { rentalId },
      select: { amount: true, scheduleId: true },
    }),
  ]);
  const covered = coverSchedules(schedules, payments);
  let remaining = 0;
  for (const row of covered) {
    const status = scheduleStatusFromPaid(row.amount, row.paidAmount);
    const current = schedules.find((item) => item.id === row.id);
    if (current && (status !== current.status || (status === 'paid') !== !!current.paidAt)) {
      await prisma.paymentSchedule.update({
        where: { id: row.id },
        data: {
          status,
          paidAt: status === 'paid' ? (current.paidAt || new Date()) : null,
        },
      });
    }
    remaining += row.reste;
  }

  const totalPaid = roundMad(payments.reduce((sum, pay) => sum + Number(pay.amount || 0), 0));

  await prisma.rental.update({
    where: { id: rentalId },
    data: {
      totalPaid,
      remaining: roundMad(remaining),
    },
  });
  return prisma.paymentSchedule.findMany({
    where: { rentalId },
    orderBy: { dueDate: 'asc' },
    include: { payments: { orderBy: { date: 'desc' } } },
  });
}

async function overdueSaleIds() {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const rows = await prisma.paymentSchedule.findMany({
    where: { saleId: { not: null }, dueDate: { lt: start } },
    select: { saleId: true, amount: true, payments: { select: { amount: true } } },
  });
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row.saleId) continue;
    const paid = row.payments.reduce((sum, pay) => sum + Number(pay.amount || 0), 0);
    const amount = Number(row.amount || 0);
    if (amount > 0 && paid + 0.01 < amount) ids.add(row.saleId);
  }
  return [...ids];
}

const SALE_PAYMENT_MODE_ALIASES: Record<string, string[]> = {
  especes: ['especes', 'espèces', 'espece'],
  virement_national: ['virement_national', 'virement'],
  virement_international: ['virement_international'],
  cheque: ['cheque', 'chèque'],
  carte: ['carte'],
  mandat: ['mandat'],
  versement: ['versement'],
};

async function saleIdsByPaymentMode(mode: string) {
  const aliases = SALE_PAYMENT_MODE_ALIASES[mode];
  if (!aliases) return [];
  const rows = await prisma.payment.findMany({
    where: { saleId: { not: null }, operationType: { in: aliases } },
    select: { saleId: true },
    distinct: ['saleId'],
  });
  return rows.map((row) => row.saleId).filter((id): id is string => !!id);
}

async function buildSaleWhere(q: string, status: string, clientId: string, projectId = '', propertyId = '', pay = '', mode = '', plan = '') {
  const { nameHits, partyOfClient } = await saleSearchExtras(q, clientId);
  return {
    AND: [
      q
        ? {
            OR: [
              { reference: { contains: q } },
              { client: { lastName: { contains: q } } },
              { client: { firstName: { contains: q } } },
              { client: { reference: { contains: q } } },
              { property: { name: { contains: q } } },
              { property: { reference: { contains: q } } },
              { property: { city: { contains: q } } },
              { property: { project: { name: { contains: q } } } },
              { status: { contains: q } },
              { client: { email: { contains: q } } },
              { client: { phone1: { contains: q } } },
              { client: { identityNumber: { contains: q } } },
              { client: { agent: { firstName: { contains: q } } } },
              { client: { agent: { lastName: { contains: q } } } },
              ...(nameHits.length ? [{ id: { in: nameHits } }] : []),
            ],
          }
        : {},
      status ? { status } : {},
      clientId
        ? { OR: [{ clientId }, ...(partyOfClient.length ? [{ id: { in: partyOfClient } }] : [])] }
        : {},
      projectId ? { property: propertyProjectWhere(projectId) } : {},
      propertyId ? { propertyId } : {},
      pay === 'retard' ? { id: { in: await overdueSaleIds() } } : {},
      mode ? { id: { in: await saleIdsByPaymentMode(mode) } } : {},
      plan === 'echeancier' || plan === 'avance' ? { paymentPlan: plan } : {},
    ],
  };
}

function saleListFilters(req: { query: Record<string, unknown> }) {
  return {
    q: String(req.query.q || '').trim(),
    status: String(req.query.status || ''),
    clientId: String(req.query.clientId || ''),
    projectId: String(req.query.projectId || ''),
    propertyId: String(req.query.propertyId || ''),
    pay: String(req.query.pay || ''),
    mode: String(req.query.mode || ''),
    plan: String(req.query.plan || ''),
  };
}

router.get('/sales/export/csv', async (req, res) => {
  const { q, status, clientId, projectId, propertyId, pay, mode, plan } = saleListFilters(req);
  const where = await buildSaleWhere(q, status, clientId, projectId, propertyId, pay, mode, plan);
  const sales = await attachCoClients('Sale', await prisma.sale.findMany({
    where,
    include: { client: true, property: true },
    orderBy: { createdAt: 'desc' },
    take: 5000,
  }));
  const header = 'Référence;Client;Bien;Prix net;Payé;Reste;Statut;Date contrat';
  const rows = sales.map(
    (s) =>
      `${s.reference};${formatPartyNames(s.client, s.coClients)};${s.property.name};${s.netPrice};${s.totalPaid};${s.remaining};${s.status};${s.contractDate ? s.contractDate.toISOString().slice(0, 10) : ''}`
  );
  const csv = [header, ...rows].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=ventes-gic.csv');
  res.send('\uFEFF' + csv);
});

router.get('/sales/export/xlsx', async (req, res) => {
  const { q, status, clientId, projectId, propertyId, pay, mode, plan } = saleListFilters(req);
  const where = await buildSaleWhere(q, status, clientId, projectId, propertyId, pay, mode, plan);
  const sales = await attachCoClients('Sale', await prisma.sale.findMany({
    where,
    include: { client: true, property: true },
    orderBy: { createdAt: 'desc' },
  }));
  sendExcel(
    res,
    'ventes-gic.xlsx',
    'Ventes',
    sales.map((s) => ({
      Référence: s.reference,
      Client: `${formatPartyNames(s.client, s.coClients)}`,
      Bien: s.property.name,
      'Prix net': s.netPrice,
      Payé: s.totalPaid,
      Reste: s.remaining,
      Statut: s.status,
      'Date contrat': s.contractDate ? s.contractDate.toISOString().slice(0, 10) : '',
    }))
  );
});

router.get('/sales/export/pdf', async (req, res) => {
  const { q, status, clientId, projectId, propertyId, pay, mode, plan } = saleListFilters(req);
  const where = await buildSaleWhere(q, status, clientId, projectId, propertyId, pay, mode, plan);
  const sales = await attachCoClients('Sale', await prisma.sale.findMany({
    where,
    include: { client: true, property: true },
    orderBy: { createdAt: 'desc' },
    take: 200,
  }));
  await sendPdfTable(
    res,
    'ventes-gic.pdf',
    'Liste des ventes',
    [
      { key: 'ref', label: 'Réf.' },
      { key: 'client', label: 'Client' },
      { key: 'bien', label: 'Bien' },
      { key: 'net', label: 'Net' },
      { key: 'paye', label: 'Payé' },
      { key: 'statut', label: 'Statut' },
    ],
    sales.map((s) => ({
      ref: s.reference,
      client: `${formatPartyNames(s.client, s.coClients)}`,
      bien: s.property.name,
      net: s.netPrice,
      paye: s.totalPaid,
      statut: s.status,
    }))
  );
});

router.get('/sales/stats', async (req, res) => {
  const { q, status, clientId, projectId, propertyId, pay, mode, plan } = saleListFilters(req);
  const baseWhere = await buildSaleWhere(q, status, clientId, projectId, propertyId, pay, mode, plan);
  const activeFilter = { AND: [baseWhere, { status: { notIn: ['annulée', 'résiliée'] } }] };
  const [total, soldees, enCours, agg] = await Promise.all([
    prisma.sale.count({ where: activeFilter }),
    prisma.sale.count({ where: { AND: [baseWhere, { status: 'soldée' }] } }),
    prisma.sale.count({ where: { AND: [activeFilter, { remaining: { gt: 0 } }] } }),
    prisma.sale.aggregate({
      _sum: { totalPaid: true, remaining: true, netPrice: true },
      where: activeFilter,
    }),
  ]);
  res.json({
    total,
    soldees,
    enCours,
    encaisse: agg._sum.totalPaid || 0,
    reste: agg._sum.remaining || 0,
    volume: agg._sum.netPrice || 0,
  });
});

router.get('/sales', async (req, res) => {
  const { q, status, clientId, projectId, propertyId, pay, mode, plan } = saleListFilters(req);
  const sort = String(req.query.sort || 'createdAt');
  const order = req.query.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(500, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const orderBy =
    sort === 'reference'
      ? { reference: order as 'asc' | 'desc' }
      : sort === 'remaining'
        ? { remaining: order as 'asc' | 'desc' }
        : { createdAt: order as 'asc' | 'desc' };

  const where = await buildSaleWhere(q, status, clientId, projectId, propertyId, pay, mode, plan);
  const [items, total] = await Promise.all([
    prisma.sale.findMany({
      where,
      include: {
        client: { select: { id: true, reference: true, firstName: true, lastName: true, phone1: true, phone2: true, email: true, identityNumber: true, address: true } },
        property: { select: { id: true, reference: true, name: true, projectId: true, project: { select: { id: true, name: true } } } },
        payments: { orderBy: { date: 'desc' }, take: 1 },
        _count: { select: { schedules: true } },
      },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.sale.count({ where }),
  ]);
  res.json({ items: await attachCoClients('Sale', await reflectSaleStatuses(items)), total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

router.post('/sales', async (req, res) => {
  const { clientId, propertyId, salePrice, discount = 0, advance = 0, contractType, description, status } = req.body;
  if (!clientId || !propertyId || salePrice == null) {
    return res.status(400).json({ message: 'Client, bien et prix obligatoires' });
  }
  const parties = await resolvePartyIds(req.body.coClientIds, clientId);
  if ('error' in parties) return res.status(400).json({ message: parties.error });
  const paymentPlan = req.body.paymentPlan === 'echeancier' ? 'echeancier' : 'avance';
  const property = await prisma.property.findUnique({ where: { id: propertyId } });
  if (!property) return res.status(404).json({ message: 'Bien introuvable' });
  const active = await prisma.sale.findFirst({
    where: { propertyId, status: { notIn: ['annulée', 'résiliée'] } },
  });
  if (active) {
    return res.status(400).json({ message: 'Une vente active existe déjà pour ce bien' });
  }
  const netPrice = Number(salePrice) - Number(discount || 0);
  const advanceAmount = Math.max(0, Number(advance || 0));
  if (!Number.isFinite(advanceAmount)) {
    return res.status(400).json({ message: 'Montant d\'avance invalide' });
  }
  if (advanceAmount > netPrice + 0.01) {
    return res.status(400).json({ message: 'L\'avance demandée dépasse le prix net' });
  }
  const remaining = netPrice;
  const reference = await nextReference('VNT');
  const sale = await prisma.$transaction(async (tx) => {
    const created = await tx.sale.create({
      data: {
        reference,
        clientId,
        propertyId,
        salePrice: Number(salePrice),
        discount: Number(discount || 0),
        advance: advanceAmount,
        netPrice,
        totalPaid: 0,
        remaining,
        contractType,
        paymentPlan,
        description,
        status: deriveSaleStatus({
          status: status && ['brouillon', 'signée'].includes(String(status)) ? String(status) : 'en_cours',
          totalPaid: 0,
          remaining,
        }),
        contractDate: req.body.contractDate ? new Date(req.body.contractDate) : new Date(),
        sellerSignatureDate: req.body.sellerSignatureDate || null,
        sellerLegalizationNo: req.body.sellerLegalizationNo || null,
        buyerSignatureDate: req.body.buyerSignatureDate || null,
        buyerLegalizationNo: req.body.buyerLegalizationNo || null,
      },
      include: { client: true, property: true },
    });
    await tx.property.update({
      where: { id: propertyId },
      data: { status: occupancyForDeal('vente', req.body.propertyStatus) },
    });
    await tx.client.update({
      where: { id: clientId },
      data: { isBuyer: true, isProspect: false },
    });
    return created;
  });
  await savePartyIds('Sale', sale.id, parties.ids);
  await markParties(parties.ids, 'buyer');
  try {
    await prisma.$executeRawUnsafe('UPDATE Property SET type = ? WHERE id = ?', 'vente', propertyId);
  } catch { /* type column */ }
  await audit(req, 'création', 'Sale', sale.id, reference);

  res.status(201).json({ ...sale, advancePaymentId: null });
});

router.get('/sales/:id/documents', async (req, res) => {
  const saleId = String(req.params.id);
  const docs = await prisma.document.findMany({
    where: {
      OR: [
        { saleId },
        { entityType: { in: entityTypeVariants('Sale') }, entityId: saleId },
      ],
    },
    orderBy: { createdAt: 'desc' },
  });
  res.json(docs);
});

router.get('/sales/:id/history', async (req, res) => {
  const saleId = String(req.params.id);
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: 'Sale', entityId: saleId },
        { details: { contains: saleId } },
      ],
    },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(logs);
});

router.get('/sales/:id', async (req, res) => {
  const sale = await prisma.sale.findUnique({
    where: { id: String(req.params.id) },
    include: {
      client: true,
      property: {
        include: {
          project: true,
          floor: {
            include: {
              lot: {
                include: {
                  bloc: {
                    include: {
                      tranche: { include: { project: true } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      payments: { orderBy: { date: 'desc' } },
      documents: true,
      schedules: {
        orderBy: { dueDate: 'asc' },
        include: { payments: { orderBy: { date: 'desc' } } },
      },
    },
  });
  if (!sale) return res.status(404).json({ message: 'Vente introuvable' });
  const [enriched] = await attachCoClients('Sale', [await reflectSaleStatus(sale)]);
  enriched.schedules = await attachScheduleKinds(enriched.schedules || []);
  res.json(enriched);
});

router.get('/sales/:id/schedules', async (req, res) => {
  const saleId = String(req.params.id);
  const items = await prisma.paymentSchedule.findMany({
    where: { saleId },
    orderBy: { dueDate: 'asc' },
    include: { payments: { orderBy: { date: 'desc' } } },
  });
  res.json(await attachScheduleKinds(items));
});

router.post('/sales/:id/schedules', async (req, res) => {
  const saleId = String(req.params.id);
  const { dueDate, amount, label, remark } = req.body;
  if (!dueDate || amount == null) return res.status(400).json({ message: 'Date et montant requis' });
  const kind = scheduleKindOf(req.body.kind) || 'versement';
  const item = await prisma.paymentSchedule.create({
    data: {
      saleId,
      dueDate: new Date(dueDate),
      amount: Number(amount),
      label: label || null,
      remark: remark || null,
    },
  });
  await saveScheduleKind(item.id, kind);
  res.status(201).json({ ...item, kind });
});

router.post('/sales/:id/schedules/generate', async (req, res) => {
  const saleId = String(req.params.id);
  const requested = Number(req.body.count);
  const count = Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : 12;
  const startDate = req.body.startDate ? new Date(req.body.startDate) : new Date();
  const kind = scheduleKindOf(req.body.kind) || 'mensuel';
  const step = SCHEDULE_KIND_MONTHS[kind as keyof typeof SCHEDULE_KIND_MONTHS] || 1;
  const sale = await prisma.sale.findUnique({ where: { id: saleId } });
  if (!sale) return res.status(404).json({ message: 'Vente introuvable' });
  const total = sale.remaining > 0 ? sale.remaining : sale.netPrice;
  const per = Math.round((total / count) * 100) / 100;
  await prisma.paymentSchedule.deleteMany({ where: { saleId, status: 'pending' } });
  const items = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(startDate);
    d.setMonth(d.getMonth() + i * step);
    const amt = i === count - 1 ? Math.round((total - per * (count - 1)) * 100) / 100 : per;
    const item = await prisma.paymentSchedule.create({
      data: {
        saleId,
        dueDate: d,
        amount: amt,
        label: `Échéance ${i + 1}/${count}`,
      },
    });
    await saveScheduleKind(item.id, kind);
    items.push({ ...item, kind });
  }
  res.status(201).json(items);
});

router.put('/sales/:id', async (req, res) => {
  const id = String(req.params.id);
  const sale = await prisma.sale.findUnique({ where: { id } });
  if (!sale) return res.status(404).json({ message: 'Vente introuvable' });
  if (['résiliée', 'annulée'].includes(sale.status)) {
    return res.status(400).json({ message: 'Vente clôturée — modification impossible' });
  }
  const data: Record<string, unknown> = {};
  if (req.body.description != null) data.description = req.body.description;
  if (req.body.contractType != null) data.contractType = req.body.contractType;
  if (req.body.paymentPlan === 'avance' || req.body.paymentPlan === 'echeancier') {
    data.paymentPlan = req.body.paymentPlan;
  }
  if (req.body.contractDate != null) data.contractDate = new Date(req.body.contractDate);
  if (req.body.status != null && ['résiliée', 'annulée', 'brouillon'].includes(String(req.body.status))) {
    data.status = req.body.status;
  } else if (req.body.status === 'signée' && Number(sale.totalPaid) <= 0.009) {
    data.status = 'signée';
  }
  if (req.body.sellerSignatureDate !== undefined) data.sellerSignatureDate = req.body.sellerSignatureDate || null;
  if (req.body.sellerLegalizationNo !== undefined) data.sellerLegalizationNo = req.body.sellerLegalizationNo || null;
  if (req.body.buyerSignatureDate !== undefined) data.buyerSignatureDate = req.body.buyerSignatureDate || null;
  if (req.body.buyerLegalizationNo !== undefined) data.buyerLegalizationNo = req.body.buyerLegalizationNo || null;
  if (req.body.coClientIds !== undefined) {
    const parties = await resolvePartyIds(req.body.coClientIds, sale.clientId);
    if ('error' in parties) return res.status(400).json({ message: parties.error });
    await savePartyIds('Sale', id, parties.ids);
    await markParties(parties.ids, 'buyer');
  }
  const saved = await prisma.sale.update({ where: { id }, data });
  const updated = await reflectSaleStatus(saved);
  await applyPropertyOccupancy(updated.propertyId, req.body.propertyStatus, 'vente');
  await audit(req, 'modification', 'Sale', id, updated.reference);
  res.json(updated);
});

router.post('/sales/:id/resiliate', async (req, res) => {
  const id = String(req.params.id);
  const motif = String(req.body?.motif || '').trim();
  const newClientId = String(req.body?.newClientId || '').trim();
  const createNewSale = req.body?.createNewSale === true;
  if (!motif) return res.status(400).json({ message: 'Motif de résiliation obligatoire' });
  const sale = await prisma.sale.findUnique({ where: { id }, include: { property: true, client: true } });
  if (!sale) return res.status(404).json({ message: 'Vente introuvable' });
  if (['résiliée', 'annulée', 'soldée'].includes(sale.status)) {
    return res.status(400).json({ message: 'Cette vente ne peut pas être résiliée' });
  }

  const result = await prisma.$transaction(async (tx) => {
    const s = await tx.sale.update({
      where: { id: sale.id },
      data: {
        status: 'résiliée',
        resiliationMotif: motif,
        resiliatedAt: new Date(),
        resiliatedBy: req.user?.email || req.user?.id || null,
        description: sale.description ? `${sale.description}\n[Résiliation] ${motif}` : `[Résiliation] ${motif}`,
      },
    });
    await tx.property.update({
      where: { id: sale.propertyId },
      data: { status: 'disponible' },
    });

    let newSale = null;
    if (createNewSale && newClientId) {
      const active = await tx.sale.findFirst({
        where: { propertyId: sale.propertyId, status: { notIn: ['résiliée', 'annulée'] } },
      });
      if (active) throw new Error('Une vente active existe encore pour ce bien');
      const client = await tx.client.findUnique({ where: { id: newClientId } });
      if (!client) throw new Error('Nouveau client introuvable');
      const reference = await nextReference('VTE');
      newSale = await tx.sale.create({
        data: {
          reference,
          clientId: newClientId,
          propertyId: sale.propertyId,
          salePrice: sale.salePrice,
          discount: sale.discount,
          advance: 0,
          netPrice: sale.netPrice,
          totalPaid: 0,
          remaining: sale.netPrice,
          contractType: sale.contractType,
          paymentPlan: sale.paymentPlan || 'avance',
          status: 'brouillon',
          description: `Reprise après résiliation ${sale.reference}`,
        },
      });
      await tx.property.update({ where: { id: sale.propertyId }, data: { status: 'réservé' } });
      await tx.client.update({ where: { id: newClientId }, data: { isBuyer: true, isProspect: false } });
    }

    return { sale: s, newSale };
  });

  await audit(req, 'résiliation', 'Sale', sale.id, motif);
  if (result.newSale) {
    await audit(req, 'création', 'Sale', result.newSale.id, `Reprise bien après résiliation ${sale.reference}`);
  }
  res.json(result);
});

router.delete('/sales/:id', async (req, res) => {
  const id = String(req.params.id);
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de suppression obligatoire' });

  const sale = await prisma.sale.findUnique({
    where: { id },
    include: { payments: { select: { id: true } } },
  });
  if (!sale) return res.status(404).json({ message: 'Vente introuvable' });
  if (sale.payments.length > 0) {
    return res.status(400).json({
      message: 'Impossible de supprimer : des paiements existent. Supprimez d\'abord les encaissements liés.',
    });
  }

  await prisma.$transaction(async (tx) => {
    await tx.paymentSchedule.deleteMany({ where: { saleId: id } });
    await tx.document.updateMany({ where: { saleId: id }, data: { saleId: null } });
    await tx.sale.delete({ where: { id } });
    await tx.property.update({
      where: { id: sale.propertyId },
      data: { status: 'disponible' },
    });
  });

  await audit(req, 'suppression', 'Sale', id, `${sale.reference}: ${motif}`);
  res.json({ ok: true });
});

type RentPay = 'retard' | 'paye' | 'a_payer';

function monthIndex(d: Date) {
  return d.getFullYear() * 12 + d.getMonth();
}

function rentPayFromDates(firstUnpaid: Date | null, leaseStart: Date | null): RentPay {
  const now = monthIndex(new Date());
  const due = firstUnpaid || leaseStart;
  if (!due) return 'paye';
  const month = monthIndex(due);
  if (month < now) return 'retard';
  if (month === now) return 'a_payer';
  return 'paye';
}

async function rentPayIndex() {
  const [schedules, payments, rentals] = await Promise.all([
    prisma.paymentSchedule.findMany({
      where: { rentalId: { not: null } },
      select: { id: true, rentalId: true, dueDate: true, label: true, amount: true },
      orderBy: { dueDate: 'asc' },
    }),
    prisma.payment.findMany({
      where: { rentalId: { not: null } },
      select: { rentalId: true, scheduleId: true, amount: true },
    }),
    prisma.rental.findMany({ select: { id: true, startDate: true, contractDate: true } }),
  ]);
  const paysByRental = new Map<string, RentMoney[]>();
  for (const pay of payments) {
    if (!pay.rentalId) continue;
    const list = paysByRental.get(pay.rentalId) || [];
    list.push(pay);
    paysByRental.set(pay.rentalId, list);
  }
  const monthsByRental = new Map<string, typeof schedules>();
  for (const row of schedules) {
    if (!row.rentalId) continue;
    const list = monthsByRental.get(row.rentalId) || [];
    list.push(row);
    monthsByRental.set(row.rentalId, list);
  }
  const byId = new Map<string, { status: RentPay; dueDate: string | null; label: string | null }>();
  const ids: Record<RentPay, string[]> = { retard: [], paye: [], a_payer: [] };
  for (const rental of rentals) {
    const covered = coverSchedules(monthsByRental.get(rental.id) || [], paysByRental.get(rental.id) || []);
    const open = covered.find((month) => month.reste > 0.01);
    const openDate = open?.dueDate ? new Date(open.dueDate) : null;
    const status = rentPayFromDates(
      openDate,
      covered.length ? null : (rental.startDate || rental.contractDate),
    );
    byId.set(rental.id, {
      status,
      dueDate: openDate ? openDate.toISOString() : null,
      label: open?.label || null,
    });
    ids[status].push(rental.id);
  }
  return { byId, ids };
}

function propertyProjectWhere(projectId: string) {
  return {
    OR: [
      { projectId },
      { floor: { lot: { bloc: { tranche: { projectId } } } } },
    ],
  };
}

/** Id réel, référence LOC-…, ou bien:id : ouvre la location qui existe déjà. */
async function resolveRentalId(raw: unknown) {
  const key = String(raw || '').trim();
  if (!key) return null;
  const direct = await prisma.rental.findUnique({ where: { id: key }, select: { id: true } });
  if (direct) return direct.id;
  const propertyId = key.startsWith('bien:') ? key.slice('bien:'.length).trim() : '';
  if (propertyId) {
    const rows = await prisma.rental.findMany({
      where: { propertyId },
      select: { id: true, status: true },
      orderBy: { createdAt: 'desc' },
    });
    return rows.find((row) => row.status !== 'terminée')?.id || rows[0]?.id || null;
  }
  if (/^loc[-\s]/i.test(key)) {
    const byRef = await prisma.rental.findFirst({
      where: { reference: key },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
    });
    return byRef?.id || null;
  }
  return null;
}

async function buildRentalWhere(q: string, status: string, clientId: string, projectId = '', pay = '', propertyId = '') {
  const { nameHits, partyOfClient } = await rentalSearchExtras(q, clientId);
  return {
    AND: [
      q
        ? {
            OR: [
              { reference: { contains: q } },
              { client: { lastName: { contains: q } } },
              { client: { firstName: { contains: q } } },
              { client: { reference: { contains: q } } },
              { property: { name: { contains: q } } },
              { property: { reference: { contains: q } } },
              { property: { city: { contains: q } } },
              { property: { project: { name: { contains: q } } } },
              { status: { contains: q } },
              { client: { email: { contains: q } } },
              { client: { phone1: { contains: q } } },
              { client: { identityNumber: { contains: q } } },
              { client: { agent: { firstName: { contains: q } } } },
              { client: { agent: { lastName: { contains: q } } } },
              ...(nameHits.length ? [{ id: { in: nameHits } }] : []),
            ],
          }
        : {},
      status ? { status } : {},
      clientId
        ? { OR: [{ clientId }, ...(partyOfClient.length ? [{ id: { in: partyOfClient } }] : [])] }
        : {},
      projectId ? { property: propertyProjectWhere(projectId) } : {},
      propertyId ? { propertyId } : {},
      pay === 'retard' || pay === 'paye' || pay === 'a_payer'
        ? { id: { in: (await rentPayIndex()).ids[pay as RentPay] } }
        : {},
    ],
  };
}

function rentalListFilters(req: { query: Record<string, unknown> }) {
  return {
    q: String(req.query.q || '').trim(),
    status: String(req.query.status || ''),
    clientId: String(req.query.clientId || ''),
    projectId: String(req.query.projectId || ''),
    pay: String(req.query.pay || ''),
    propertyId: String(req.query.propertyId || ''),
  };
}

const rentPayLabel: Record<RentPay, string> = { paye: 'Payé', retard: 'En retard', a_payer: 'À payer' };

router.get('/rentals/export/csv', async (req, res) => {
  const { q, status, clientId, projectId, pay, propertyId } = rentalListFilters(req);
  const where = await buildRentalWhere(q, status, clientId, projectId, pay, propertyId);
  const rentals = await attachCoClients('Rental', await prisma.rental.findMany({
    where,
    include: { client: true, property: true },
    orderBy: { createdAt: 'desc' },
  }));
  const payIndex = await rentPayIndex();
  const header = 'Référence;Locataire;Bien;Mensualité;Payé;Reste;Statut;Loyer;Date contrat;Description';
  const rows = rentals.map(
    (r) =>
      `${r.reference};${formatPartyNames(r.client, r.coClients)};${r.property.name};${r.monthlyRent};${r.totalPaid};${r.remaining};${r.status};${rentPayLabel[payIndex.byId.get(r.id)?.status || 'paye']};${r.contractDate ? r.contractDate.toISOString().slice(0, 10) : ''};${(r.description || '').replace(/;/g, ',')}`
  );
  const csv = [header, ...rows].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=locations-gic.csv');
  res.send('\uFEFF' + csv);
});

router.get('/rentals/export/xlsx', async (req, res) => {
  const { q, status, clientId, projectId, pay, propertyId } = rentalListFilters(req);
  const where = await buildRentalWhere(q, status, clientId, projectId, pay, propertyId);
  const rentals = await attachCoClients('Rental', await prisma.rental.findMany({
    where,
    include: { client: true, property: true },
    orderBy: { createdAt: 'desc' },
  }));
  const payIndex = await rentPayIndex();
  sendExcel(
    res,
    'locations-gic.xlsx',
    'Locations',
    rentals.map((r) => ({
      Référence: r.reference,
      Locataire: `${formatPartyNames(r.client, r.coClients)}`,
      Bien: r.property.name,
      Mensualité: r.monthlyRent,
      Payé: r.totalPaid,
      Reste: r.remaining,
      Statut: r.status,
      Loyer: rentPayLabel[payIndex.byId.get(r.id)?.status || 'paye'],
      'Date contrat': r.contractDate ? r.contractDate.toISOString().slice(0, 10) : '',
    }))
  );
});

router.get('/rentals/export/pdf', async (req, res) => {
  const { q, status, clientId, projectId, pay, propertyId } = rentalListFilters(req);
  const where = await buildRentalWhere(q, status, clientId, projectId, pay, propertyId);
  const rentals = await attachCoClients('Rental', await prisma.rental.findMany({
    where,
    include: { client: true, property: true },
    orderBy: { createdAt: 'desc' },
    take: 200,
  }));
  const payIndex = await rentPayIndex();
  await sendPdfTable(
    res,
    'locations-gic.pdf',
    'Liste des locations',
    [
      { key: 'ref', label: 'Réf.' },
      { key: 'client', label: 'Locataire' },
      { key: 'bien', label: 'Bien' },
      { key: 'loyer', label: 'Mensualité' },
      { key: 'statut', label: 'Statut' },
      { key: 'loyerStatut', label: 'Loyer' },
    ],
    rentals.map((r) => ({
      ref: r.reference,
      client: `${formatPartyNames(r.client, r.coClients)}`,
      bien: r.property.name,
      loyer: r.monthlyRent,
      statut: r.status,
      loyerStatut: rentPayLabel[payIndex.byId.get(r.id)?.status || 'paye'],
    }))
  );
});

router.get('/rentals/stats', async (req, res) => {
  const { q, status, clientId, projectId, pay, propertyId } = rentalListFilters(req);
  const baseWhere = await buildRentalWhere(q, status, clientId, projectId, pay, propertyId);
  const lateWhere = await buildRentalWhere(q, status, clientId, projectId, 'retard', propertyId);
  const activeFilter = { AND: [baseWhere, { status: 'active' }] };
  const moneyWhere = status ? baseWhere : activeFilter;
  const [total, actives, terminees, enRetard, agg, scoped] = await Promise.all([
    prisma.rental.count({ where: baseWhere }),
    prisma.rental.count({ where: activeFilter }),
    prisma.rental.count({ where: { AND: [baseWhere, { status: 'terminée' }] } }),
    prisma.rental.count({ where: lateWhere }),
    prisma.rental.aggregate({
      _sum: { monthlyRent: true },
      where: moneyWhere,
    }),
    prisma.rental.findMany({ where: moneyWhere, select: { id: true } }),
  ]);
  const ids = scoped.map((r) => r.id);
  const [payAgg, schedules, rentPays] = ids.length
    ? await Promise.all([
        prisma.payment.aggregate({ where: { rentalId: { in: ids } }, _sum: { amount: true } }),
        prisma.paymentSchedule.findMany({
          where: { rentalId: { in: ids } },
          select: { id: true, rentalId: true, dueDate: true, amount: true },
        }),
        prisma.payment.findMany({
          where: { rentalId: { in: ids } },
          select: { rentalId: true, scheduleId: true, amount: true },
        }),
      ])
    : [{ _sum: { amount: 0 } }, [] as { id: string; rentalId: string | null; dueDate: Date; amount: number }[], [] as { rentalId: string | null; scheduleId: string | null; amount: number }[]];
  const paysByRental = new Map<string, RentMoney[]>();
  for (const pay of rentPays) {
    if (!pay.rentalId) continue;
    const list = paysByRental.get(pay.rentalId) || [];
    list.push(pay);
    paysByRental.set(pay.rentalId, list);
  }
  const monthsByRental = new Map<string, typeof schedules>();
  for (const row of schedules) {
    if (!row.rentalId) continue;
    const list = monthsByRental.get(row.rentalId) || [];
    list.push(row);
    monthsByRental.set(row.rentalId, list);
  }
  let reste = 0;
  for (const [rentalId, months] of monthsByRental) {
    reste += coverSchedules(months, paysByRental.get(rentalId) || []).reduce((sum, month) => sum + month.reste, 0);
  }
  res.json({
    total,
    actives,
    terminees,
    enRetard,
    encaisse: roundMad(payAgg._sum.amount || 0),
    reste: roundMad(reste),
    mensualites: agg._sum.monthlyRent || 0,
  });
});

router.get('/rentals', async (req, res) => {
  const { q, status, clientId, projectId, pay, propertyId } = rentalListFilters(req);
  const sort = String(req.query.sort || 'createdAt');
  const order = req.query.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(500, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const orderBy =
    sort === 'reference'
      ? { reference: order as 'asc' | 'desc' }
      : sort === 'monthlyRent'
        ? { monthlyRent: order as 'asc' | 'desc' }
        : { createdAt: order as 'asc' | 'desc' };

  const where = await buildRentalWhere(q, status, clientId, projectId, pay, propertyId);
  const [items, total, payIndex] = await Promise.all([
    prisma.rental.findMany({
      where,
      include: {
        client: { select: { id: true, reference: true, firstName: true, lastName: true, phone1: true, phone2: true, email: true, identityNumber: true, address: true } },
        property: { select: { id: true, reference: true, name: true, projectId: true, project: { select: { id: true, name: true } } } },
        payments: { orderBy: { date: 'desc' }, take: 1 },
      },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.rental.count({ where }),
    rentPayIndex(),
  ]);
  const pageIds = items.map((item) => item.id);
  const [paidRows, dueRows, looseRows] = pageIds.length
    ? await Promise.all([
        prisma.payment.groupBy({
          by: ['rentalId'],
          where: { rentalId: { in: pageIds } },
          _sum: { amount: true },
        }),
        prisma.paymentSchedule.findMany({
          where: { rentalId: { in: pageIds } },
          select: { id: true, rentalId: true, dueDate: true, amount: true },
        }),
        prisma.payment.findMany({
          where: { rentalId: { in: pageIds } },
          select: { rentalId: true, scheduleId: true, amount: true },
        }),
      ])
    : [[], [], []];
  const paidByRental = new Map(paidRows.map((row) => [row.rentalId, roundMad(row._sum.amount || 0)]));
  const schedulesByRental = new Map<string, typeof dueRows>();
  for (const row of dueRows) {
    if (!row.rentalId) continue;
    const list = schedulesByRental.get(row.rentalId) || [];
    list.push(row);
    schedulesByRental.set(row.rentalId, list);
  }
  const paysByRental = new Map<string, RentMoney[]>();
  for (const row of looseRows) {
    if (!row.rentalId) continue;
    const list = paysByRental.get(row.rentalId) || [];
    list.push(row);
    paysByRental.set(row.rentalId, list);
  }
  const dueByRental = new Map<string, number>();
  for (const [rentalId, months] of schedulesByRental) {
    const reste = coverSchedules(months, paysByRental.get(rentalId) || []).reduce((sum, month) => sum + month.reste, 0);
    dueByRental.set(rentalId, roundMad(reste));
  }
  const withPay = items.map((item) => {
    const rentPay = payIndex.byId.get(item.id);
    return {
      ...item,
      totalPaid: paidByRental.get(item.id) || 0,
      remaining: dueByRental.get(item.id) || 0,
      rentPayStatus: rentPay?.status || 'paye',
      rentDueDate: rentPay?.dueDate || null,
      rentDueLabel: rentPay?.label || null,
    };
  });
  res.json({ items: await attachCoClients('Rental', withPay), total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

router.post('/rentals', async (req, res) => {
  const { clientId, propertyId, monthlyRent, discount = 0, contractType, description } = req.body;
  if (!clientId || !propertyId || monthlyRent == null) {
    return res.status(400).json({ message: 'Client, bien et mensualité obligatoires' });
  }
  const parties = await resolvePartyIds(req.body.coClientIds, clientId);
  if ('error' in parties) return res.status(400).json({ message: parties.error });
  const property = await prisma.property.findUnique({ where: { id: propertyId } });
  if (!property) return res.status(404).json({ message: 'Bien introuvable' });
  const refusal = await rentalRefusal(propertyId, 'create');
  if (refusal) return res.status(400).json({ message: refusal });
  const activeRental = await prisma.rental.findFirst({
    where: { propertyId, status: 'active' },
  });
  if (activeRental) {
    return res.status(400).json({ message: 'Une location active existe déjà pour ce bien' });
  }
  const startDate = req.body.startDate
    ? new Date(req.body.startDate)
    : req.body.contractDate
      ? new Date(req.body.contractDate)
      : new Date();
  const endDate = req.body.endDate ? new Date(req.body.endDate) : null;
  if (endDate && endDate < startDate) {
    return res.status(400).json({ message: 'La date de fin doit être après la date de début' });
  }
  const reference = await nextReference('LOC');
  const rentNet = Number(monthlyRent) - Number(discount || 0);
  const rental = await prisma.$transaction(async (tx) => {
    const created = await tx.rental.create({
      data: {
        reference,
        clientId,
        propertyId,
        monthlyRent: Number(monthlyRent),
        discount: Number(discount || 0),
        remaining: Math.max(0, rentNet),
        contractType,
        description,
        status: 'active',
        contractDate: req.body.contractDate ? new Date(req.body.contractDate) : startDate,
        startDate,
        endDate,
        landlordSignatureDate: req.body.landlordSignatureDate || null,
        landlordLegalizationNo: req.body.landlordLegalizationNo || null,
        tenantSignatureDate: req.body.tenantSignatureDate || null,
        tenantLegalizationNo: req.body.tenantLegalizationNo || null,
      },
      include: { client: true, property: true },
    });
    await tx.property.update({
      where: { id: propertyId },
      data: { status: occupancyForDeal('location', req.body.propertyStatus) },
    });
    await tx.client.update({
      where: { id: clientId },
      data: { isTenant: true, isProspect: false },
    });
    return created;
  });
  await savePartyIds('Rental', rental.id, parties.ids);
  await markParties(parties.ids, 'tenant');
  try {
    await prisma.$executeRawUnsafe('UPDATE Property SET type = ? WHERE id = ?', 'location', propertyId);
  } catch { /* type column */ }
  await syncRentalMonthSchedules(rental.id, {
    startDate,
    endDate,
    monthlyRent: Number(monthlyRent),
  });
  await audit(req, 'création', 'Rental', rental.id, reference);
  const full = await prisma.rental.findUnique({
    where: { id: rental.id },
    include: { client: true, property: true, schedules: { orderBy: { dueDate: 'asc' } } },
  });
  res.status(201).json(full);
});

router.get('/rentals/:id/documents', async (req, res) => {
  const rentalId = String(req.params.id);
  const docs = await prisma.document.findMany({
    where: {
      OR: [
        { rentalId },
        { entityType: { in: entityTypeVariants('Rental') }, entityId: rentalId },
      ],
    },
    orderBy: { createdAt: 'desc' },
  });
  res.json(docs);
});

router.get('/rentals/:id/history', async (req, res) => {
  const rentalId = String(req.params.id);
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: 'Rental', entityId: rentalId },
        { details: { contains: rentalId } },
      ],
    },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(logs);
});

router.get('/rentals/:id', async (req, res) => {
  const rentalId = await resolveRentalId(req.params.id);
  if (!rentalId) return res.status(404).json({ message: 'Location introuvable' });
  const head = await prisma.rental.findUnique({ where: { id: rentalId }, select: { id: true, status: true } });
  if (!head) return res.status(404).json({ message: 'Location introuvable' });
  if (head.status !== 'terminée') await syncRentalMonthSchedules(rentalId);
  const rental = await prisma.rental.findUnique({
    where: { id: rentalId },
    include: {
      client: true,
      property: {
        include: {
          project: true,
          floor: {
            include: {
              lot: {
                include: {
                  bloc: {
                    include: {
                      tranche: { include: { project: true } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      payments: { orderBy: { date: 'desc' } },
      documents: true,
      schedules: {
        orderBy: { dueDate: 'asc' },
        include: { payments: { orderBy: { date: 'desc' } } },
      },
    },
  });
  if (!rental) return res.status(404).json({ message: 'Location introuvable' });
  const covered = coverSchedules(rental.schedules, rental.payments);
  const paidBySchedule = new Map(covered.map((month) => [month.id, month.paidAmount]));
  const withCover = {
    ...rental,
    schedules: rental.schedules.map((schedule) => ({
      ...schedule,
      paidAmount: paidBySchedule.get(schedule.id) ?? 0,
    })),
  };
  const [enriched] = await attachCoClients('Rental', [withCover]);
  res.json(enriched);
});

router.get('/rentals/:id/schedules', async (req, res) => {
  const rentalId = String(req.params.id);
  const items = await prisma.paymentSchedule.findMany({
    where: { rentalId },
    orderBy: { dueDate: 'asc' },
    include: { payments: { orderBy: { date: 'desc' } } },
  });
  res.json(items);
});

router.post('/rentals/:id/schedules', async (req, res) => {
  const rentalId = String(req.params.id);
  const { dueDate, amount, label, remark } = req.body;
  if (!dueDate || amount == null) return res.status(400).json({ message: 'Date et montant requis' });
  const item = await prisma.paymentSchedule.create({
    data: {
      rentalId,
      dueDate: new Date(dueDate),
      amount: Number(amount),
      label: label || null,
      remark: remark || null,
    },
  });
  res.status(201).json(item);
});

router.post('/rentals/:id/schedules/generate', async (req, res) => {
  const rentalId = String(req.params.id);
  const rental = await prisma.rental.findUnique({ where: { id: rentalId } });
  if (!rental) return res.status(404).json({ message: 'Location introuvable' });

  const startDate = req.body.startDate
    ? new Date(req.body.startDate)
    : rental.startDate || rental.contractDate || new Date();
  const endDate =
    req.body.endDate != null && req.body.endDate !== ''
      ? new Date(req.body.endDate)
      : rental.endDate;
  const count = req.body.count != null ? Math.max(1, Math.min(60, Number(req.body.count))) : null;

  let effectiveEnd = endDate;
  if (!effectiveEnd && count) {
    effectiveEnd = addMonths(startOfMonth(startDate), count - 1);
  }

  // Update rental dates if provided
  if (req.body.startDate || req.body.endDate !== undefined) {
    await prisma.rental.update({
      where: { id: rentalId },
      data: {
        ...(req.body.startDate ? { startDate } : {}),
        ...(req.body.endDate !== undefined
          ? { endDate: req.body.endDate ? new Date(req.body.endDate) : null }
          : {}),
      },
    });
  }

  const items = await syncRentalMonthSchedules(rentalId, {
    startDate,
    endDate: effectiveEnd,
    monthlyRent: rental.monthlyRent,
  });
  await audit(req, 'génération', 'PaymentSchedule', rentalId, `${items.length} mois de loyer`);
  res.status(201).json(items);
});

router.post('/rentals/:id/schedules/sync', async (req, res) => {
  const rentalId = String(req.params.id);
  const rental = await prisma.rental.findUnique({ where: { id: rentalId } });
  if (!rental) return res.status(404).json({ message: 'Location introuvable' });
  const items = await syncRentalMonthSchedules(rentalId);
  res.json(items);
});

async function assertScheduleOrder(
  parent: { rentalId?: string | null; saleId?: string | null },
  scheduleId: string,
  mode: 'pay' | 'cancel',
) {
  const where = parent.rentalId
    ? { rentalId: parent.rentalId }
    : parent.saleId
      ? { saleId: parent.saleId }
      : null;
  if (!where) return { error: 'Échéance introuvable' as const, siblings: [], idx: -1 };
  const siblings = await prisma.paymentSchedule.findMany({
    where,
    orderBy: { dueDate: 'asc' },
    select: { id: true, dueDate: true, status: true, label: true },
  });
  const idx = siblings.findIndex((row) => row.id === scheduleId);
  if (idx < 0) return { error: 'Échéance introuvable' as const, siblings, idx: -1 };
  if (mode === 'pay') {
    const previousUnpaid = siblings.slice(0, idx).find((row) => row.status !== 'paid');
    if (previousUnpaid) {
      return {
        error: `Payez d’abord ${previousUnpaid.label || monthLabelFr(new Date(previousUnpaid.dueDate))} avant cette échéance` as const,
        siblings,
        idx,
      };
    }
  } else {
    const laterPaid = siblings.slice(idx + 1).find((row) => row.status === 'paid' || row.status === 'partial');
    if (laterPaid) {
      return {
        error: `Annulez d’abord ${laterPaid.label || monthLabelFr(new Date(laterPaid.dueDate))} avant cette échéance` as const,
        siblings,
        idx,
      };
    }
  }
  return { error: null, siblings, idx };
}

router.post('/schedules/:id/advance', upload.single('proof'), async (req, res) => {
  const id = String(req.params.id);
  const schedule = await prisma.paymentSchedule.findUnique({
    where: { id },
    include: { rental: true, sale: true, payments: true },
  });
  if (!schedule) return res.status(404).json({ message: 'Échéance introuvable' });
  if (!schedule.rentalId && !schedule.saleId) {
    return res.status(400).json({ message: 'Échéance non liée' });
  }
  if (schedule.saleId && schedule.sale && ['résiliée', 'annulée', 'soldée'].includes(schedule.sale.status)) {
    return res.status(400).json({ message: 'Vente non éligible au paiement' });
  }
  if (schedule.status === 'paid') {
    return res.status(400).json({ message: 'Cette échéance est déjà payée' });
  }

  const order = await assertScheduleOrder(schedule, id, 'pay');
  if (order.error) return res.status(400).json({ message: order.error });

  const already = schedulePaidTotal(schedule.payments);
  const reste = roundMad(Math.max(0, schedule.amount - already));
  const amount = roundMad(Number(req.body.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ message: 'Montant invalide' });
  }
  if (amount > reste + 0.01) {
    return res.status(400).json({ message: `Le montant dépasse le reste à payer (${reste.toLocaleString('fr-MA')} MAD)` });
  }
  if (schedule.saleId && schedule.sale && amount > Number(schedule.sale.remaining) + 0.01) {
    return res.status(400).json({
      message: `Le montant dépasse le reste de la vente (${Number(schedule.sale.remaining).toLocaleString('fr-MA')} MAD)`,
    });
  }

  const operationType = String(req.body.operationType || 'especes');
  const payerName = req.body.payerName != null && String(req.body.payerName).trim()
    ? String(req.body.payerName).trim()
    : null;
  const bank = req.body.bank != null && String(req.body.bank).trim()
    ? String(req.body.bank).trim()
    : null;
  const operationNo = normalizePaymentRef(req.body.operationNo);
  const operationNoError = versementOperationNoError(operationType, operationNo);
  if (operationNoError) return res.status(400).json({ message: operationNoError });
  const paymentDate = parsePaymentDate(req.body.date);
  if ('error' in paymentDate) return res.status(400).json({ message: paymentDate.error });
  const bankAccount = await assertBankAccount(req.body.cashAccountId);
  if ('error' in bankAccount && bankAccount.error) return res.status(400).json({ message: bankAccount.error });
  const internalRef = normalizePaymentRef(req.body.internalRef);
  const duplicateRef = await duplicatePaymentRefMessage({ operationNo, internalRef });
  if (duplicateRef) return res.status(400).json({ message: duplicateRef });
  const receiptNo = schedule.sale
    ? await nextSaleReceipt(schedule.sale.id, schedule.sale.reference)
    : await nextRentalReceipt(schedule.rental!.id, schedule.rental!.reference);
  const payAmount = Math.min(amount, reste);
  let created;
  try {
  created = await prisma.$transaction(async (tx) => {
    const payment = await tx.payment.create({
      data: {
        receiptNo,
        rentalId: schedule.rentalId,
        saleId: schedule.saleId,
        scheduleId: id,
        amount: payAmount,
        nature: schedule.saleId
          ? (payAmount + 0.01 >= reste ? 'echeance' : 'acompte')
          : (schedule.label || `Avance loyer ${monthLabelFr(new Date(schedule.dueDate))}`),
        operationType,
        payerName,
        bank,
        operationNo,
        internalRef,
        proofFile: req.file ? `/uploads/${req.file.filename}` : null,
        date: paymentDate,
      },
    });
    if (schedule.saleId) await applySalePaymentDelta(tx, schedule.saleId, payAmount);
    return payment;
  });
  } catch (e) {
    const uniqueMsg = uniquePaymentViolationMessage(e);
    if (uniqueMsg) return res.status(400).json({ message: uniqueMsg });
    throw e;
  }
  await prisma.$executeRawUnsafe(`UPDATE Payment SET cashAccountId = ? WHERE id = ?`, bankAccount.accountId, created.id);
  await refreshScheduleFromPayments(id);
  if (schedule.rentalId) await recalculateRentalBalances(schedule.rentalId);
  await audit(req, 'paiement', 'PaymentSchedule', id, `${schedule.label || id} · avance ${payAmount}`);
  const full = await prisma.payment.findUnique({
    where: { id: created.id },
    include: { sale: { select: { reference: true } }, rental: { select: { reference: true } } },
  });
  if (full) await syncEncaissementMovement(full, req);
  const updated = await prisma.paymentSchedule.findUnique({
    where: { id },
    include: { payments: { orderBy: { date: 'desc' } } },
  });
  res.status(201).json(updated);
});

router.put('/schedules/:id/toggle-paid', async (req, res) => {
  const id = String(req.params.id);
  const schedule = await prisma.paymentSchedule.findUnique({
    where: { id },
    include: { rental: true, sale: true, payments: true },
  });
  if (!schedule) return res.status(404).json({ message: 'Échéance introuvable' });
  if (!schedule.rentalId && !schedule.saleId) {
    return res.status(400).json({ message: 'Échéance non liée' });
  }
  if (schedule.saleId && schedule.sale && ['résiliée', 'annulée'].includes(schedule.sale.status)) {
    return res.status(400).json({ message: 'Vente non éligible' });
  }

  const forceCancel = req.body.cancel === true || req.body.clear === true;
  const markPaid = forceCancel ? false : schedule.status !== 'paid';
  const operationType = String(req.body.operationType || 'especes');
  const payerName = req.body.payerName != null ? String(req.body.payerName) : null;
  const bank = req.body.bank != null ? String(req.body.bank) : null;
  const operationNo = normalizePaymentRef(req.body.operationNo);
  const internalRef = normalizePaymentRef(req.body.internalRef);
  if (markPaid) {
    const operationNoError = versementOperationNoError(operationType, operationNo);
    if (operationNoError) return res.status(400).json({ message: operationNoError });
    const duplicateRef = await duplicatePaymentRefMessage({ operationNo, internalRef });
    if (duplicateRef) return res.status(400).json({ message: duplicateRef });
    const bankAccount = await assertBankAccount(req.body.cashAccountId);
    if ('error' in bankAccount && bankAccount.error) return res.status(400).json({ message: bankAccount.error });
  }

  const order = await assertScheduleOrder(schedule, id, markPaid ? 'pay' : 'cancel');
  if (order.error) return res.status(400).json({ message: order.error });

  if (markPaid) {
    const already = schedulePaidTotal(schedule.payments);
    const reste = roundMad(Math.max(0, schedule.amount - already));
    if (reste > 0) {
      if (schedule.saleId && schedule.sale && reste > Number(schedule.sale.remaining) + 0.01) {
        return res.status(400).json({
          message: `Le reste de la vente est insuffisant (${Number(schedule.sale.remaining).toLocaleString('fr-MA')} MAD)`,
        });
      }
      const receiptNo = schedule.sale
        ? await nextSaleReceipt(schedule.sale.id, schedule.sale.reference)
        : await nextRentalReceipt(schedule.rental!.id, schedule.rental!.reference);
      const created = await prisma.$transaction(async (tx) => {
        const payment = await tx.payment.create({
          data: {
            receiptNo,
            rentalId: schedule.rentalId,
            saleId: schedule.saleId,
            scheduleId: id,
            amount: reste,
            nature: schedule.saleId
              ? 'echeance'
              : (schedule.label || `Loyer ${monthLabelFr(new Date(schedule.dueDate))}`),
            operationType,
            payerName,
            bank,
            operationNo,
            internalRef,
            date: new Date(schedule.dueDate),
          },
        });
        if (schedule.saleId) await applySalePaymentDelta(tx, schedule.saleId, reste);
        return payment;
      });
      await prisma.$executeRawUnsafe(
        `UPDATE Payment SET cashAccountId = ? WHERE id = ?`,
        String(req.body.cashAccountId || ''),
        created.id,
      );
      const full = await prisma.payment.findUnique({
        where: { id: created.id },
        include: { sale: { select: { reference: true } }, rental: { select: { reference: true } } },
      });
      if (full) await syncEncaissementMovement(full, req);
      await audit(req, 'paiement', 'PaymentSchedule', id, schedule.label || receiptNo);
    }
    await refreshScheduleFromPayments(id);
  } else {
    const payments = [...schedule.payments];
    await prisma.$transaction(async (tx) => {
      for (const pay of payments) {
        if (schedule.saleId) await applySalePaymentDelta(tx, schedule.saleId, -pay.amount);
      }
      await tx.payment.deleteMany({ where: { scheduleId: id } });
      await tx.paymentSchedule.update({
        where: { id },
        data: { status: 'pending', paidAt: null },
      });
    });
    for (const pay of payments) {
      await removeAutomaticMovement('encaissement', pay.id);
    }
    await audit(req, 'annulation', 'PaymentSchedule', id, schedule.label || id);
  }

  if (schedule.rentalId) await recalculateRentalBalances(schedule.rentalId);
  const updated = await prisma.paymentSchedule.findUnique({
    where: { id },
    include: { payments: { orderBy: { date: 'desc' } } },
  });
  res.json(updated);
});

router.delete('/schedules/:id/payments/:payId', async (req, res) => {
  const id = String(req.params.id);
  const payId = String(req.params.payId);
  const schedule = await prisma.paymentSchedule.findUnique({
    where: { id },
    include: { rental: true, sale: true, payments: true },
  });
  if (!schedule) return res.status(404).json({ message: 'Échéance introuvable' });
  if (!schedule.rentalId && !schedule.saleId) {
    return res.status(400).json({ message: 'Échéance non liée' });
  }
  if (schedule.saleId && schedule.sale && ['résiliée', 'annulée'].includes(schedule.sale.status)) {
    return res.status(400).json({ message: 'Vente non éligible' });
  }
  const pay = schedule.payments.find((row) => row.id === payId);
  if (!pay) return res.status(404).json({ message: 'Paiement introuvable' });

  const order = await assertScheduleOrder(schedule, id, 'cancel');
  if (order.error) return res.status(400).json({ message: order.error });

  await prisma.$transaction(async (tx) => {
    if (schedule.saleId) await applySalePaymentDelta(tx, schedule.saleId, -pay.amount);
    await tx.payment.delete({ where: { id: payId } });
  });
  await removeAutomaticMovement('encaissement', payId);
  await refreshScheduleFromPayments(id);
  if (schedule.rentalId) await recalculateRentalBalances(schedule.rentalId);
  await audit(req, 'annulation', 'Payment', payId, schedule.label || pay.receiptNo);
  const updated = await prisma.paymentSchedule.findUnique({
    where: { id },
    include: { payments: { orderBy: { date: 'desc' } } },
  });
  res.json(updated);
});

router.put('/schedules/:id', async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.paymentSchedule.findUnique({
    where: { id },
    include: { payments: true, sale: true },
  });
  if (!existing) return res.status(404).json({ message: 'Échéance introuvable' });
  if (existing.sale && ['résiliée', 'annulée'].includes(existing.sale.status)) {
    return res.status(400).json({ message: 'Vente non éligible' });
  }
  const data: Record<string, unknown> = {};
  if (req.body.dueDate) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(req.body.dueDate));
    const dueDate = match
      ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0)
      : new Date(req.body.dueDate);
    if (Number.isNaN(dueDate.getTime())) return res.status(400).json({ message: "Date d'échéance invalide" });
    data.dueDate = dueDate;
  }
  if (req.body.amount != null && req.body.amount !== '') {
    const amount = roundMad(Number(req.body.amount));
    if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ message: 'Montant invalide' });
    const paid = schedulePaidTotal(existing.payments);
    if (amount + 0.01 < paid) {
      return res.status(400).json({
        message: `Le montant ne peut pas être inférieur au déjà payé (${paid.toLocaleString('fr-MA')} MAD)`,
      });
    }
    data.amount = amount;
  }
  if (req.body.label != null) data.label = req.body.label;
  if (req.body.remark != null) data.remark = req.body.remark;
  if (req.body.status != null) {
    data.status = req.body.status;
    if (req.body.status === 'paid') data.paidAt = new Date();
    if (req.body.status === 'pending') data.paidAt = null;
  }
  const item = await prisma.paymentSchedule.update({ where: { id }, data });
  const kind = req.body.kind !== undefined ? scheduleKindOf(req.body.kind) : undefined;
  if (kind !== undefined && item.saleId) await saveScheduleKind(id, kind);
  if (req.body.amount != null && req.body.amount !== '') await refreshScheduleFromPayments(id);
  if (item.rentalId) await recalculateRentalBalances(item.rentalId);
  const fresh = await prisma.paymentSchedule.findUnique({ where: { id } });
  res.json(kind !== undefined ? { ...(fresh || item), kind } : (fresh || item));
});

router.delete('/schedules/:id', async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.paymentSchedule.findUnique({ where: { id } });
  await prisma.paymentSchedule.delete({ where: { id } });
  if (existing?.rentalId) await recalculateRentalBalances(existing.rentalId);
  res.json({ ok: true });
});

router.put('/rentals/:id', async (req, res) => {
  const id = String(req.params.id);
  const rental = await prisma.rental.findUnique({ where: { id } });
  if (!rental) return res.status(404).json({ message: 'Location introuvable' });
  if (rental.status === 'terminée') {
    return res.status(400).json({ message: 'Location terminée — modification impossible' });
  }
  const refusal = await rentalRefusal(rental.propertyId, 'edit');
  if (refusal) return res.status(400).json({ message: refusal });
  const data: Record<string, unknown> = {};
  if (req.body.description != null) data.description = req.body.description;
  if (req.body.contractType != null) data.contractType = req.body.contractType;
  if (req.body.contractDate != null) data.contractDate = new Date(req.body.contractDate);
  if (req.body.startDate != null && req.body.startDate !== '') data.startDate = new Date(req.body.startDate);
  if (req.body.endDate !== undefined) data.endDate = req.body.endDate ? new Date(req.body.endDate) : null;
  if (req.body.monthlyRent != null) {
    data.monthlyRent = Number(req.body.monthlyRent);
  }
  if (req.body.discount != null) data.discount = Number(req.body.discount);
  if (req.body.status != null) data.status = req.body.status;
  if (req.body.landlordSignatureDate !== undefined) data.landlordSignatureDate = req.body.landlordSignatureDate || null;
  if (req.body.landlordLegalizationNo !== undefined) data.landlordLegalizationNo = req.body.landlordLegalizationNo || null;
  if (req.body.tenantSignatureDate !== undefined) data.tenantSignatureDate = req.body.tenantSignatureDate || null;
  if (req.body.tenantLegalizationNo !== undefined) data.tenantLegalizationNo = req.body.tenantLegalizationNo || null;
  if (req.body.coClientIds !== undefined) {
    const parties = await resolvePartyIds(req.body.coClientIds, rental.clientId);
    if ('error' in parties) return res.status(400).json({ message: parties.error });
    await savePartyIds('Rental', id, parties.ids);
    await markParties(parties.ids, 'tenant');
  }
  const updated = await prisma.rental.update({ where: { id }, data });
  await applyPropertyOccupancy(updated.propertyId, req.body.propertyStatus, 'location');
  if (
    req.body.startDate != null ||
    req.body.endDate !== undefined ||
    req.body.monthlyRent != null
  ) {
    await syncRentalMonthSchedules(id);
  } else {
    await recalculateRentalBalances(id);
  }
  await audit(req, 'modification', 'Rental', id, updated.reference);
  const full = await prisma.rental.findUnique({
    where: { id },
    include: { schedules: { orderBy: { dueDate: 'asc' } } },
  });
  res.json(full);
});

router.post('/rentals/:id/terminate', async (req, res) => {
  const id = String(req.params.id);
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de résiliation obligatoire' });
  const rental = await prisma.rental.findUnique({ where: { id } });
  if (!rental) return res.status(404).json({ message: 'Location introuvable' });
  if (rental.status === 'terminée') {
    return res.status(400).json({ message: 'Location déjà terminée' });
  }
  const refusal = await rentalRefusal(rental.propertyId, 'edit');
  if (refusal) return res.status(400).json({ message: refusal });
  const updated = await prisma.$transaction(async (tx) => {
    const r = await tx.rental.update({
      where: { id },
      data: {
        status: 'terminée',
        description: rental.description ? `${rental.description}\n[Résiliation] ${motif}` : `[Résiliation] ${motif}`,
      },
    });
    await tx.property.update({
      where: { id: rental.propertyId },
      data: { status: 'disponible' },
    });
    return r;
  });
  await audit(req, 'résiliation', 'Rental', rental.id, motif);
  res.json(updated);
});

router.delete('/rentals/:id', async (req, res) => {
  const id = String(req.params.id);
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de suppression obligatoire' });
  const rental = await prisma.rental.findUnique({
    where: { id },
    include: { payments: { select: { id: true } } },
  });
  if (!rental) return res.status(404).json({ message: 'Location introuvable' });
  if (rental.payments.length > 0) {
    return res.status(400).json({
      message: 'Impossible de supprimer : des paiements existent. Supprimez d\'abord les encaissements liés.',
    });
  }
  const otherActive = await prisma.rental.count({
    where: { propertyId: rental.propertyId, id: { not: id }, status: 'active' },
  });
  await prisma.$transaction(async (tx) => {
    await tx.document.updateMany({ where: { rentalId: id }, data: { rentalId: null } });
    await tx.rental.delete({ where: { id } });
    if (!otherActive) {
      await tx.property.update({
        where: { id: rental.propertyId },
        data: { status: 'disponible' },
      });
    }
  });
  await audit(req, 'suppression', 'Rental', id, `${rental.reference}: ${motif}`);
  res.json({ ok: true });
});

function buildPaymentWhere(q: string, type: string, mode: string, dateFrom: Date | null, dateTo: Date | null) {
  return {
    AND: [
      q
        ? {
            OR: [
              { receiptNo: { contains: q } },
              { payerName: { contains: q } },
              { nature: { contains: q } },
              { operationType: { contains: q } },
              { operationNo: { contains: q } },
              { internalRef: { contains: q } },
              { bank: { contains: q } },
              { sale: { reference: { contains: q } } },
              { rental: { reference: { contains: q } } },
              { sale: { client: { lastName: { contains: q } } } },
              { sale: { client: { firstName: { contains: q } } } },
              { sale: { property: { name: { contains: q } } } },
              { rental: { client: { lastName: { contains: q } } } },
              { rental: { client: { firstName: { contains: q } } } },
              { rental: { property: { name: { contains: q } } } },
            ],
          }
        : {},
      type === 'vente' ? { saleId: { not: null } } : {},
      type === 'location' ? { rentalId: { not: null } } : {},
      mode ? { operationType: mode } : {},
      dateFrom || dateTo
        ? {
            date: {
              ...(dateFrom ? { gte: dateFrom } : {}),
              ...(dateTo ? { lte: dateTo } : {}),
            },
          }
        : {},
    ],
  };
}

router.get('/payments/stats', async (req, res) => {
  const dateFrom = req.query.dateFrom ? new Date(String(req.query.dateFrom)) : null;
  const dateTo = req.query.dateTo ? new Date(String(req.query.dateTo)) : null;
  const dateFilter =
    dateFrom || dateTo
      ? {
          date: {
            ...(dateFrom ? { gte: dateFrom } : {}),
            ...(dateTo ? { lte: dateTo } : {}),
          },
        }
      : {};

  const [total, ventes, locations, agg] = await Promise.all([
    prisma.payment.count({ where: dateFilter }),
    prisma.payment.count({ where: { ...dateFilter, saleId: { not: null } } }),
    prisma.payment.count({ where: { ...dateFilter, rentalId: { not: null } } }),
    prisma.payment.aggregate({ where: dateFilter, _sum: { amount: true } }),
  ]);
  res.json({
    total,
    ventes,
    locations,
    montantTotal: agg._sum.amount || 0,
  });
});

router.get('/payments/export/csv', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const type = String(req.query.type || '');
  const mode = String(req.query.mode || '');
  const dateFrom = req.query.dateFrom ? new Date(String(req.query.dateFrom)) : null;
  const dateTo = req.query.dateTo ? new Date(String(req.query.dateTo)) : null;
  const where = buildPaymentWhere(q, type, mode, dateFrom, dateTo);

  const payments = await prisma.payment.findMany({
    where,
    include: {
      sale: { include: { client: true } },
      rental: { include: { client: true } },
    },
    orderBy: { date: 'desc' },
  });
  const header = 'Date;Reçu;Type;Réf. transaction;Client;Montant;Mode;Nature';
  const rows = payments.map((p) => {
    const isSale = !!p.saleId;
    const ref = isSale ? p.sale?.reference : p.rental?.reference;
    const client = isSale
      ? p.sale?.client
        ? `${p.sale.client.firstName} ${p.sale.client.lastName}`
        : ''
      : p.rental?.client
        ? `${p.rental.client.firstName} ${p.rental.client.lastName}`
        : '';
    return [
      p.date.toISOString().slice(0, 10),
      p.receiptNo,
      isSale ? 'Vente' : 'Location',
      ref || '',
      client,
      p.amount,
      p.operationType || '',
      p.nature || '',
    ].join(';');
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=paiements-gic.csv');
  res.send('\uFEFF' + [header, ...rows].join('\n'));
});

router.get('/payments/export/xlsx', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const type = String(req.query.type || '');
  const mode = String(req.query.mode || '');
  const dateFrom = req.query.dateFrom ? new Date(String(req.query.dateFrom)) : null;
  const dateTo = req.query.dateTo ? new Date(String(req.query.dateTo)) : null;
  const where = buildPaymentWhere(q, type, mode, dateFrom, dateTo);
  const payments = await prisma.payment.findMany({
    where,
    include: { sale: { include: { client: true } }, rental: { include: { client: true } } },
    orderBy: { date: 'desc' },
  });
  sendExcel(
    res,
    'paiements-gic.xlsx',
    'Paiements',
    payments.map((p) => {
      const isSale = !!p.saleId;
      const client = isSale ? p.sale?.client : p.rental?.client;
      return {
        Date: p.date.toISOString().slice(0, 10),
        Reçu: p.receiptNo,
        Type: isSale ? 'Vente' : 'Location',
        'Réf. transaction': isSale ? p.sale?.reference : p.rental?.reference,
        Client: client ? `${client.firstName} ${client.lastName}` : '',
        Montant: p.amount,
        Mode: p.operationType || '',
        Nature: p.nature || '',
      };
    })
  );
});

router.get('/payments/export/pdf', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const type = String(req.query.type || '');
  const mode = String(req.query.mode || '');
  const dateFrom = req.query.dateFrom ? new Date(String(req.query.dateFrom)) : null;
  const dateTo = req.query.dateTo ? new Date(String(req.query.dateTo)) : null;
  const where = buildPaymentWhere(q, type, mode, dateFrom, dateTo);
  const payments = await prisma.payment.findMany({
    where,
    include: { sale: { include: { client: true } }, rental: { include: { client: true } } },
    orderBy: { date: 'desc' },
    take: 200,
  });
  await sendPdfTable(
    res,
    'paiements-gic.pdf',
    'Liste des paiements',
    [
      { key: 'date', label: 'Date' },
      { key: 'recu', label: 'Reçu' },
      { key: 'type', label: 'Type' },
      { key: 'client', label: 'Client' },
      { key: 'montant', label: 'Montant' },
    ],
    payments.map((p) => {
      const isSale = !!p.saleId;
      const client = isSale ? p.sale?.client : p.rental?.client;
      return {
        date: p.date.toISOString().slice(0, 10),
        recu: p.receiptNo,
        type: isSale ? 'Vente' : 'Location',
        client: client ? `${client.firstName} ${client.lastName}` : '',
        montant: p.amount,
      };
    })
  );
});

router.get('/payments', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const type = String(req.query.type || '');
  const mode = String(req.query.mode || '');
  const sort = String(req.query.sort || 'date');
  const order = req.query.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(500, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const dateFrom = req.query.dateFrom ? new Date(String(req.query.dateFrom)) : null;
  const dateTo = req.query.dateTo ? new Date(String(req.query.dateTo)) : null;
  const where = buildPaymentWhere(q, type, mode, dateFrom, dateTo);

  const orderBy =
    sort === 'amount'
      ? { amount: order as 'asc' | 'desc' }
      : sort === 'receiptNo'
        ? { receiptNo: order as 'asc' | 'desc' }
        : { date: order as 'asc' | 'desc' };

  const [items, total, agg] = await Promise.all([
    prisma.payment.findMany({
      where,
      include: {
        sale: {
          select: {
            id: true,
            reference: true,
            client: { select: { id: true, firstName: true, lastName: true, reference: true, phone1: true, phone2: true, email: true, identityNumber: true, address: true } },
            property: { select: propertyReceiptSelect },
          },
        },
        rental: {
          select: {
            id: true,
            reference: true,
            client: { select: { id: true, firstName: true, lastName: true, reference: true, phone1: true, phone2: true, email: true, identityNumber: true, address: true } },
            property: { select: propertyReceiptSelect },
          },
        },
      },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.payment.count({ where }),
    prisma.payment.aggregate({ where, _sum: { amount: true } }),
  ]);

  res.json({
    items,
    total,
    page,
    limit,
    pages: Math.ceil(total / limit) || 1,
    montantPage: items.reduce((s, p) => s + p.amount, 0),
    montantTotal: agg._sum.amount || 0,
  });
});

router.get('/payments/:id/history', async (req, res) => {
  const paymentId = String(req.params.id);
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: 'Payment', entityId: paymentId },
        { details: { contains: paymentId } },
      ],
    },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(logs);
});

router.get('/payments/:id', async (req, res) => {
  const payment = await prisma.payment.findUnique({
    where: { id: String(req.params.id) },
    include: {
      sale: {
        include: {
          client: true,
          property: {
            select: {
              id: true,
              reference: true,
              name: true,
              project: { select: { id: true, name: true } },
            },
          },
        },
      },
      rental: {
        include: {
          client: true,
          property: {
            select: {
              id: true,
              reference: true,
              name: true,
              project: { select: { id: true, name: true } },
            },
          },
        },
      },
    },
  });
  if (!payment) return res.status(404).json({ message: 'Paiement introuvable' });
  let cashAccountId: string | null = null;
  try {
    const rows = await prisma.$queryRawUnsafe<{ cashAccountId: string | null }[]>(
      `SELECT cashAccountId FROM Payment WHERE id = ? LIMIT 1`,
      payment.id,
    );
    cashAccountId = rows[0]?.cashAccountId || null;
  } catch {
    cashAccountId = null;
  }
  res.json({ ...payment, cashAccountId });
});

function deriveSaleStatus(sale: { status?: string | null; totalPaid?: number | null; remaining?: number | null }) {
  const current = String(sale.status || 'en_cours');
  if (['résiliée', 'annulée', 'brouillon'].includes(current)) return current;
  const remaining = Number(sale.remaining ?? 0);
  const paid = Number(sale.totalPaid ?? 0);
  if (remaining <= 0.009) return 'soldée';
  if (paid > 0.009) return 'en_cours_paiement';
  if (current === 'signée') return 'signée';
  return 'en_cours';
}

async function reflectSaleStatus<T extends { id: string; status: string; totalPaid: number; remaining: number }>(sale: T) {
  const status = deriveSaleStatus(sale);
  if (status === sale.status) return { ...sale, status };
  await prisma.sale.update({ where: { id: sale.id }, data: { status } });
  return { ...sale, status };
}

async function reflectSaleStatuses<T extends { id: string; status: string; totalPaid: number; remaining: number }>(items: T[]) {
  const changed = items.filter((sale) => deriveSaleStatus(sale) !== sale.status);
  await Promise.all(changed.map((sale) => prisma.sale.update({
    where: { id: sale.id },
    data: { status: deriveSaleStatus(sale) },
  })));
  return items.map((sale) => ({ ...sale, status: deriveSaleStatus(sale) }));
}

async function nextSaleReceipt(saleId: string, saleReference: string) {
  const rows = await prisma.payment.findMany({ where: { saleId }, select: { receiptNo: true } });
  return nextContractPaymentReceipt(saleReference, rows.map((row) => row.receiptNo));
}

async function nextRentalReceipt(rentalId: string, rentalReference: string) {
  const rows = await prisma.payment.findMany({ where: { rentalId }, select: { receiptNo: true } });
  return nextContractPaymentReceipt(rentalReference, rows.map((row) => row.receiptNo));
}

async function applySalePaymentDelta(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  saleId: string,
  delta: number
) {
  const sale = await tx.sale.findUnique({ where: { id: saleId } });
  if (!sale) throw new Error('Vente introuvable');
  const totalPaid = Math.max(0, sale.totalPaid + delta);
  const remaining = sale.netPrice - totalPaid;
  const status = deriveSaleStatus({ status: sale.status, totalPaid, remaining });
  await tx.sale.update({ where: { id: saleId }, data: { totalPaid, remaining, status } });
}

async function applyRentalPaymentDelta(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  rentalId: string,
  delta: number
) {
  const rental = await tx.rental.findUnique({ where: { id: rentalId } });
  if (!rental) throw new Error('Location introuvable');
  const totalPaid = Math.max(0, rental.totalPaid + delta);
  const remaining = Math.max(0, rental.remaining - delta);
  await tx.rental.update({ where: { id: rentalId }, data: { totalPaid, remaining } });
}

router.put('/payments/:id', upload.single('proof'), async (req, res) => {
  const id = String(req.params.id);
  const payment = await prisma.payment.findUnique({ where: { id } });
  if (!payment) return res.status(404).json({ message: 'Paiement introuvable' });

  const newAmount = req.body.amount != null ? Number(req.body.amount) : payment.amount;
  if (!Number.isFinite(newAmount) || newAmount <= 0) {
    return res.status(400).json({ message: 'Montant invalide' });
  }

  const nextOperationNo = req.body.operationNo !== undefined
    ? normalizePaymentRef(req.body.operationNo)
    : payment.operationNo;
  const nextOperationType = req.body.operationType !== undefined
    ? req.body.operationType
    : payment.operationType;
  const operationNoError = versementOperationNoError(nextOperationType, nextOperationNo);
  if (operationNoError) return res.status(400).json({ message: operationNoError });
  if (req.body.cashAccountId != null) {
    const bankAccount = await assertBankAccount(req.body.cashAccountId);
    if ('error' in bankAccount && bankAccount.error) return res.status(400).json({ message: bankAccount.error });
    await prisma.$executeRawUnsafe(`UPDATE Payment SET cashAccountId = ? WHERE id = ?`, bankAccount.accountId, id);
  }
  const nextInternalRef = req.body.internalRef !== undefined
    ? normalizePaymentRef(req.body.internalRef)
    : payment.internalRef;
  const duplicateRef = await duplicatePaymentRefMessage({
    operationNo: nextOperationNo,
    internalRef: nextInternalRef,
    excludeId: id,
  });
  if (duplicateRef) return res.status(400).json({ message: duplicateRef });

  if (payment.scheduleId && newAmount > Number(payment.amount) + 0.01) {
    const schedule = await prisma.paymentSchedule.findUnique({
      where: { id: payment.scheduleId },
      include: { payments: true },
    });
    if (schedule) {
      const others = schedulePaidTotal(schedule.payments.filter((p) => p.id !== payment.id));
      const max = roundMad(Math.max(0, schedule.amount - others));
      if (newAmount > max + 0.01) {
        return res.status(400).json({
          message: `Le montant dépasse le reste de l'échéance (${max.toLocaleString('fr-MA')} MAD)`,
        });
      }
    }
  }

  const delta = newAmount - payment.amount;
  const data: Record<string, unknown> = { amount: newAmount };
  if (req.body.date) {
    const parsed = parsePaymentDate(req.body.date);
    if ('error' in parsed) return res.status(400).json({ message: parsed.error });
    data.date = parsed;
  }
  if (req.body.nature !== undefined) data.nature = req.body.nature || null;
  if (req.body.operationType !== undefined) data.operationType = req.body.operationType || null;
  if (req.body.bank !== undefined) data.bank = req.body.bank || null;
  if (req.body.payerName !== undefined) data.payerName = req.body.payerName || null;
  if (req.body.operationNo !== undefined) data.operationNo = nextOperationNo;
  if (req.body.internalRef !== undefined) data.internalRef = nextInternalRef;
  if (req.file) data.proofFile = `/uploads/${req.file.filename}`;

  let updated;
  try {
    updated = await prisma.$transaction(async (tx) => {
      const row = await tx.payment.update({ where: { id }, data });
      if (delta !== 0) {
        if (payment.saleId) await applySalePaymentDelta(tx, payment.saleId, delta);
        if (payment.rentalId) await applyRentalPaymentDelta(tx, payment.rentalId, delta);
      }
      return row;
    });
  } catch (e) {
    const uniqueMsg = uniquePaymentViolationMessage(e);
    if (uniqueMsg) return res.status(400).json({ message: uniqueMsg });
    throw e;
  }

  if (payment.scheduleId && delta !== 0) await refreshScheduleFromPayments(payment.scheduleId);
  if (payment.rentalId && delta !== 0) await recalculateRentalBalances(payment.rentalId);
  await audit(req, 'modification', 'Payment', id, `${payment.receiptNo} — ${newAmount} MAD`);
  const full = await prisma.payment.findUnique({
    where: { id },
    include: { sale: { select: { reference: true } }, rental: { select: { reference: true } } },
  });
  if (full) await syncEncaissementMovement(full, req);
  res.json(updated);
});

router.delete('/payments/:id', async (req, res) => {
  const id = String(req.params.id);
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de suppression obligatoire' });

  const payment = await prisma.payment.findUnique({ where: { id } });
  if (!payment) return res.status(404).json({ message: 'Paiement introuvable' });
  const scheduleId = payment.scheduleId;

  await prisma.$transaction(async (tx) => {
    if (payment.saleId) await applySalePaymentDelta(tx, payment.saleId, -payment.amount);
    if (payment.rentalId) await applyRentalPaymentDelta(tx, payment.rentalId, -payment.amount);
    await tx.payment.delete({ where: { id } });
  });

  if (scheduleId) await refreshScheduleFromPayments(scheduleId);
  if (payment.rentalId) await recalculateRentalBalances(payment.rentalId);
  await removeAutomaticMovement('encaissement', id);
  await audit(req, 'suppression', 'Payment', id, `${payment.receiptNo} — ${motif}`);
  res.json({ ok: true });
});

/** Découpe un règlement de vente à échéancier sur les échéances impayées, dans l'ordre. */
async function saleScheduleAllocations(saleId: string, amount: number) {
  const sale = await prisma.sale.findUnique({
    where: { id: saleId },
    select: {
      paymentPlan: true,
      schedules: {
        orderBy: { dueDate: 'asc' },
        include: { payments: { select: { amount: true } } },
      },
    },
  });
  const schedules = sale?.schedules || [];
  const bySchedule = sale?.paymentPlan === 'echeancier' || (!sale?.paymentPlan && schedules.length > 0);
  if (!bySchedule || schedules.length === 0) {
    return [{ scheduleId: null as string | null, amount: roundMad(amount) }];
  }
  const slices: { scheduleId: string | null; amount: number }[] = [];
  let left = roundMad(amount);
  for (const schedule of schedules) {
    if (left <= 0.009) break;
    const reste = roundMad(Math.max(0, Number(schedule.amount) - schedulePaidTotal(schedule.payments)));
    if (reste <= 0.009) continue;
    const take = roundMad(Math.min(left, reste));
    slices.push({ scheduleId: schedule.id, amount: take });
    left = roundMad(left - take);
  }
  if (left > 0.009) slices.push({ scheduleId: null, amount: left });
  return slices.length ? slices : [{ scheduleId: null, amount: roundMad(amount) }];
}

function parsePaymentDate(raw: unknown): Date | { error: string } {
  const text = String(raw ?? '').trim();
  if (!text) return { error: 'La date du paiement est obligatoire' };
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  const date = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0)
    : new Date(text);
  if (Number.isNaN(date.getTime())) return { error: 'Date de paiement invalide' };
  return date;
}

function inUserWorkspace(req: Request, res: Response, next: (err?: unknown) => void, run: (req: Request, res: Response) => Promise<unknown>) {
  const user = req.user;
  runWithWorkspace(user?.workspaceId || DEMO_WORKSPACE, user?.role || '', () => {
    void run(req, res).catch(next);
  }, printUserName(user));
}

router.post('/payments', upload.single('proof'), (req, res, next) => {
  inUserWorkspace(req, res, next, postPayment);
});

async function postPayment(req: Request, res: Response) {
  let { saleId, rentalId, amount, nature, operationType, bank, payerName, operationNo, internalRef } = req.body;
  if ((!saleId && !rentalId) || amount == null) {
    return res.status(400).json({ message: 'Transaction et montant obligatoires' });
  }
  if (saleId && rentalId) {
    return res.status(400).json({ message: 'Vente ou location, pas les deux' });
  }
  if (Number(amount) <= 0) {
    return res.status(400).json({ message: 'Montant invalide' });
  }
  if (saleId) {
    const sale = await prisma.sale.findUnique({ where: { id: String(saleId) } });
    if (!sale) return res.status(404).json({ message: 'Vente introuvable' });
    if (['résiliée', 'annulée'].includes(sale.status)) {
      return res.status(400).json({ message: 'Vente non éligible au paiement' });
    }
    if (sale.status === 'soldée' || Number(sale.remaining) <= 0) {
      return res.status(400).json({ message: 'Cette vente est déjà soldée' });
    }
    if (Number(amount) > Number(sale.remaining) + 0.01) {
      return res.status(400).json({
        message: `Le montant dépasse le reste à payer (${Number(sale.remaining).toLocaleString('fr-MA')} MAD)`,
      });
    }
    if (nature === 'complement_avance') {
      const already = await prisma.payment.aggregate({
        where: { saleId, OR: [
          { nature: { in: ['acompte', 'Acompte', 'Avance', 'avance', 'complement_avance'] } },
        ] },
        _sum: { amount: true },
      });
      const gap = Math.max(0, Number(sale.advance || 0) - Number(already._sum.amount || 0));
      if (Number(amount) > gap + 0.01) {
        return res.status(400).json({
          message: `Le complément dépasse le reste de l'avance (${gap.toLocaleString('fr-MA')} MAD)`,
        });
      }
    }
  }
  if (rentalId) {
    rentalId = await resolveRentalId(rentalId);
    if (!rentalId) return res.status(404).json({ message: 'Location introuvable' });
  }
  const operationNoNorm = normalizePaymentRef(operationNo);
  const operationNoError = versementOperationNoError(operationType, operationNoNorm);
  if (operationNoError) return res.status(400).json({ message: operationNoError });
  const bankAccount = await assertBankAccount(req.body.cashAccountId);
  if ('error' in bankAccount && bankAccount.error) return res.status(400).json({ message: bankAccount.error });
  const internalRefNorm = normalizePaymentRef(internalRef);
  const duplicateRef = await duplicatePaymentRefMessage({ operationNo: operationNoNorm, internalRef: internalRefNorm });
  if (duplicateRef) return res.status(400).json({ message: duplicateRef });
  const linked = saleId
    ? await prisma.sale.findUnique({ where: { id: saleId }, select: { reference: true } })
    : await prisma.rental.findUnique({ where: { id: rentalId }, select: { reference: true } });
  const proofFile = req.file ? `/uploads/${req.file.filename}` : null;
  const paymentDate = parsePaymentDate(req.body.date);
  if ('error' in paymentDate) return res.status(400).json({ message: paymentDate.error });
  const saleSlices = saleId
    ? await saleScheduleAllocations(String(saleId), Number(amount))
    : [{ scheduleId: null as string | null, amount: Number(amount) }];
  let createdPayments: { id: string; receiptNo: string; scheduleId: string | null }[] = [];
  try {
  createdPayments = await prisma.$transaction(async (tx) => {
    const createdRows: { id: string; receiptNo: string; scheduleId: string | null }[] = [];
    for (let i = 0; i < (saleId ? saleSlices.length : 1); i += 1) {
      const slice = saleId ? saleSlices[i] : { scheduleId: null as string | null, amount: Number(amount) };
      const taken = await tx.payment.findMany({
        where: saleId ? { saleId } : { rentalId },
        select: { receiptNo: true },
      });
      const sliceReceipt = await nextContractPaymentReceipt(
        linked?.reference || (saleId ? 'VENTE' : 'LOCATION'),
        taken.map((row) => row.receiptNo),
      );
      const row = await tx.payment.create({
        data: {
          receiptNo: sliceReceipt,
          saleId: saleId || null,
          rentalId: rentalId || null,
          scheduleId: slice.scheduleId,
          amount: slice.amount,
          nature: nature || (slice.scheduleId ? 'echeance' : null),
          operationType,
          bank,
          payerName,
          operationNo: i === 0 ? operationNoNorm : null,
          internalRef: i === 0 ? internalRefNorm : null,
          proofFile: i === 0 ? proofFile : null,
          date: paymentDate,
        },
      });
      createdRows.push({ id: row.id, receiptNo: row.receiptNo, scheduleId: row.scheduleId });
    }
    if (saleId) {
      const sale = await tx.sale.findUnique({ where: { id: saleId } });
      if (!sale) throw new Error('Vente introuvable');
      const totalPaid = sale.totalPaid + Number(amount);
      const remaining = sale.netPrice - totalPaid;
      await tx.sale.update({
        where: { id: saleId },
        data: {
          totalPaid,
          remaining,
          status: deriveSaleStatus({ status: sale.status, totalPaid, remaining }),
        },
      });
    }
    if (rentalId) {
      const rental = await tx.rental.findUnique({ where: { id: rentalId } });
      if (!rental) throw new Error('Location introuvable');
      const totalPaid = rental.totalPaid + Number(amount);
      await tx.rental.update({
        where: { id: rentalId },
        data: { totalPaid, remaining: Math.max(0, rental.remaining - Number(amount)) },
      });
    }
    return createdRows;
  });
  } catch (e) {
    const uniqueMsg = uniquePaymentViolationMessage(e);
    if (uniqueMsg) return res.status(400).json({ message: uniqueMsg });
    throw e;
  }
  for (const row of createdPayments) {
    await prisma.$executeRawUnsafe(`UPDATE Payment SET cashAccountId = ? WHERE id = ?`, bankAccount.accountId, row.id);
    if (row.scheduleId) await refreshScheduleFromPayments(row.scheduleId);
    await audit(req, 'création', 'Payment', row.id, row.receiptNo);
    const full = await prisma.payment.findUnique({
      where: { id: row.id },
      include: { sale: { select: { reference: true } }, rental: { select: { reference: true } } },
    });
    if (full) await syncEncaissementMovement(full, req);
  }
  if (rentalId) await recalculateRentalBalances(rentalId);
  const first = createdPayments[0];
  await notifyAllAdmins(
    'Encaissement enregistré',
    `Reçu ${first?.receiptNo || ''} — ${Number(amount).toLocaleString('fr-MA')} MAD`,
    { link: '/encaissements', type: 'info' }
  );
  res.status(201).json(first);
}

export default router;
