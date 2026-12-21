import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma.js';
import { nextReference } from '../lib/references.js';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { audit } from '../lib/audit.js';
import { sendExcel } from '../lib/exportExcel.js';
import { assertUniqueCin, replyIfCinDuplicate } from '../lib/uniqueness.js';
import { requiredCinPhoneError } from '../lib/requiredContact.js';
import { parseRib } from '../lib/rib.js';
import { parseIce, parseIf } from '../lib/supplierIds.js';
import { supplierDocHtml } from '../lib/supplierPrint.js';
import { getOrCreateCompanySettings } from '../lib/companySettings.js';
import purchasesRoutes from './purchases.js';
import { entityTypeVariants } from '../lib/documentEntity.js';

const router = Router();
router.use(requireAuth);
router.use(requirePermission);

function buildSupplierWhere(q: string, source: string, active: string, withPortal: string) {
  return {
    AND: [
      q
        ? {
            OR: [
              { companyName: { contains: q } },
              { reference: { contains: q } },
              { cin: { contains: q } },
              { ice: { contains: q } },
              { contactName: { contains: q } },
              { email: { contains: q } },
              { phone1: { contains: q } },
              { phone2: { contains: q } },
              { address: { contains: q } },
              { bankName: { contains: q } },
              { rib: { contains: q } },
              { remark: { contains: q } },
              { source: { contains: q } },
            ],
          }
        : {},
      source ? { source } : {},
      active === 'true' ? { isActive: true } : active === 'false' ? { isActive: false } : {},
      withPortal === 'true' ? { passwordHash: { not: null } } : withPortal === 'false' ? { passwordHash: null } : {},
    ],
  };
}

function roundMoney(n: number) {
  return Math.round(Number(n || 0) * 100) / 100;
}

const supplierAccountInclude = {
  id: true,
  reference: true,
  designation: true,
  date: true,
  status: true,
  totalPrice: true,
  paidAmount: true,
  quantity: true,
  unitPrice: true,
  unit: true,
  lines: { select: { id: true, quantity: true, unitPrice: true, unit: true, amountTTC: true, product: true }, orderBy: { sortOrder: 'asc' as const } },
  deliveries: {
    orderBy: { date: 'desc' as const },
    select: {
      id: true,
      date: true,
      number: true,
      remark: true,
      items: { select: { lineId: true, quantity: true, rejectedQuantity: true } },
    },
  },
  payments: {
    orderBy: { date: 'desc' as const },
    select: { id: true, date: true, amount: true, mode: true, kind: true, reference: true, remark: true },
  },
};

function receivedOfPurchase(purchase: {
  lines: { id: string; quantity: number; amountTTC: number; product: string }[];
  deliveries: { items: { lineId: string; quantity: number; rejectedQuantity: number }[] }[];
}) {
  const byLine = new Map(purchase.lines.map((line) => [line.id, line]));
  let received = 0;
  for (const delivery of purchase.deliveries) {
    for (const item of delivery.items) {
      const line = byLine.get(item.lineId);
      if (!line || line.quantity <= 0) continue;
      const accepted = Math.max(0, Number(item.quantity || 0) - Number(item.rejectedQuantity || 0));
      received += (accepted / line.quantity) * Number(line.amountTTC || 0);
    }
  }
  return roundMoney(received);
}

function deliveryRows(purchase: {
  reference: string;
  id: string;
  designation: string;
  lines: { id: string; quantity: number; amountTTC: number; product: string }[];
  deliveries: { id: string; date: Date; number: string | null; remark: string | null; items: { lineId: string; quantity: number; rejectedQuantity: number }[] }[];
}) {
  const byLine = new Map(purchase.lines.map((line) => [line.id, line]));
  return purchase.deliveries.map((delivery) => {
    let amount = 0;
    const products: string[] = [];
    for (const item of delivery.items) {
      const line = byLine.get(item.lineId);
      if (!line) continue;
      const accepted = Math.max(0, Number(item.quantity || 0) - Number(item.rejectedQuantity || 0));
      if (line.quantity > 0) amount += (accepted / line.quantity) * Number(line.amountTTC || 0);
      if (accepted > 0) products.push(line.product);
    }
    return {
      id: delivery.id,
      date: delivery.date,
      number: delivery.number,
      remark: delivery.remark,
      amount: roundMoney(amount),
      products: [...new Set(products)].join(', '),
      purchaseId: purchase.id,
      purchaseReference: purchase.reference,
      designation: purchase.designation,
    };
  }).filter((row) => row.amount > 0);
}

