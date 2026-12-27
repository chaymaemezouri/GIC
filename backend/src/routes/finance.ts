import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { audit } from '../lib/audit.js';
import { upload } from '../lib/upload.js';
import { sendExcel } from '../lib/exportExcel.js';
import { findMovementBySource } from '../lib/cashSync.js';
import { parseRib } from '../lib/rib.js';
import { CHAUFFEUR_CATEGORY } from '../lib/workforceScope.js';
import {
  CnssError, cnssBoard, deleteCnssLine, reopenCnssLine, saveCnssLine, setCnssMonthly,
} from '../lib/cnss.js';
import { ENGAGED_STATUSES } from '../lib/purchaseWorkflow.js';

function buildMovementWhere(
  accountId: string,
  q: string,
  dateFrom: Date | null,
  dateTo: Date | null,
  mode: string,
  type: string,
  holderUserId = ''
) {
  return {
    AND: [
      accountId ? { accountId } : {},
      holderUserId ? { account: { holderUserId } } : {},
      q
        ? {
            OR: [
              { designation: { contains: q } },
              { remark: { contains: q } },
              { notation: { contains: q } },
              { mode: { contains: q } },
              { sourceType: { contains: q } },
              { account: { name: { contains: q } } },
              { account: { bankName: { contains: q } } },
              { account: { rib: { contains: q } } },
            ],
          }
        : {},
      dateFrom || dateTo
        ? {
            date: {
              ...(dateFrom ? { gte: dateFrom } : {}),
              ...(dateTo ? { lte: dateTo } : {}),
            },
          }
        : {},
      mode ? { mode } : {},
      type === 'debit' ? { debit: { gt: 0 } } : {},
      type === 'credit' ? { credit: { gt: 0 } } : {},
    ],
  };
}

const movementUpload = upload.fields([
  { name: 'proof', maxCount: 1 },
  { name: 'invoice', maxCount: 1 },
  { name: 'deliveryNote', maxCount: 1 },
  { name: 'receptionPv', maxCount: 1 },
]);

const accountHolderInclude = {
  holderUser: { select: { id: true, firstName: true, lastName: true, email: true } },
} as const;

let notationColumnReady = false;
async function ensureNotationColumn() {
  if (notationColumnReady) return;
  const columns = [
    'ALTER TABLE CashMovement ADD COLUMN notation TEXT',
    'ALTER TABLE CashMovement ADD COLUMN operationNo TEXT',
    'ALTER TABLE CashMovement ADD COLUMN internalRef TEXT',
    'ALTER TABLE CashMovement ADD COLUMN payerName TEXT',
    'ALTER TABLE CashMovement ADD COLUMN reconnuId TEXT',
  ];
  for (const sql of columns) {
    try {
      await prisma.$executeRawUnsafe(sql);
    } catch {
      /* already exists */
    }
  }
  notationColumnReady = true;
}

async function attachNotations<T extends { id: string }>(rows: T[]): Promise<(T & {
  notation?: string | null;
  operationNo?: string | null;
  internalRef?: string | null;
  payerName?: string | null;
  reconnuId?: string | null;
  reconnuName?: string | null;
})[]> {
  if (!rows.length) return rows;
  await ensureNotationColumn();
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(',');
  const notes = await prisma.$queryRawUnsafe<{
    id: string;
    notation: string | null;
    operationNo: string | null;
    internalRef: string | null;
    payerName: string | null;
    reconnuId: string | null;
    reconnuName: string | null;
  }[]>(
    `SELECT m.id, m.notation, m.operationNo, m.internalRef, m.payerName, m.reconnuId,
            TRIM(COALESCE(r.firstName, '') || ' ' || COALESCE(r.lastName, '')) AS reconnuName
     FROM CashMovement m
     LEFT JOIN Reconnu r ON r.id = m.reconnuId
     WHERE m.id IN (${placeholders})`,
    ...ids,
  );
  const byId = new Map(notes.map((row) => [row.id, row]));
  return rows.map((row) => {
    const extra = byId.get(row.id);
    return {
      ...row,
      notation: extra?.notation ?? null,
      operationNo: extra?.operationNo ?? null,
      internalRef: extra?.internalRef ?? null,
      payerName: extra?.payerName ?? null,
      reconnuId: extra?.reconnuId ?? null,
      reconnuName: extra?.reconnuName?.trim() || null,
    };
  });
}