router.get('/suppliers/accounts', async (_req, res) => {
  const suppliers = await prisma.supplier.findMany({
    orderBy: { companyName: 'asc' },
    select: {
      id: true,
      reference: true,
      companyName: true,
      phone1: true,
      phone2: true,
      purchases: { select: supplierAccountInclude },
    },
  });
  const rows = suppliers.map((supplier) => {
    const ordered = roundMoney(supplier.purchases.reduce((sum, p) => sum + Number(p.totalPrice || 0), 0));
    const paid = roundMoney(supplier.purchases.reduce((sum, p) => sum + Number(p.paidAmount || 0), 0));
    const received = roundMoney(supplier.purchases.reduce((sum, p) => sum + receivedOfPurchase(p), 0));
    return {
      id: supplier.id,
      reference: supplier.reference,
      companyName: supplier.companyName,
      phone1: supplier.phone1,
      phone2: supplier.phone2,
      purchases: supplier.purchases.length,
      ordered,
      paid,
      received,
      remaining: roundMoney(Math.max(0, ordered - paid)),
    };
  });
  const totals = rows.reduce((acc, row) => ({
    ordered: roundMoney(acc.ordered + row.ordered),
    paid: roundMoney(acc.paid + row.paid),
    received: roundMoney(acc.received + row.received),
    remaining: roundMoney(acc.remaining + row.remaining),
  }), { ordered: 0, paid: 0, received: 0, remaining: 0 });
  res.json({ totals, suppliers: rows.sort((a, b) => b.remaining - a.remaining || a.companyName.localeCompare(b.companyName)) });
});

router.get('/suppliers/stats', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const source = String(req.query.source || '');
  const active = String(req.query.active || '');
  const withPortal = String(req.query.withPortal || '');
  const where = buildSupplierWhere(q, source, active, withPortal);

  const [total, activeCount, withEmail, withPortalCount, linked, purchaseAgg] = await Promise.all([
    prisma.supplier.count({ where }),
    prisma.supplier.count({ where: { AND: [where, { isActive: true }] } }),
    prisma.supplier.count({ where: { AND: [where, { email: { not: null }, NOT: { email: '' } }] } }),
    prisma.supplier.count({ where: { AND: [where, { passwordHash: { not: null } }] } }),
    prisma.supplier.count({ where: { AND: [where, { purchases: { some: {} } }] } }),
    prisma.purchase.aggregate({
      _sum: { totalPrice: true },
      where: q || source || active || withPortal
        ? { supplier: where }
        : undefined,
    }),
  ]);
  res.json({
    total,
    active: activeCount,
    withEmail,
    withPortal: withPortalCount,
    linked,
    purchaseTotal: purchaseAgg._sum.totalPrice || 0,
  });
});

router.get('/suppliers/export/csv', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const source = String(req.query.source || '');
  const active = String(req.query.active || '');
  const withPortal = String(req.query.withPortal || '');
  const where = buildSupplierWhere(q, source, active, withPortal);

  const suppliers = await prisma.supplier.findMany({
    where,
    orderBy: { companyName: 'asc' },
    include: { _count: { select: { purchases: true } } },
  });
  const header = 'Référence;Raison sociale;Contact;Tél.1;Tél.2;Email;IF;ICE;Source;Banque;RIB;Actif;Achats;Portail';
  const rows = suppliers.map(
    (s) =>
      `${s.reference};${s.companyName};${s.contactName || ''};${s.phone1 || ''};${s.phone2 || ''};${s.email || ''};${s.cin || ''};${s.ice || ''};${s.source || ''};${s.bankName || ''};${s.rib || ''};${s.isActive ? 'Oui' : 'Non'};${s._count.purchases};${s.passwordHash ? 'Oui' : 'Non'}`
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=fournisseurs-gic.csv');
  res.send('\uFEFF' + [header, ...rows].join('\n'));
});