function operationNoFromRemark(remark: string | null | undefined) {
  const match = String(remark || '').match(/N° d['’]op[eé]ration\s+([^·]+)/i);
  return match?.[1]?.trim() || '';
}

async function refsById(table: string, column: string, ids: string[]) {
  if (!ids.length) return [] as Array<{ id: string; value: string | null }>;
  const marks = ids.map(() => '?').join(',');
  return prisma.$queryRawUnsafe<Array<{ id: string; value: string | null }>>(
    `SELECT id, "${column}" AS value FROM "${table}" WHERE id IN (${marks})`,
    ...ids,
  );
}

async function fillSourceOperationNos<T extends { sourceType?: string | null; sourceId?: string | null; operationNo?: string | null; remark?: string | null }>(rows: T[]) {
  const missing = rows.filter((row) => !String(row.operationNo || '').trim() && row.sourceId);
  const idsOf = (type: string) => missing.filter((row) => row.sourceType === type).map((row) => row.sourceId!);
  const byKey = new Map<string, string>();
  try {
    const [payments, purchases, subs] = await Promise.all([
      refsById('Payment', 'operationNo', idsOf('encaissement')),
      refsById('PurchasePayment', 'reference', idsOf('achat_paiement')),
      refsById('SubcontractorPayment', 'reference', idsOf('sous_traitance')),
    ]);
    for (const row of payments) {
      const value = String(row.value || '').trim();
      if (value) byKey.set(`encaissement:${row.id}`, value);
    }
    for (const row of purchases) {
      const value = String(row.value || '').trim();
      if (value) byKey.set(`achat_paiement:${row.id}`, value);
    }
    for (const row of subs) {
      const value = String(row.value || '').trim();
      if (value) byKey.set(`sous_traitance:${row.id}`, value);
    }
  } catch {
    /* le numéro reste lu dans la remarque */
  }
  return rows.map((row) => {
    if (String(row.operationNo || '').trim()) return row;
    const fromSource = row.sourceType && row.sourceId ? byKey.get(`${row.sourceType}:${row.sourceId}`) : '';
    const value = fromSource || operationNoFromRemark(row.remark);
    return value ? { ...row, operationNo: value } : row;
  });
}

async function saveMovementParties(id: string, body: Record<string, unknown>) {
  await ensureNotationColumn();
  const debit = Number(body.debit || 0);
  const credit = Number(body.credit || 0);
  const isDebit = debit > 0 && !(credit > 0);
  const operationNo = String(body.operationNo ?? '').trim() || null;
  const internalRef = isDebit ? null : (String(body.internalRef ?? '').trim() || null);
  const payerName = isDebit ? null : (String(body.payerName ?? '').trim() || null);
  const reconnuId = isDebit ? (String(body.reconnuId ?? '').trim() || null) : null;
  await prisma.$executeRawUnsafe(
    'UPDATE CashMovement SET operationNo = ?, internalRef = ?, payerName = ?, reconnuId = ? WHERE id = ?',
    operationNo,
    internalRef,
    payerName,
    reconnuId,
    id,
  );
}

async function saveNotation(id: string, value: unknown) {
  await ensureNotationColumn();
  const notation = String(value ?? '').trim() || null;
  await prisma.$executeRawUnsafe('UPDATE CashMovement SET notation = ? WHERE id = ?', notation, id);
  return notation;
}

async function entrepriseHrefForPayment(paymentId: string) {
  const pays = await prisma.$queryRawUnsafe<Array<{ companyName: string | null }>>(
    `SELECT s.companyName AS companyName
     FROM SubcontractorPayment p
     JOIN ChantierSubcontractor s ON s.id = p.subcontractorId
     WHERE p.id = ? LIMIT 1`,
    paymentId,
  );
  const name = String(pays[0]?.companyName || '').trim().toLowerCase();
  if (!name) return null;
  const firms = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT id FROM Entreprise WHERE lower(companyName) = ? LIMIT 1`,
    name,
  );
  return firms[0]?.id ? `/entreprises/${firms[0].id}` : null;
}

async function attachEntrepriseLinks<T extends { sourceType?: string | null; sourceId?: string | null }>(rows: T[]) {
  const ids = rows.filter((row) => row.sourceType === 'sous_traitance' && row.sourceId).map((row) => row.sourceId!);
  if (!ids.length) return rows.map((row) => ({ ...row, sourceHref: null as string | null }));
  const pays = await prisma.$queryRawUnsafe<Array<{ id: string; companyName: string | null }>>(
    `SELECT p.id AS id, s.companyName AS companyName
     FROM SubcontractorPayment p
     JOIN ChantierSubcontractor s ON s.id = p.subcontractorId
     WHERE p.id IN (${ids.map(() => '?').join(',')})`,
    ...ids,
  );
  const names = [...new Set(pays.map((row) => String(row.companyName || '').trim().toLowerCase()).filter(Boolean))];
  const firms = names.length
    ? await prisma.$queryRawUnsafe<Array<{ id: string; companyName: string }>>(
      `SELECT id, companyName FROM Entreprise WHERE lower(companyName) IN (${names.map(() => '?').join(',')})`,
      ...names,
    )
    : [];
  const byName = new Map(firms.map((firm) => [firm.companyName.trim().toLowerCase(), firm.id]));
  const byPay = new Map(pays.map((row) => [row.id, byName.get(String(row.companyName || '').trim().toLowerCase()) || null]));
  return rows.map((row) => {
    const entrepriseId = row.sourceType === 'sous_traitance' && row.sourceId ? byPay.get(row.sourceId) : null;
    return { ...row, sourceHref: entrepriseId ? `/entreprises/${entrepriseId}` : null };
  });
}

function firstUploaded(files: Express.Multer.File[] | undefined) {
  const f = files?.[0];
  return f ? `/uploads/${f.filename}` : undefined;
}

function movementFiles(req: Express.Request) {
  const files = req.files as { [field: string]: Express.Multer.File[] } | undefined;
  return {
    proofFile: firstUploaded(files?.proof),
    invoiceFile: firstUploaded(files?.invoice),
    deliveryNoteFile: firstUploaded(files?.deliveryNote),
    receptionPvFile: firstUploaded(files?.receptionPv),
  };
}

async function attachSourceProofs<T extends { proofFile?: string | null; sourceType?: string | null; sourceId?: string | null }>(
  rows: T[],
): Promise<T[]> {
  const missingPay = rows.filter((r) => !r.proofFile && r.sourceType === 'encaissement' && r.sourceId);
  const missingBuy = rows.filter((r) => !r.proofFile && r.sourceType === 'achat' && r.sourceId);
  if (!missingPay.length && !missingBuy.length) return rows;
  const [payments, purchases] = await Promise.all([
    missingPay.length
      ? prisma.payment.findMany({
          where: { id: { in: missingPay.map((m) => m.sourceId!) } },
          select: { id: true, proofFile: true },
        })
      : Promise.resolve([]),
    missingBuy.length
      ? prisma.purchase.findMany({
          where: { id: { in: missingBuy.map((m) => m.sourceId!) } },
          select: { id: true, proofFile: true },
        })
      : Promise.resolve([]),
  ]);
  const byPay = new Map(payments.map((p) => [p.id, p.proofFile]));
  const byBuy = new Map(purchases.map((p) => [p.id, p.proofFile]));
  return rows.map((r) => {
    if (r.proofFile || !r.sourceId) return r;
    const proof = r.sourceType === 'encaissement'
      ? byPay.get(r.sourceId)
      : r.sourceType === 'achat'
        ? byBuy.get(r.sourceId)
        : null;
    return proof ? { ...r, proofFile: proof } : r;
  });
}

function movementQueryFilters(req: { query: Record<string, unknown> }) {
  return {
    accountId: String(req.query.accountId || ''),
    q: String(req.query.q || '').trim(),
    mode: String(req.query.mode || ''),
    type: String(req.query.type || ''),
    holderUserId: String(req.query.holderUserId || ''),
    dateFrom: req.query.dateFrom ? new Date(String(req.query.dateFrom)) : null,
    dateTo: req.query.dateTo ? new Date(String(req.query.dateTo)) : null,
  };
}

const router = Router();
router.use(requireAuth);
router.use(requirePermission);

router.get('/accounts', async (_req, res) => {
  res.json(
    await prisma.cashAccount.findMany({
      where: { isActive: true },
      include: accountHolderInclude,
      orderBy: { name: 'asc' },
    })
  );
});

router.post('/accounts', async (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ message: 'Nom du compte obligatoire' });
  const rib = parseRib(req.body.rib);
  if (rib.error) return res.status(400).json({ message: rib.error });
  const account = await prisma.cashAccount.create({
    data: {
      name,
      type: req.body.type || 'caisse',
      holderUserId: req.body.holderUserId || null,
      rib: rib.rib,
      bankName: req.body.bankName || null,
      isActive: req.body.isActive !== false && req.body.isActive !== 'false',
    },
    include: accountHolderInclude,
  });
  await audit(req, 'création', 'CashAccount', account.id, account.name);
  res.status(201).json(account);
});

router.put('/accounts/:id', async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.cashAccount.findUnique({ where: { id } });
  if (!existing) return res.status(404).json({ message: 'Compte introuvable' });
  const data: Record<string, unknown> = {};
  if (req.body.name != null) data.name = String(req.body.name).trim();
  if (req.body.type != null) data.type = req.body.type;
  if (req.body.holderUserId !== undefined) data.holderUserId = req.body.holderUserId || null;
  if (req.body.rib !== undefined) {
    const rib = parseRib(req.body.rib);
    if (rib.error) return res.status(400).json({ message: rib.error });
    data.rib = rib.rib;
  }
  if (req.body.bankName !== undefined) data.bankName = req.body.bankName || null;
  if (req.body.isActive !== undefined) {
    data.isActive = req.body.isActive === true || req.body.isActive === 'true';
  }
  const account = await prisma.cashAccount.update({
    where: { id },
    data,
    include: accountHolderInclude,
  });
  await audit(req, 'modification', 'CashAccount', id, account.name);
  res.json(account);
});

router.delete('/accounts/:id', async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.cashAccount.findUnique({
    where: { id },
    include: { _count: { select: { movements: true } } },
  });
  if (!existing) return res.status(404).json({ message: 'Compte introuvable' });
  let linked = existing._count.movements;
  try {
    const rows = await prisma.$queryRawUnsafe<Array<{ n: number | bigint }>>(
      `SELECT (
        (SELECT COUNT(*) FROM PurchasePayment WHERE cashAccountId = ?) +
        (SELECT COUNT(*) FROM Payment WHERE cashAccountId = ?)
      ) AS n`,
      id,
      id,
    );
    linked += Number(rows[0]?.n || 0);
  } catch {
    linked = existing._count.movements;
  }
  if (linked > 0) {
    return res.status(400).json({ message: 'Ce compte a des mouvements — suppression impossible' });
  }
  await prisma.cashAccount.delete({ where: { id } });
  await audit(req, 'suppression', 'CashAccount', id, existing.name);
  res.json({ ok: true });
});

router.get('/movements/stats', async (req, res) => {
  const { accountId, q, mode, type, holderUserId, dateFrom, dateTo } = movementQueryFilters(req);
  const where = buildMovementWhere(accountId, q, dateFrom, dateTo, mode, type, holderUserId);
  const withProofWhere = { AND: [where, { proofFile: { not: null } }] };

  const [total, withProof, accounts, agg] = await Promise.all([
    prisma.cashMovement.count({ where }),
    prisma.cashMovement.count({ where: withProofWhere }),
    prisma.cashAccount.count({ where: { isActive: true } }),
    prisma.cashMovement.aggregate({ where, _sum: { debit: true, credit: true } }),
  ]);
  const debit = agg._sum.debit || 0;
  const credit = agg._sum.credit || 0;
  res.json({ total, withProof, accounts, debit, credit, solde: credit - debit });
});

router.get('/movements/export/csv', async (req, res) => {
  const { accountId, q, mode, type, holderUserId, dateFrom, dateTo } = movementQueryFilters(req);
  const where = buildMovementWhere(accountId, q, dateFrom, dateTo, mode, type, holderUserId);

  const movements = await fillSourceOperationNos(await attachNotations(
    await prisma.cashMovement.findMany({
      where,
      include: { account: true },
      orderBy: { date: 'desc' },
    }),
  ));
  const header = 'Date;Désignation;N° opération;Compte;Mode;Débit;Crédit;Remarque;Notation;Pièce';
  const rows = movements.map(
    (m) =>
      `${m.date.toISOString().slice(0, 10)};${m.designation};${m.operationNo || ''};${m.account.name};${m.mode || ''};${m.debit};${m.credit};${(m.remark || '').replace(/;/g, ',')};${(m.notation || '').replace(/;/g, ',')};${m.proofFile ? 'Oui' : 'Non'}`
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=caisse-gic.csv');
  res.send('\uFEFF' + [header, ...rows].join('\n'));
});

router.get('/movements/export/xlsx', async (req, res) => {
  const { accountId, q, mode, type, holderUserId, dateFrom, dateTo } = movementQueryFilters(req);
  const where = buildMovementWhere(accountId, q, dateFrom, dateTo, mode, type, holderUserId);

  const movements = await fillSourceOperationNos(await attachNotations(
    await prisma.cashMovement.findMany({
      where,
      include: { account: true },
      orderBy: { date: 'desc' },
      take: 5000,
    }),
  ));
  sendExcel(
    res,
    'caisse-gic.xlsx',
    'Caisse',
    movements.map((m) => ({
      Date: m.date.toISOString().slice(0, 10),
      Désignation: m.designation,
      'N° opération': m.operationNo || '',
      Compte: m.account.name,
      Mode: m.mode || '',
      Débit: m.debit,
      Crédit: m.credit,
      Remarque: m.remark || '',
      Notation: m.notation || '',
      Pièce: m.proofFile ? 'Oui' : 'Non',
    })),
  );
});

router.get('/movements', async (req, res) => {
  const { accountId, q, mode, type, holderUserId, dateFrom, dateTo } = movementQueryFilters(req);
  const sort = String(req.query.sort || 'date');
  const order = req.query.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;

  const where = buildMovementWhere(accountId, q, dateFrom, dateTo, mode, type, holderUserId);
  const orderBy =
    sort === 'designation'
      ? { designation: order as 'asc' | 'desc' }
      : sort === 'debit'
        ? { debit: order as 'asc' | 'desc' }
        : sort === 'credit'
          ? { credit: order as 'asc' | 'desc' }
          : { date: order as 'asc' | 'desc' };

  const [items, total, agg] = await Promise.all([
    prisma.cashMovement.findMany({
      where,
      include: { account: { include: accountHolderInclude } },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.cashMovement.count({ where }),
    prisma.cashMovement.aggregate({ where, _sum: { debit: true, credit: true } }),
  ]);

  const debit = agg._sum.debit || 0;
  const credit = agg._sum.credit || 0;
  const withProof = await attachSourceProofs(items);
  const withNotes = await fillSourceOperationNos(await attachNotations(withProof));
  const withLinks = await attachEntrepriseLinks(withNotes);
  res.json({
    items: withLinks,
    total,
    page,
    limit,
    pages: Math.ceil(total / limit) || 1,
    totals: { debit, credit, solde: credit - debit },
  });
});

router.post('/movements', movementUpload, async (req, res) => {
  const { designation, accountId, mode, remark, date } = req.body;
  const debit = Number(req.body.debit || 0);
  const credit = Number(req.body.credit || 0);
  if (!designation || !accountId) {
    return res.status(400).json({ message: 'Désignation et compte obligatoires' });
  }
  if ((!debit && !credit) || (debit > 0 && credit > 0)) {
    return res.status(400).json({ message: 'Renseigner un débit ou un crédit (pas les deux)' });
  }
  const account = await prisma.cashAccount.findUnique({ where: { id: accountId } });
  if (!account) return res.status(404).json({ message: 'Compte introuvable' });
  if (account.type !== 'banque') return res.status(400).json({ message: 'Choisissez un compte bancaire' });
  const files = movementFiles(req);
  const movement = await prisma.cashMovement.create({
    data: {
      designation,
      accountId,
      mode: mode || null,
      debit: debit || 0,
      credit: credit || 0,
      remark: remark || null,
      date: date ? new Date(date) : new Date(),
      proofFile: files.proofFile || null,
      invoiceFile: files.invoiceFile || null,
      deliveryNoteFile: files.deliveryNoteFile || null,
      receptionPvFile: files.receptionPvFile || null,
      createdBy: req.user?.email || req.user?.id || null,
      isAutomatic: false,
      sourceType: 'manuel',
    },
    include: { account: { include: accountHolderInclude } },
  });
  await saveNotation(movement.id, req.body.notation);
  await saveMovementParties(movement.id, req.body);
  await audit(req, 'création', 'CashMovement', movement.id, designation);
  const [created] = await attachNotations([movement]);
  res.status(201).json(created);
});

router.get('/movements/:id/history', async (req, res) => {
  const movementId = String(req.params.id);
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: 'CashMovement', entityId: movementId },
        { details: { contains: movementId } },
      ],
    },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(logs);
});

router.get('/movements/:id', async (req, res) => {
  const movement = await prisma.cashMovement.findUnique({
    where: { id: String(req.params.id) },
    include: { account: { include: accountHolderInclude } },
  });
  if (!movement) return res.status(404).json({ message: 'Mouvement introuvable' });
  const [withProof] = await attachSourceProofs([movement]);

  let sourceHref: string | null = null;
  if (movement.sourceType === 'encaissement' && movement.sourceId) {
    sourceHref = `/encaissements/${movement.sourceId}`;
  } else if (movement.sourceType === 'achat' && movement.sourceId) {
    sourceHref = `/achats/${movement.sourceId}`;
  } else if (movement.sourceType === 'achat_paiement' && movement.sourceId) {
    const payment = await prisma.purchasePayment.findUnique({
      where: { id: movement.sourceId },
      select: { purchaseId: true },
    });
    if (payment) sourceHref = `/achats/${payment.purchaseId}`;
  } else if (movement.sourceType === 'main_oeuvre' && movement.sourceId) {
    if (movement.sourceId.startsWith('avance:')) {
      const pointage = await prisma.pointage.findUnique({
        where: { id: movement.sourceId.slice('avance:'.length) },
        select: { workforceId: true },
      });
      if (pointage) sourceHref = `/salaires/${pointage.workforceId}`;
    } else if (movement.sourceId.startsWith('avance-adj:')) {
      const rows = await prisma.$queryRawUnsafe<Array<{ workforceId: string }>>(
        'SELECT workforceId FROM WorkforcePayrollAdjustment WHERE id = ? LIMIT 1',
        movement.sourceId.slice('avance-adj:'.length),
      );
      if (rows[0]?.workforceId) sourceHref = `/salaires/${rows[0].workforceId}`;
    } else {
      const payroll = await prisma.workforcePayrollRecord.findUnique({
        where: { id: movement.sourceId },
        select: { workforceId: true },
      });
      if (payroll) sourceHref = `/salaires/${payroll.workforceId}`;
    }
  } else if (movement.sourceType === 'equipe_interne' && movement.sourceId) {
    const record = await prisma.internalStaffSalaryRecord.findUnique({
      where: { id: movement.sourceId },
      select: { staffId: true },
    });
    if (record) sourceHref = `/equipe-interne/${record.staffId}`;
  } else if (movement.sourceType === 'maintenance' && movement.sourceId) {
    sourceHref = `/maintenance/${movement.sourceId}`;
  } else if (movement.sourceType === 'carburant' && movement.sourceId) {
    const log = await prisma.fuelLog.findUnique({
      where: { id: movement.sourceId },
      select: { enginId: true },
    });
    if (log) sourceHref = `/engins/${log.enginId}`;
  } else if (movement.sourceType === 'sous_traitance' && movement.sourceId) {
    sourceHref = await entrepriseHrefForPayment(movement.sourceId);
  }

  const [withNotes] = await fillSourceOperationNos(await attachNotations([withProof]));
  res.json({ ...withNotes, sourceHref });
});

router.put('/movements/:id/notation', async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.cashMovement.findUnique({
    where: { id },
    include: { account: { include: accountHolderInclude } },
  });
  if (!existing) return res.status(404).json({ message: 'Mouvement introuvable' });
  await saveNotation(id, req.body.notation);
  await audit(req, 'modification', 'CashMovement', id, `Notation — ${existing.designation}`);
  const [withProof] = await attachSourceProofs([existing]);
  const [withNotes] = await attachNotations([withProof]);
  res.json(withNotes);
});

router.put('/movements/:id', movementUpload, async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.cashMovement.findUnique({ where: { id } });
  if (!existing) return res.status(404).json({ message: 'Mouvement introuvable' });
  if (existing.isAutomatic) {
    return res.status(403).json({
      message: 'Ce mouvement est généré automatiquement et ne peut pas être modifié.',
    });
  }
  const data: Record<string, unknown> = {};
  if (req.body.designation != null) data.designation = req.body.designation;
  if (req.body.accountId != null) {
    const account = await prisma.cashAccount.findUnique({ where: { id: String(req.body.accountId) } });
    if (!account || account.type !== 'banque') {
      return res.status(400).json({ message: 'Choisissez un compte bancaire' });
    }
    data.accountId = account.id;
  }
  if (req.body.mode !== undefined) data.mode = req.body.mode || null;
  if (req.body.remark !== undefined) data.remark = req.body.remark || null;
  if (req.body.date) data.date = new Date(req.body.date);
  if (req.body.debit != null || req.body.credit != null) {
    const debit = req.body.debit != null ? Number(req.body.debit) : existing.debit;
    const credit = req.body.credit != null ? Number(req.body.credit) : existing.credit;
    if ((!debit && !credit) || (debit > 0 && credit > 0)) {
      return res.status(400).json({ message: 'Renseigner un débit ou un crédit (pas les deux)' });
    }
    data.debit = debit || 0;
    data.credit = credit || 0;
  }
  const files = movementFiles(req);
  if (files.proofFile) data.proofFile = files.proofFile;
  if (files.invoiceFile) data.invoiceFile = files.invoiceFile;
  if (files.deliveryNoteFile) data.deliveryNoteFile = files.deliveryNoteFile;
  if (files.receptionPvFile) data.receptionPvFile = files.receptionPvFile;
  const movement = await prisma.cashMovement.update({
    where: { id },
    data,
    include: { account: { include: accountHolderInclude } },
  });
  if (req.body.notation !== undefined) await saveNotation(id, req.body.notation);
  await saveMovementParties(id, { ...req.body, debit: data.debit ?? existing.debit, credit: data.credit ?? existing.credit });
  await audit(req, 'modification', 'CashMovement', id, movement.designation);
  const [updated] = await attachNotations([movement]);
  res.json(updated);
});

router.delete('/movements/:id', async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.cashMovement.findUnique({ where: { id } });
  if (!existing) return res.status(404).json({ message: 'Mouvement introuvable' });
  if (existing.isAutomatic) {
    return res.status(403).json({
      message: 'Ce mouvement est généré automatiquement. Supprimez ou modifiez l\'opération source.',
    });
  }
  await prisma.cashMovement.delete({ where: { id } });
  await audit(req, 'suppression', 'CashMovement', id, existing.designation);
  res.json({ ok: true });
});

router.get('/comptabilite/stats', async (req, res) => {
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

  const [paymentAgg, movementAgg, purchaseAgg, saleAgg, accounts] = await Promise.all([
    prisma.payment.aggregate({ _sum: { amount: true }, _count: true, where: dateFilter }),
    prisma.cashMovement.aggregate({ _sum: { debit: true, credit: true }, where: dateFilter }),
    prisma.purchase.aggregate({
      _sum: { totalPrice: true },
      where: { status: { in: ENGAGED_STATUSES }, ...dateFilter },
    }),
    prisma.sale.aggregate({ _sum: { totalPaid: true, remaining: true, netPrice: true } }),
    prisma.cashAccount.count({ where: { isActive: true } }),
  ]);
  const encaissements = paymentAgg._sum.amount || 0;
  const credits = movementAgg._sum.credit || 0;
  const debits = movementAgg._sum.debit || 0;
  res.json({
    encaissements,
    paiementsCount: paymentAgg._count,
    caisseSolde: credits - debits,
    caisseCredit: credits,
    caisseDebit: debits,
    achatsValides: purchaseAgg._sum.totalPrice || 0,
    ventesEncaisse: saleAgg._sum.totalPaid || 0,
    ventesReste: saleAgg._sum.remaining || 0,
    ventesVolume: saleAgg._sum.netPrice || 0,
    comptesActifs: accounts,
    tvaEstimee: Math.round(encaissements * 0.2),
  });
});

router.get('/comptabilite/journal', async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const type = String(req.query.type || '');
  const sort = String(req.query.sort || 'date');
  const order = req.query.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 30));
  const dateFrom = req.query.dateFrom ? new Date(String(req.query.dateFrom)) : null;
  const dateTo = req.query.dateTo ? new Date(String(req.query.dateTo)) : null;

  type JournalEntry = {
    id: string;
    date: Date;
    type: string;
    reference: string;
    label: string;
    debit: number;
    credit: number;
    mode?: string | null;
    entityType?: string;
    entityId?: string;
  };

  const entries: JournalEntry[] = [];

  const [payments, movements, purchases] = await Promise.all([
    prisma.payment.findMany({
      where: {
        AND: [
          dateFrom || dateTo
            ? {
                date: {
                  ...(dateFrom ? { gte: dateFrom } : {}),
                  ...(dateTo ? { lte: dateTo } : {}),
                },
              }
            : {},
        ],
      },
      include: { sale: true, rental: true },
      orderBy: { date: 'desc' },
      take: 500,
    }),
    prisma.cashMovement.findMany({
      where: {
        AND: [
          dateFrom || dateTo
            ? {
                date: {
                  ...(dateFrom ? { gte: dateFrom } : {}),
                  ...(dateTo ? { lte: dateTo } : {}),
                },
              }
            : {},
        ],
      },
      include: { account: true },
      orderBy: { date: 'desc' },
      take: 500,
    }),
    prisma.purchase.findMany({
      where: {
        status: { in: ENGAGED_STATUSES },
        AND: [
          dateFrom || dateTo
            ? {
                date: {
                  ...(dateFrom ? { gte: dateFrom } : {}),
                  ...(dateTo ? { lte: dateTo } : {}),
                },
              }
            : {},
        ],
      },
      orderBy: { date: 'desc' },
      take: 500,
    }),
  ]);

  for (const p of payments) {
    entries.push({
      id: `pay-${p.id}`,
      date: p.date,
      type: 'encaissement',
      reference: p.receiptNo,
      label: p.saleId ? `Encaissement vente ${p.sale?.reference || ''}` : `Encaissement location ${p.rental?.reference || ''}`,
      debit: 0,
      credit: p.amount,
      mode: p.operationType,
      entityType: 'payment',
      entityId: p.id,
    });
  }
  for (const m of movements) {
    entries.push({
      id: `mv-${m.id}`,
      date: m.date,
      type: 'caisse',
      reference: m.id.slice(0, 8),
      label: `${m.designation} (${m.account.name})`,
      debit: m.debit,
      credit: m.credit,
      mode: m.mode,
      entityType: 'movement',
      entityId: m.id,
    });
  }
  for (const a of purchases) {
    entries.push({
      id: `ach-${a.id}`,
      date: a.date,
      type: 'achat',
      reference: a.reference,
      label: a.designation,
      debit: a.totalPrice,
      credit: 0,
      mode: a.paymentMode,
      entityType: 'purchase',
      entityId: a.id,
    });
  }

  let filtered = entries;
  if (type) filtered = filtered.filter((e) => e.type === type);
  if (q) {
    filtered = filtered.filter(
      (e) =>
        e.label.toLowerCase().includes(q) ||
        e.reference.toLowerCase().includes(q) ||
        e.type.includes(q)
    );
  }

  const sortMult = order === 'asc' ? 1 : -1;
  filtered = [...filtered].sort((a, b) => {
    if (sort === 'debit') return (a.debit - b.debit) * sortMult;
    if (sort === 'credit') return (a.credit - b.credit) * sortMult;
    return (a.date.getTime() - b.date.getTime()) * sortMult;
  });

  const total = filtered.length;
  const skip = (page - 1) * limit;
  const items = filtered.slice(skip, skip + limit);
  const totals = filtered.reduce(
    (acc, e) => ({ debit: acc.debit + e.debit, credit: acc.credit + e.credit }),
    { debit: 0, credit: 0 }
  );

  res.json({
    items,
    total,
    page,
    limit,
    pages: Math.ceil(total / limit) || 1,
    totals,
  });
});

router.get('/comptabilite/journal/export/csv', async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const type = String(req.query.type || '');
  const dateFrom = req.query.dateFrom ? new Date(String(req.query.dateFrom)) : null;
  const dateTo = req.query.dateTo ? new Date(String(req.query.dateTo)) : null;

  type JournalEntry = { date: Date; type: string; reference: string; label: string; debit: number; credit: number; mode?: string | null };
  const entries: JournalEntry[] = [];

  const dateFilter =
    dateFrom || dateTo
      ? { date: { ...(dateFrom ? { gte: dateFrom } : {}), ...(dateTo ? { lte: dateTo } : {}) } }
      : undefined;

  const [payments, movements, purchases] = await Promise.all([
    prisma.payment.findMany({ where: dateFilter, include: { sale: true, rental: true }, orderBy: { date: 'desc' }, take: 1000 }),
    prisma.cashMovement.findMany({ where: dateFilter, include: { account: true }, orderBy: { date: 'desc' }, take: 1000 }),
    prisma.purchase.findMany({ where: { status: { in: ENGAGED_STATUSES }, ...(dateFilter || {}) }, orderBy: { date: 'desc' }, take: 1000 }),
  ]);

  for (const p of payments) {
    entries.push({
      date: p.date, type: 'encaissement', reference: p.receiptNo,
      label: p.saleId ? `Encaissement vente ${p.sale?.reference || ''}` : `Encaissement location ${p.rental?.reference || ''}`,
      debit: 0, credit: p.amount, mode: p.operationType,
    });
  }
  for (const m of movements) {
    entries.push({
      date: m.date, type: 'caisse', reference: m.id.slice(0, 8),
      label: `${m.designation} (${m.account.name})`, debit: m.debit, credit: m.credit, mode: m.mode,
    });
  }
  for (const a of purchases) {
    entries.push({ date: a.date, type: 'achat', reference: a.reference, label: a.designation, debit: a.totalPrice, credit: 0, mode: a.paymentMode });
  }

  let filtered = entries.sort((a, b) => b.date.getTime() - a.date.getTime());
  if (type) filtered = filtered.filter((e) => e.type === type);
  if (q) filtered = filtered.filter((e) => e.label.toLowerCase().includes(q) || e.reference.toLowerCase().includes(q));

  const header = 'Date;Type;Référence;Libellé;Mode;Débit;Crédit';
  const rows = filtered.map((e) =>
    [e.date.toISOString().slice(0, 10), e.type, e.reference, e.label.replace(/;/g, ','), e.mode || '', e.debit, e.credit].join(';')
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=journal-comptable-gic.csv');
  res.send('\uFEFF' + [header, ...rows].join('\n'));
});

router.get('/decaissements/stats', async (req, res) => {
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

  const [achats, mainOeuvre, chauffeursPayroll, equipeInterne, maintenanceAgg, fuelAgg, movementAgg] = await Promise.all([
    prisma.purchasePayment.aggregate({
      _sum: { amount: true },
      _count: true,
      where: dateFilter,
    }),
    prisma.workforcePayrollRecord.aggregate({
      _sum: { amountPaid: true, remaining: true, netDue: true },
      _count: true,
      where: {
        amountPaid: { gt: 0 },
        workforce: { NOT: { category: CHAUFFEUR_CATEGORY } },
        ...(dateFrom || dateTo
          ? {
              paidAt: {
                ...(dateFrom ? { gte: dateFrom } : {}),
                ...(dateTo ? { lte: dateTo } : {}),
              },
            }
          : {}),
      },
    }),
    prisma.workforcePayrollRecord.aggregate({
      _sum: { amountPaid: true, remaining: true, netDue: true },
      _count: true,
      where: {
        amountPaid: { gt: 0 },
        workforce: { category: CHAUFFEUR_CATEGORY },
        ...(dateFrom || dateTo
          ? {
              paidAt: {
                ...(dateFrom ? { gte: dateFrom } : {}),
                ...(dateTo ? { lte: dateTo } : {}),
              },
            }
          : {}),
      },
    }),
    prisma.internalStaffSalaryRecord.aggregate({
      _sum: { netSalary: true, advance: true },
      _count: true,
      where: {
        status: 'payé',
        ...(dateFrom || dateTo
          ? {
              paidAt: {
                ...(dateFrom ? { gte: dateFrom } : {}),
                ...(dateTo ? { lte: dateTo } : {}),
              },
            }
          : {}),
      },
    }),
    prisma.maintenance.aggregate({
      _sum: { budget: true },
      _count: true,
      where: {
        budget: { gt: 0 },
        ...(dateFrom || dateTo
          ? {
              date: {
                ...(dateFrom ? { gte: dateFrom } : {}),
                ...(dateTo ? { lte: dateTo } : {}),
              },
            }
          : {}),
      },
    }),
    prisma.fuelLog.aggregate({
      _sum: { cost: true },
      _count: true,
      where: {
        cost: { gt: 0 },
        ...(dateFrom || dateTo
          ? {
              date: {
                ...(dateFrom ? { gte: dateFrom } : {}),
                ...(dateTo ? { lte: dateTo } : {}),
              },
            }
          : {}),
      },
    }),
    prisma.cashMovement.aggregate({
      _sum: { debit: true },
      where: { debit: { gt: 0 }, isAutomatic: true, ...dateFilter },
    }),
  ]);

  res.json({
    totalDebit: movementAgg._sum.debit || 0,
    achats: achats._sum.amount || 0,
    achatsCount: achats._count,
    mainOeuvre: mainOeuvre._sum.amountPaid || 0,
    mainOeuvreDue: mainOeuvre._sum.netDue || 0,
    mainOeuvreRemaining: mainOeuvre._sum.remaining || 0,
    mainOeuvreCount: mainOeuvre._count,
    chauffeurs: chauffeursPayroll._sum.amountPaid || 0,
    chauffeursDue: chauffeursPayroll._sum.netDue || 0,
    chauffeursRemaining: chauffeursPayroll._sum.remaining || 0,
    chauffeursCount: chauffeursPayroll._count,
    equipeInterne: equipeInterne._sum.netSalary || 0,
    equipeInterneCount: equipeInterne._count,
    maintenance: maintenanceAgg._sum.budget || 0,
    maintenanceCount: maintenanceAgg._count,
    carburant: fuelAgg._sum.cost || 0,
    carburantCount: fuelAgg._count,
  });
});

router.get('/decaissements', async (req, res) => {
  const category = String(req.query.category || 'all');
  const q = String(req.query.q || '').trim().toLowerCase();
  const dateFrom = req.query.dateFrom ? new Date(String(req.query.dateFrom)) : null;
  const dateTo = req.query.dateTo ? new Date(String(req.query.dateTo)) : null;
  if (dateTo) dateTo.setHours(23, 59, 59, 999);
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 30));

  type Item = {
    id: string;
    date: Date;
    category: string;
    reference: string;
    label: string;
    amount: number;
    remaining?: number;
    mode?: string | null;
    status: string;
    entityType: string;
    entityId: string;
    brut?: number;
    advances?: number;
    bonuses?: number;
    netDue?: number;
    amountPaid?: number;
    baseSalary?: number;
    advance?: number;
    netSalary?: number;
    period?: string;
    supplier?: string;
    engin?: string;
  };

  const items: Item[] = [];
  const includeAll = category === 'all';
  const dateFilter =
    dateFrom || dateTo
      ? { date: { ...(dateFrom ? { gte: dateFrom } : {}), ...(dateTo ? { lte: dateTo } : {}) } }
      : undefined;
  const paidAtFilter =
    dateFrom || dateTo
      ? {
          paidAt: {
            not: null,
            ...(dateFrom ? { gte: dateFrom } : {}),
            ...(dateTo ? { lte: dateTo } : {}),
          },
        }
      : { paidAt: { not: null } };

  if (includeAll || category === 'achat') {
    const purchasePayments = await prisma.purchasePayment.findMany({
      where: dateFilter || {},
      include: {
        purchase: {
          select: { id: true, reference: true, designation: true, status: true, supplier: { select: { companyName: true } } },
        },
      },
      orderBy: { date: 'desc' },
      take: 500,
    });
    const kindLabels: Record<string, string> = { avance: 'Avance', complement: 'Paiement', solde: 'Solde' };
    for (const pay of purchasePayments) {
      items.push({
        id: `achp-${pay.id}`,
        date: pay.date,
        category: 'achat',
        reference: pay.purchase.reference,
        label: `${kindLabels[pay.kind] || 'Paiement'} — ${pay.purchase.designation}`,
        supplier: pay.purchase.supplier?.companyName || undefined,
        amount: pay.amount,
        mode: pay.mode,
        status: pay.purchase.status,
        entityType: 'purchase',
        entityId: pay.purchase.id,
      });
    }
  }

  const payrollCategories: Array<'main_oeuvre' | 'chauffeurs'> = includeAll
    ? ['main_oeuvre', 'chauffeurs']
    : category === 'chauffeurs'
      ? ['chauffeurs']
      : category === 'main_oeuvre'
        ? ['main_oeuvre']
        : [];

  for (const pc of payrollCategories) {
    const isChauffeur = pc === 'chauffeurs';
    const workforceWhere = isChauffeur
      ? { category: CHAUFFEUR_CATEGORY }
      : { NOT: { category: CHAUFFEUR_CATEGORY } };
    const itemCategory = pc;
    const idPrefix = isChauffeur ? 'ch' : 'mo';

    const payrolls = await prisma.workforcePayrollRecord.findMany({
      where: {
        amountPaid: { gt: 0 },
        ...paidAtFilter,
        workforce: workforceWhere,
      },
      include: {
        workforce: { select: { firstName: true, lastName: true, reference: true, category: true } },
      },
      orderBy: { paidAt: 'desc' },
      take: 500,
    });
    for (const p of payrolls) {
      const period = `${String(p.periodMonth).padStart(2, '0')}/${p.periodYear}`;
      items.push({
        id: `${idPrefix}-${p.id}`,
        date: p.paidAt || p.updatedAt,
        category: itemCategory,
        reference: p.reference || period,
        label: `${p.workforce.firstName} ${p.workforce.lastName}`,
        period,
        brut: p.brut,
        advances: p.advances,
        bonuses: p.bonuses,
        netDue: p.netDue,
        amountPaid: p.amountPaid,
        amount: p.amountPaid,
        remaining: p.remaining,
        mode: p.paymentMode,
        status: p.status,
        entityType: 'workforce_payroll',
        entityId: p.workforceId,
      });
    }
  }

  if (includeAll || category === 'equipe_interne') {
    const records = await prisma.internalStaffSalaryRecord.findMany({
      where: {
        status: 'payé',
        ...paidAtFilter,
      },
      include: { staff: { select: { firstName: true, lastName: true, reference: true } } },
      orderBy: { paidAt: 'desc' },
      take: 500,
    });
    for (const r of records) {
      const period = `${String(r.periodMonth).padStart(2, '0')}/${r.periodYear}`;
      items.push({
        id: `ei-${r.id}`,
        date: r.paidAt || r.updatedAt,
        category: 'equipe_interne',
        reference: r.staff.reference || period,
        label: `${r.staff.firstName} ${r.staff.lastName}`,
        period,
        baseSalary: r.baseSalary,
        advance: r.advance,
        bonuses: r.bonus,
        netSalary: r.netSalary,
        amount: r.netSalary,
        remaining: 0,
        mode: 'virement',
        status: r.status,
        entityType: 'staff_salary',
        entityId: r.staffId,
      });
    }
  }

  if (includeAll || category === 'maintenance') {
    const maintenances = await prisma.maintenance.findMany({
      where: {
        budget: { gt: 0 },
        ...(dateFilter || {}),
      },
      include: {
        engin: { select: { id: true, brand: true, matricule: true, genre: true } },
      },
      orderBy: { date: 'desc' },
      take: 500,
    });
    for (const m of maintenances) {
      const enginLabel = m.engin
        ? `${m.engin.brand || m.engin.genre || 'Engin'} ${m.engin.matricule || ''}`.trim()
        : 'Engin';
      items.push({
        id: `mnt-${m.id}`,
        date: m.date,
        category: 'maintenance',
        reference: m.id.slice(0, 8).toUpperCase(),
        label: m.designation,
        engin: enginLabel,
        amount: m.budget || 0,
        status: 'enregistré',
        entityType: 'maintenance',
        entityId: m.id,
      });
    }
  }

  if (includeAll || category === 'carburant') {
    const fuels = await prisma.fuelLog.findMany({
      where: {
        cost: { gt: 0 },
        ...(dateFilter || {}),
      },
      include: {
        engin: { select: { id: true, brand: true, matricule: true, genre: true } },
      },
      orderBy: { date: 'desc' },
      take: 500,
    });
    for (const f of fuels) {
      const enginLabel = f.engin
        ? `${f.engin.brand || f.engin.genre || 'Engin'} ${f.engin.matricule || ''}`.trim()
        : 'Engin';
      items.push({
        id: `fuel-${f.id}`,
        date: f.date,
        category: 'carburant',
        reference: f.id.slice(0, 8).toUpperCase(),
        label: `${f.liters} L — ${enginLabel}`,
        engin: enginLabel,
        amount: f.cost || 0,
        status: 'enregistré',
        entityType: 'fuel_log',
        entityId: f.enginId,
      });
    }
  }

  let filtered = items.sort((a, b) => b.date.getTime() - a.date.getTime());
  if (q) {
    filtered = filtered.filter(
      (i) =>
        i.label.toLowerCase().includes(q) ||
        i.reference.toLowerCase().includes(q) ||
        i.category.includes(q),
    );
  }

  const total = filtered.length;
  const skip = (page - 1) * limit;
  const pageItems = filtered.slice(skip, skip + limit);
  const totalAmount = filtered.reduce((s, i) => s + i.amount, 0);
  const totalRemaining = filtered.reduce((s, i) => s + (i.remaining || 0), 0);

  res.json({
    items: pageItems,
    total,
    page,
    limit,
    pages: Math.ceil(total / limit) || 1,
    totals: { amount: totalAmount, remaining: totalRemaining },
  });
});

function cnssFail(res: import('express').Response, err: unknown) {
  if (err instanceof CnssError) {
    res.status(err.status).json({ message: err.message });
    return true;
  }
  return false;
}

router.get('/cnss', async (req, res) => {
  try {
    res.json(await cnssBoard({
      year: req.query.year,
      month: req.query.month,
      scope: String(req.query.scope || 'all'),
    }));
  } catch (err) {
    if (cnssFail(res, err)) return;
    throw err;
  }
});

router.put('/cnss/monthly', async (req, res) => {
  try {
    const saved = await setCnssMonthly(req.body || {});
    await audit(req, 'UPDATE', 'CnssPersonSetting', `${saved.personKind}:${saved.personId}`, saved.monthly ? 'tous les mois' : saved.months.join(','));
    res.json(saved);
  } catch (err) {
    if (cnssFail(res, err)) return;
    throw err;
  }
});

router.post('/cnss/lines', async (req, res) => {
  try {
    const line = await saveCnssLine(req.body || {}, req);
    await audit(req, line?.validated ? 'VALIDATE' : 'UPDATE', 'CnssMonth', line?.id, req.body?.personId);
    res.json({ line });
  } catch (err) {
    if (cnssFail(res, err)) return;
    throw err;
  }
});

router.post('/cnss/lines/reopen', async (req, res) => {
  try {
    const result = await reopenCnssLine(req.body || {});
    await audit(req, 'REOPEN', 'CnssMonth', String(req.body?.personId || ''));
    res.json(result);
  } catch (err) {
    if (cnssFail(res, err)) return;
    throw err;
  }
});

router.delete('/cnss/lines', async (req, res) => {
  try {
    const result = await deleteCnssLine(req.body || {});
    await audit(req, 'DELETE', 'CnssMonth', String(req.body?.personId || ''));
    res.json(result);
  } catch (err) {
    if (cnssFail(res, err)) return;
    throw err;
  }
});

export default router;