router.get('/suppliers', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const source = String(req.query.source || '');
  const active = String(req.query.active || '');
  const withPortal = String(req.query.withPortal || '');
  const sort = String(req.query.sort || 'companyName');
  const order = req.query.order === 'desc' ? 'desc' : 'asc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const where = buildSupplierWhere(q, source, active, withPortal);
  const orderBy =
    sort === 'reference'
      ? { reference: order as 'asc' | 'desc' }
      : sort === 'createdAt'
        ? { createdAt: order as 'asc' | 'desc' }
        : sort === 'source'
          ? { source: order as 'asc' | 'desc' }
          : { companyName: order as 'asc' | 'desc' };

  const [items, total] = await Promise.all([
    prisma.supplier.findMany({
      where,
      include: {
        _count: { select: { purchases: true } },
      },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.supplier.count({ where }),
  ]);
  res.json({ items, total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

router.post('/suppliers', async (req, res) => {
  const contactError = requiredCinPhoneError({
    phone1: { value: req.body.phone1, required: true },
  });
  if (contactError) return res.status(400).json({ message: contactError });
  const ice = parseIce(req.body.ice, true);
  if (ice.error) return res.status(400).json({ message: ice.error });
  const rib = parseRib(req.body.rib);
  if (rib.error) return res.status(400).json({ message: rib.error });
  const fiscalId = parseIf(req.body.cin);
  try {
    if (fiscalId) await assertUniqueCin('supplier', fiscalId);
  } catch (err) {
    if (replyIfCinDuplicate(res, err)) return;
    throw err;
  }
  const reference = await nextReference('FRN');
  const supplier = await prisma.supplier.create({
    data: {
      reference,
      companyName: req.body.companyName,
      contactName: req.body.contactName,
      phone1: req.body.phone1,
      phone2: req.body.phone2,
      email: req.body.email,
      address: req.body.address,
      cin: fiscalId,
      ice: ice.ice,
      source: req.body.source || null,
      bankName: req.body.bankName,
      rib: rib.rib,
      remark: req.body.remark,
      portalRole: req.body.portalRole || 'ACHATS',
      isActive: req.body.isActive ?? true,
    },
  });
  await audit(req, 'création', 'Supplier', supplier.id, reference);
  res.status(201).json(supplier);
});

router.get('/suppliers/:id/documents', async (req, res) => {
  const supplierId = String(req.params.id);
  const supplier = await prisma.supplier.findUnique({ where: { id: supplierId }, select: { id: true } });
  if (!supplier) return res.status(404).json({ message: 'Fournisseur introuvable' });

  const purchaseIds = await prisma.purchase.findMany({
    where: { supplierId },
    select: { id: true },
  });
  const ids = purchaseIds.map((p) => p.id);

  const [uploaded, generated, purchaseFiles] = await Promise.all([
    prisma.document.findMany({
      where: {
        OR: [
          { supplierId },
          { entityType: { in: entityTypeVariants('Supplier') }, entityId: supplierId },
        ],
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.supplierDocument.findMany({
      where: { supplierId },
      orderBy: { createdAt: 'desc' },
    }),
    ids.length
      ? prisma.document.findMany({
          where: { entityType: 'purchase', entityId: { in: ids } },
          orderBy: { createdAt: 'desc' },
        })
      : [],
  ]);

  res.json({ uploaded, generated, purchaseFiles });
});

router.get('/suppliers/:id/account', async (req, res) => {
  const supplier = await prisma.supplier.findUnique({
    where: { id: String(req.params.id) },
    select: {
      id: true,
      reference: true,
      companyName: true,
      phone1: true,
      phone2: true,
      purchases: { orderBy: { date: 'desc' }, select: supplierAccountInclude },
    },
  });
  if (!supplier) return res.status(404).json({ message: 'Fournisseur introuvable' });
  const ordered = roundMoney(supplier.purchases.reduce((sum, p) => sum + Number(p.totalPrice || 0), 0));
  const paid = roundMoney(supplier.purchases.reduce((sum, p) => sum + Number(p.paidAmount || 0), 0));
  const received = roundMoney(supplier.purchases.reduce((sum, p) => sum + receivedOfPurchase(p), 0));
  const payments = supplier.purchases.flatMap((purchase) => purchase.payments.map((payment) => ({
    ...payment,
    purchaseId: purchase.id,
    purchaseReference: purchase.reference,
    designation: purchase.designation,
  }))).sort((a, b) => +new Date(b.date) - +new Date(a.date));
  const deliveries = supplier.purchases.flatMap((purchase) => deliveryRows(purchase))
    .sort((a, b) => +new Date(b.date) - +new Date(a.date));
  const balance = supplier.purchases.flatMap((purchase) => {
    const rows: Array<{
      id: string;
      date: Date;
      kind: 'achat' | 'paiement';
      purchaseId: string;
      purchaseReference: string;
      designation: string;
      operationNo: string | null;
      mode: string | null;
      debit: number;
      credit: number;
      remaining: number;
      status: string;
      lines: { quantity: number; unitPrice: number; unit: string | null }[];
    }> = [];
    const total = roundMoney(Number(purchase.totalPrice || 0));
    const paidOnPurchase = roundMoney(purchase.payments.reduce((sum, payment) => sum + Number(payment.amount || 0), 0));
    const remaining = roundMoney(Math.max(0, total - paidOnPurchase));
    const productLines = purchase.lines.length
      ? purchase.lines
      : [{ id: purchase.id, product: purchase.designation, quantity: purchase.quantity, unitPrice: purchase.unitPrice, unit: purchase.unit, amountTTC: total }];
    if (total > 0) {
      productLines.forEach((line, index) => {
        const credit = purchase.lines.length ? roundMoney(Number(line.amountTTC || 0)) : total;
        rows.push({
          id: `achat-${purchase.id}-${line.id || index}`,
          date: purchase.date,
          kind: 'achat',
          purchaseId: purchase.id,
          purchaseReference: purchase.reference,
          designation: line.product || purchase.designation,
          operationNo: null,
          mode: null,
          debit: 0,
          credit,
          remaining: index === 0 ? remaining : 0,
          status: purchase.status,
          lines: [{
            quantity: Number(line.quantity || 0),
            unitPrice: Number(line.unitPrice || 0),
            unit: line.unit || null,
          }],
        });
      });
    }
    for (const payment of purchase.payments) {
      rows.push({
        id: payment.id,
        date: payment.date,
        kind: 'paiement',
        purchaseId: purchase.id,
        purchaseReference: purchase.reference,
        designation: purchase.designation,
        operationNo: String(payment.reference || '').trim() || null,
        mode: payment.mode,
        debit: roundMoney(Number(payment.amount || 0)),
        credit: 0,
        remaining: 0,
        status: purchase.status,
        lines: [],
      });
    }
    return rows;
  });
  const grouped = new Map<string, (typeof balance)[number]>();
  const balanceRows = [];
  for (const row of balance) {
    const operationNo = String(row.operationNo || '').trim();
    if (row.kind !== 'paiement' || !operationNo) {
      balanceRows.push(row);
      continue;
    }
    const day = new Date(row.date).toISOString().slice(0, 10);
    const key = `${operationNo.toLowerCase()}|${day}`;
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, { ...row, operationNo });
      continue;
    }
    existing.debit = roundMoney(existing.debit + row.debit);
    if (!existing.purchaseReference.split(', ').includes(row.purchaseReference)) {
      existing.purchaseReference = `${existing.purchaseReference}, ${row.purchaseReference}`;
    }
    if (!existing.designation.split(' · ').includes(row.designation)) {
      existing.designation = `${existing.designation} · ${row.designation}`;
    }
    existing.id = `batch-${key}`;
    existing.purchaseId = '';
  }
  for (const row of grouped.values()) balanceRows.push(row);
  balanceRows.sort((a, b) => +new Date(a.date) - +new Date(b.date) || (a.kind === 'achat' ? -1 : 1));
  const debit = roundMoney(balance.reduce((sum, row) => sum + row.debit, 0));
  const credit = roundMoney(balance.reduce((sum, row) => sum + row.credit, 0));
  res.json({
    ordered,
    paid,
    received,
    remaining: roundMoney(Math.max(0, ordered - paid)),
    toReceive: roundMoney(Math.max(0, ordered - received)),
    payments,
    deliveries,
    balance: balanceRows,
    debit,
    credit,
    solde: roundMoney(credit - debit),
  });
});

router.get('/suppliers/:id/history', async (req, res) => {
  const supplierId = String(req.params.id);
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: 'Supplier', entityId: supplierId },
        { details: { contains: supplierId } },
      ],
    },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(logs);
});

router.get('/suppliers/:id', async (req, res) => {
  const supplier = await prisma.supplier.findUnique({
    where: { id: String(req.params.id) },
    include: {
      _count: { select: { purchases: true, documents: true } },
      purchases: {
        orderBy: { date: 'desc' },
        take: 50,
        include: { chantier: { select: { id: true, name: true } } },
      },
    },
  });
  if (!supplier) return res.status(404).json({ message: 'Fournisseur introuvable' });
  const { passwordHash, ...safe } = supplier;
  res.json({ ...safe, hasPortal: !!passwordHash });
});

router.put('/suppliers/:id', async (req, res) => {
  const id = String(req.params.id);
  const data = { ...req.body };
  delete data.reference;
  delete data.passwordHash;
  delete data.id;
  delete data.hasPortal;
  const contactError = requiredCinPhoneError({
    phone1: { value: data.phone1, required: 'phone1' in data },
  });
  if (contactError) return res.status(400).json({ message: contactError });
  if ('cin' in data) data.cin = parseIf(data.cin);
  try {
    if (data.cin) await assertUniqueCin('supplier', data.cin, id);
  } catch (err) {
    if (replyIfCinDuplicate(res, err)) return;
    throw err;
  }
  delete data._count;
  delete data.purchases;
  if ('ice' in data) {
    const ice = parseIce(data.ice, true);
    if (ice.error) return res.status(400).json({ message: ice.error });
    data.ice = ice.ice;
  }
  if ('rib' in data) {
    const rib = parseRib(data.rib);
    if (rib.error) return res.status(400).json({ message: rib.error });
    data.rib = rib.rib;
  }
  const supplier = await prisma.supplier.update({ where: { id }, data });
  await audit(req, 'modification', 'Supplier', id, supplier.companyName);
  res.json(supplier);
});

router.delete('/suppliers/:id', async (req, res) => {
  const id = String(req.params.id);
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de suppression obligatoire' });

  const linked = await prisma.purchase.count({ where: { supplierId: id } });
  if (linked > 0) {
    return res.status(400).json({
      message: `Fournisseur lié à ${linked} achat(s) — suppression impossible`,
    });
  }

  await prisma.supplier.delete({ where: { id } });
  await audit(req, 'suppression', 'Supplier', id, motif);
  res.json({ ok: true });
});

router.post('/suppliers/:id/portal-password', async (req, res) => {
  const { password } = req.body;
  if (!password || password.length < 6) {
    return res.status(400).json({ message: 'Mot de passe min. 6 caractères' });
  }
  const passwordHash = await bcrypt.hash(password, 10);
  await prisma.supplier.update({
    where: { id: String(req.params.id) },
    data: { passwordHash },
  });
  await audit(req, 'portail_fournisseur', 'Supplier', String(req.params.id));
  res.json({ ok: true });
});

router.use('/purchases', purchasesRoutes);

function catalogKey(value: unknown) {
  return String(value || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr');
}

router.get('/families', async (_req, res) => {
  res.json(await prisma.purchaseFamily.findMany({
    include: { designations: { orderBy: { label: 'asc' } } },
    orderBy: { name: 'asc' },
  }));
});

router.post('/families', async (req, res) => {
  const name = String(req.body.name || '').trim().replace(/\s+/g, ' ');
  if (!name) return res.status(400).json({ message: 'Le nom de la famille est obligatoire' });
  const families = await prisma.purchaseFamily.findMany({ select: { name: true } });
  if (families.some((family) => catalogKey(family.name) === catalogKey(name))) {
    return res.status(400).json({ message: 'Cette famille existe déjà' });
  }
  const family = await prisma.purchaseFamily.create({ data: { name } });
  res.status(201).json(family);
});

router.put('/families/:id', async (req, res) => {
  const id = String(req.params.id);
  const name = String(req.body.name || '').trim().replace(/\s+/g, ' ');
  if (!name) return res.status(400).json({ message: 'Le nom de la famille est obligatoire' });
  const current = await prisma.purchaseFamily.findUnique({ where: { id } });
  if (!current) return res.status(404).json({ message: 'Famille introuvable' });
  const families = await prisma.purchaseFamily.findMany({ select: { id: true, name: true } });
  if (families.some((family) => family.id !== id && catalogKey(family.name) === catalogKey(name))) {
    return res.status(400).json({ message: 'Cette famille existe déjà' });
  }
  res.json(await prisma.purchaseFamily.update({ where: { id }, data: { name } }));
});

router.post('/families/:id/designations', async (req, res) => {
  const familyId = String(req.params.id);
  const label = String(req.body.label || '').trim().replace(/\s+/g, ' ');
  if (!label) return res.status(400).json({ message: 'Le nom du produit est obligatoire' });
  const family = await prisma.purchaseFamily.findUnique({ where: { id: familyId }, include: { designations: true } });
  if (!family) return res.status(404).json({ message: 'Famille introuvable' });
  if (family.designations.some((item) => catalogKey(item.label) === catalogKey(label))) {
    return res.status(400).json({ message: 'Ce produit existe déjà dans cette famille' });
  }
  const designation = await prisma.purchaseDesignation.create({
    data: { familyId, label },
  });
  res.status(201).json(designation);
});

router.put('/designations/:id', async (req, res) => {
  const id = String(req.params.id);
  const current = await prisma.purchaseDesignation.findUnique({ where: { id } });
  if (!current) return res.status(404).json({ message: 'Produit introuvable' });
  const label = String(req.body.label ?? current.label).trim().replace(/\s+/g, ' ');
  if (!label) return res.status(400).json({ message: 'Le nom du produit est obligatoire' });
  const familyId = req.body.familyId ? String(req.body.familyId) : current.familyId;
  const family = await prisma.purchaseFamily.findUnique({ where: { id: familyId }, include: { designations: true } });
  if (!family) return res.status(404).json({ message: 'Famille introuvable' });
  if (family.designations.some((item) => item.id !== id && catalogKey(item.label) === catalogKey(label))) {
    return res.status(400).json({ message: 'Ce produit existe déjà dans cette famille' });
  }
  const designation = await prisma.purchaseDesignation.update({
    where: { id },
    data: { label, familyId },
  });
  res.json(designation);
});

router.delete('/designations/:id', async (req, res) => {
  const id = String(req.params.id);
  const linked = await prisma.purchase.count({ where: { designationId: id } });
  if (linked > 0) {
    return res.status(400).json({ message: `Désignation liée à ${linked} achat(s) — suppression impossible` });
  }
  await prisma.purchaseDesignation.delete({ where: { id } });
  res.json({ ok: true });
});

router.delete('/families/:id', async (req, res) => {
  const familyId = String(req.params.id);
  const family = await prisma.purchaseFamily.findUnique({
    where: { id: familyId },
    include: { designations: true },
  });
  if (!family) return res.status(404).json({ message: 'Famille introuvable' });

  for (const d of family.designations) {
    const linked = await prisma.purchase.count({ where: { designationId: d.id } });
    if (linked > 0) {
      return res.status(400).json({
        message: `Désignation « ${d.label} » liée à ${linked} achat(s) — suppression impossible`,
      });
    }
  }

  await prisma.purchaseDesignation.deleteMany({ where: { familyId } });
  await prisma.purchaseFamily.delete({ where: { id: familyId } });
  res.json({ ok: true });
});

router.get('/suppliers/export/xlsx', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const source = String(req.query.source || '');
  const active = String(req.query.active || '');
  const withPortal = String(req.query.withPortal || '');
  const where = buildSupplierWhere(q, source, active, withPortal);
  const items = await prisma.supplier.findMany({ where, orderBy: { companyName: 'asc' } });
  sendExcel(
    res,
    'fournisseurs-gic.xlsx',
    'Fournisseurs',
    items.map((s) => ({
      Référence: s.reference,
      Raison_sociale: s.companyName,
      Contact: s.contactName || '',
      IF: s.cin || '',
      ICE: s.ice || '',
      Source: s.source || '',
      Tél1: s.phone1 || '',
      Tél2: s.phone2 || '',
      Email: s.email || '',
      Actif: s.isActive ? 'Oui' : 'Non',
    }))
  );
});

router.get('/suppliers/:id/print/:docType', async (req, res) => {
  const supplier = await prisma.supplier.findUnique({ where: { id: String(req.params.id) } });
  if (!supplier) return res.status(404).json({ message: 'Fournisseur introuvable' });
  const docType = String(req.params.docType);
  const purchaseId = String(req.query.purchaseId || '');
  let purchase = null;
  if (purchaseId) {
    purchase = await prisma.purchase.findUnique({
      where: { id: purchaseId },
      include: { chantier: true },
    });
  }
  const company = await getOrCreateCompanySettings();
  const html = supplierDocHtml(docType, {
    supplierName: supplier.companyName,
    supplierRef: supplier.reference,
    purchaseRef: purchase?.reference,
    date: new Date().toLocaleDateString('fr-MA'),
    designation: purchase?.designation,
    quantity: purchase?.quantity,
    unitPrice: purchase?.unitPrice,
    totalPrice: purchase?.totalPrice,
    chantier: purchase?.chantier?.name,
    remark: purchase?.remark || undefined,
  }, company);
  await prisma.supplierDocument.create({
    data: {
      supplierId: supplier.id,
      purchaseId: purchase?.id || null,
      docType,
      reference: purchase?.reference || supplier.reference,
      data: JSON.stringify({ generatedAt: new Date().toISOString() }),
    },
  });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

export default router;
