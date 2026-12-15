import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { audit } from '../lib/audit.js';
import { upload } from '../lib/upload.js';
import { uploadDir } from '../lib/uploadPaths.js';
import { sendEmail } from '../lib/email.js';
import { logConversation } from '../lib/conversations.js';
import { sendExcel } from '../lib/exportExcel.js';
import { printStampText } from '../lib/companyPrintShell.js';
import {
  parseOptionalDate,
  parseOptionalFee,
} from '../lib/documentFees.js';
import { entityForeignKey, entityTypeVariants } from '../lib/documentEntity.js';
import { nextReference } from '../lib/references.js';
import { getWorkspaceId } from '../lib/workspace.js';

const router = Router();
router.use(requireAuth);
router.use(requirePermission);

function withDownloadStamp(rows: Record<string, unknown>[]) {
  const stamp = printStampText();
  if (!rows.length) return [{ Mention: stamp }];
  const keys = Object.keys(rows[0]);
  const blank = Object.fromEntries(keys.map((key) => [key, '']));
  return [...rows, { ...blank, [keys[0]]: stamp }];
}

router.get('/checklist', async (req, res) => {
  const entityType = String(req.query.entityType || '').trim();
  const entityId = String(req.query.entityId || '').trim();
  if (!entityType || !entityId) return res.status(400).json({ message: 'Fiche requise' });
  try {
    const row = await prisma.documentChecklist.findFirst({
      where: { entityType, entityId },
    });
    res.json({ config: row?.config || null });
  } catch (err) {
    console.error(err);
    res.json({ config: null });
  }
});

router.put('/checklist', async (req, res) => {
  const entityType = String(req.body.entityType || '').trim();
  const entityId = String(req.body.entityId || '').trim();
  if (!entityType || !entityId) return res.status(400).json({ message: 'Fiche requise' });
  const config = JSON.stringify({
    custom: Array.isArray(req.body.custom) ? req.body.custom : [],
    labels: req.body.labels && typeof req.body.labels === 'object' ? req.body.labels : {},
    hidden: Array.isArray(req.body.hidden) ? req.body.hidden : [],
    required: req.body.required && typeof req.body.required === 'object' ? req.body.required : {},
  });
  const row = await prisma.documentChecklist.upsert({
    where: { entityType_entityId: { entityType, entityId } },
    update: { config },
    create: { entityType, entityId, config },
  });
  await audit(req, 'modification', 'DocumentChecklist', row.id, `${entityType} ${entityId}`);
  res.json({ config: row.config });
});

const docInclude = {
  client: { select: { id: true, firstName: true, lastName: true, reference: true } },
  property: { select: { id: true, name: true, reference: true } },
  chantier: { select: { id: true, name: true } },
  supplier: { select: { id: true, companyName: true, reference: true } },
  sale: { select: { id: true, reference: true } },
  rental: { select: { id: true, reference: true } },
  engin: { select: { id: true, matricule: true, brand: true } },
};

function buildDocumentWhere(
  q: string,
  category: string,
  entityType: string,
  entityId: string,
  alert: string
) {
  const now = new Date();
  const in30 = new Date(now);
  in30.setDate(in30.getDate() + 30);

  const alertFilter =
    alert === 'expiring'
      ? { expiresAt: { gte: now, lte: in30 } }
      : alert === 'expired'
        ? { expiresAt: { lt: now } }
        : alert === 'late'
          ? (() => {
              const startOfToday = new Date();
              startOfToday.setHours(0, 0, 0, 0);
              return {
                estimatedEndDate: { lt: startOfToday },
                NOT: { status: 'valid' },
              };
            })()
          : {};

  return {
    AND: [
      q
        ? {
            OR: [
              { name: { contains: q } },
              { category: { contains: q } },
              { entityType: { contains: q } },
              { mimeType: { contains: q } },
              { status: { contains: q } },
              { docNumber: { contains: q } },
              { uploadedByName: { contains: q } },
              { client: { firstName: { contains: q } } },
              { client: { lastName: { contains: q } } },
              { client: { reference: { contains: q } } },
              { property: { name: { contains: q } } },
              { property: { reference: { contains: q } } },
              { supplier: { companyName: { contains: q } } },
              { chantier: { name: { contains: q } } },
              { engin: { matricule: { contains: q } } },
              { engin: { designation: { contains: q } } },
              { sale: { reference: { contains: q } } },
              { rental: { reference: { contains: q } } },
            ],
          }
        : {},
      category ? { category } : {},
      entityType && entityId
        ? {
            OR: [
              { entityType: { in: entityTypeVariants(entityType) }, entityId },
              ...(entityForeignKey(entityType, entityId) ? [entityForeignKey(entityType, entityId)!] : []),
            ],
          }
        : entityType
          ? { entityType: { in: entityTypeVariants(entityType) } }
          : entityId
            ? { entityId }
            : {},
      alertFilter,
    ],
  };
}

const ARCHIVE_KINDS = new Set(['papier', 'bureau', 'reponse']);

function parseAccessCode(raw: unknown): { ok: true; value: string | null } | { ok: false } {
  const value = String(raw ?? '').trim();
  if (!value) return { ok: true, value: null };
  if (!/^\d{6}$/.test(value)) return { ok: false };
  return { ok: true, value };
}

function hashArchiveCode(code: string) {
  return crypto.createHash('sha256').update(`gic-archive-v1:${code}`).digest('hex');
}

function archiveCodeMatches(stored: string, given: string) {
  if (!/^\d{6}$/.test(given)) return false;
  if (stored === given) return true;
  return stored === hashArchiveCode(given);
}

type ArchiveExtra = { kind: string; accessCode: string | null; mailRef: string | null };

function presentArchive<T extends { filePath?: string | null; remark?: string | null }>(
  item: T,
  extra?: ArchiveExtra,
  unlocked = false,
) {
  const locked = Boolean(extra?.accessCode);
  const hidden = locked && !unlocked;
  return {
    ...item,
    kind: extra?.kind || 'bureau',
    mailRef: extra?.mailRef || null,
    locked,
    filePath: hidden ? null : item.filePath ?? null,
    remark: hidden ? null : item.remark ?? null,
  };
}

async function archiveExtraByIds(ids: string[]) {
  const map = new Map<string, ArchiveExtra>();
  if (!ids.length) return map;
  const marks = ids.map(() => '?').join(',');
  let rows: { id: string; kind: string | null; accessCode: string | null; mailRef?: string | null }[];
  try {
    rows = await prisma.$queryRawUnsafe(
      `SELECT id, kind, accessCode, mailRef FROM ArchiveEntry WHERE id IN (${marks})`,
      ...ids,
    );
  } catch {
    rows = await prisma.$queryRawUnsafe(
      `SELECT id, kind, accessCode FROM ArchiveEntry WHERE id IN (${marks})`,
      ...ids,
    );
  }
  for (const row of rows) {
    map.set(row.id, { kind: row.kind || 'bureau', accessCode: row.accessCode || null, mailRef: row.mailRef || null });
  }
  return map;
}

async function writeMailRef(id: string, mailRef: string | null) {
  await prisma.$executeRawUnsafe('UPDATE ArchiveEntry SET mailRef = ? WHERE id = ?', mailRef, id);
}

async function idsMatchingMailRef(q: string) {
  if (!q) return [];
  try {
    const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(
      'SELECT id FROM ArchiveEntry WHERE mailRef LIKE ?',
      `%${q}%`,
    );
    return rows.map((row) => row.id);
  } catch {
    return [];
  }
}

function withArchiveExtra<T extends { id: string; filePath?: string | null; remark?: string | null }>(
  item: T,
  extra?: ArchiveExtra,
  unlocked = false,
) {
  return presentArchive(item, extra, unlocked);
}

async function saveArchiveExtra(id: string, kind: string, accessCode: string | null) {
  await prisma.$executeRawUnsafe(
    'UPDATE ArchiveEntry SET kind = ?, accessCode = ? WHERE id = ?',
    kind,
    accessCode,
    id,
  );
}

async function archiveIdsForKind(kind: string) {
  const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id FROM ArchiveEntry WHERE COALESCE(kind, 'bureau') = ?`,
    kind,
  );
  return rows.map((row) => row.id);
}

async function requireArchivePassword(id: string, given: unknown) {
  const extra = await archiveExtraByIds([id]);
  const row = extra.get(id) || { kind: 'bureau', accessCode: null as string | null, mailRef: null };
  if (!row.accessCode) return row;
  const code = String(given ?? '').trim();
  if (!archiveCodeMatches(row.accessCode, code)) {
    const error = new Error('Mot de passe incorrect') as Error & { status?: number };
    error.status = 403;
    throw error;
  }
  if (/^\d{6}$/.test(row.accessCode)) {
    const hashed = hashArchiveCode(code);
    await saveArchiveExtra(id, row.kind, hashed);
    row.accessCode = hashed;
  }
  return row;
}

function buildArchiveWhere(q: string, direction: string, category: string, dateFrom: string, dateTo: string, mailRefIds: string[] = []) {
  const from = dateFrom ? new Date(dateFrom) : null;
  const to = dateTo ? new Date(dateTo) : null;
  if (from) from.setHours(0, 0, 0, 0);
  if (to) to.setHours(23, 59, 59, 999);

  return {
    AND: [
      q
        ? {
            OR: [
              { subject: { contains: q } },
              { sender: { contains: q } },
              { recipient: { contains: q } },
              { registerNo: { contains: q } },
              { category: { contains: q } },
              ...(mailRefIds.length ? [{ id: { in: mailRefIds } }] : []),
            ],
          }
        : {},
      direction ? { direction } : {},
      category ? { category } : {},
      from || to
        ? {
            date: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lte: to } : {}),
            },
          }
        : {},
    ],
  };
}

router.get('/stats', async (req, res) => {
  const now = new Date();
  const in30 = new Date(now);
  in30.setDate(in30.getDate() + 30);

  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '');
  const alert = String(req.query.alert || '');
  const docWhere = buildDocumentWhere(q, category, '', '', alert);

  const direction = String(req.query.direction || '');
  const archiveCategory = String(req.query.archiveCategory || '');
  const mailRefIds = await idsMatchingMailRef(q);
  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');
  const archiveWhere = buildArchiveWhere(q, direction, archiveCategory, dateFrom, dateTo, mailRefIds);

  const [total, expiring, expired, late, sizeAgg, categories, archivesTotal, entrant, sortant] = await Promise.all([
    prisma.document.count({ where: docWhere }),
    prisma.document.count({ where: { AND: [docWhere, { expiresAt: { lte: in30, gte: now } }] } }),
    prisma.document.count({ where: { AND: [docWhere, { expiresAt: { lt: now } }] } }),
    prisma.document.count({
      where: {
        AND: [
          docWhere,
          {
            estimatedEndDate: { lt: (() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; })() },
            NOT: { status: 'valid' },
          },
        ],
      },
    }),
    prisma.document.aggregate({ where: docWhere, _sum: { size: true } }),
    prisma.document.findMany({
      where: { AND: [docWhere, { category: { not: null }, NOT: { category: '' } }] },
      select: { category: true },
      distinct: ['category'],
      take: 20,
    }),
    prisma.archiveEntry.count({ where: archiveWhere }),
    prisma.archiveEntry.count({ where: { AND: [archiveWhere, { direction: 'entrant' }] } }),
    prisma.archiveEntry.count({ where: { AND: [archiveWhere, { direction: 'sortant' }] } }),
  ]);

  res.json({
    total,
    expiring,
    expired,
    late,
    totalSize: sizeAgg._sum.size || 0,
    categories: categories.map((c) => c.category).filter(Boolean),
    archivesTotal,
    archivesEntrant: entrant,
    archivesSortant: sortant,
  });
});

router.get('/export/csv', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '');
  const entityType = String(req.query.entityType || '');
  const entityId = String(req.query.entityId || '');
  const alert = String(req.query.alert || '');
  const where = buildDocumentWhere(q, category, entityType, entityId, alert);

  const docs = await prisma.document.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 3000,
    include: docInclude,
  });

  const header = 'Nom;Catégorie;Type MIME;Taille octets;Entité;Échéance;Client;Bien;Chantier;Date';
  const fmt = (d?: Date | null) => (d ? d.toISOString().slice(0, 10) : '');
  const rows = docs.map((d) =>
    [
      d.name,
      d.category || '',
      d.mimeType || '',
      d.size ?? '',
      d.entityType || '',
      fmt(d.expiresAt),
      d.client ? `${d.client.reference} ${d.client.firstName} ${d.client.lastName}` : '',
      d.property?.reference || '',
      d.chantier?.name || '',
      fmt(d.createdAt),
    ].join(';')
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=documents-gic.csv');
  res.send('\uFEFF' + [header, ...rows, '', `"${printStampText().replace(/"/g, '""')}"`].join('\n'));
});

router.get('/export/xlsx', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '');
  const entityType = String(req.query.entityType || '');
  const entityId = String(req.query.entityId || '');
  const alert = String(req.query.alert || '');
  const where = buildDocumentWhere(q, category, entityType, entityId, alert);

  const docs = await prisma.document.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: 5000,
    include: docInclude,
  });

  sendExcel(
    res,
    'documents-gic.xlsx',
    'Documents',
    withDownloadStamp(docs.map((d) => ({
      Nom: d.name,
      Catégorie: d.category || '',
      Type: d.mimeType || '',
      Taille: d.size ?? '',
      Entité: d.entityType || '',
      Échéance: d.expiresAt ? d.expiresAt.toISOString().slice(0, 10) : '',
      Client: d.client ? `${d.client.reference} ${d.client.firstName} ${d.client.lastName}` : '',
      Bien: d.property?.reference || '',
      Chantier: d.chantier?.name || '',
      Date: d.createdAt.toISOString().slice(0, 10),
    }))),
  );
});

router.get('/archives/export/csv', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const direction = String(req.query.direction || '');
  const category = String(req.query.category || '');
  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');
  const where = buildArchiveWhere(q, direction, category, dateFrom, dateTo, await idsMatchingMailRef(q));

  const items = await prisma.archiveEntry.findMany({ where, orderBy: { date: 'desc' }, take: 3000 });
  const extra = await archiveExtraByIds(items.map((item) => item.id));
  const header = 'N° pièce;Date;Objet;Expéditeur;Destinataire;Direction;Référence;Catégorie';
  const rows = items.map((a) =>
    [a.registerNo || '', a.date.toISOString().slice(0, 10), a.subject, a.sender || '', a.recipient || '', a.direction || '', extra.get(a.id)?.mailRef || '', a.category || ''].join(';')
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=bureau-ordre-gic.csv');
  res.send('\uFEFF' + [header, ...rows, '', `"${printStampText().replace(/"/g, '""')}"`].join('\n'));
});

router.get('/archives/export/xlsx', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const direction = String(req.query.direction || '');
  const category = String(req.query.category || '');
  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');
  const where = buildArchiveWhere(q, direction, category, dateFrom, dateTo, await idsMatchingMailRef(q));

  const items = await prisma.archiveEntry.findMany({ where, orderBy: { date: 'desc' }, take: 5000 });
  const extra = await archiveExtraByIds(items.map((item) => item.id));
  sendExcel(
    res,
    'bureau-ordre-gic.xlsx',
    'Bureau d\'ordre',
    withDownloadStamp(items.map((a) => ({
      'N° pièce': a.registerNo || '',
      Date: a.date.toISOString().slice(0, 10),
      Objet: a.subject,
      Expéditeur: a.sender || '',
      Destinataire: a.recipient || '',
      Direction: a.direction || '',
      Référence: extra.get(a.id)?.mailRef || '',
      Catégorie: a.category || '',
    }))),
  );
});

router.get('/archives/stats', async (req, res) => {
  const ws = getWorkspaceId();
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const [groups, monthGroups, lockedRows, recent] = await Promise.all([
    prisma.$queryRawUnsafe<{ kind: string; direction: string | null; n: number }[]>(
      `SELECT COALESCE(kind, 'bureau') AS kind, COALESCE(direction, 'entrant') AS direction, COUNT(*) AS n
       FROM ArchiveEntry WHERE workspaceId = ? GROUP BY 1, 2`,
      ws,
    ),
    prisma.$queryRawUnsafe<{ kind: string; n: number }[]>(
      `SELECT COALESCE(kind, 'bureau') AS kind, COUNT(*) AS n
       FROM ArchiveEntry WHERE workspaceId = ? AND date >= ? GROUP BY 1`,
      ws,
      monthStart.toISOString(),
    ),
    prisma.$queryRawUnsafe<{ n: number }[]>(
      `SELECT COUNT(*) AS n FROM ArchiveEntry
       WHERE workspaceId = ? AND accessCode IS NOT NULL AND TRIM(accessCode) != ''`,
      ws,
    ),
    prisma.$queryRawUnsafe<{
      id: string;
      registerNo: string | null;
      date: string;
      subject: string;
      sender: string | null;
      recipient: string | null;
      direction: string | null;
      kind: string;
    }[]>(
      `SELECT id, registerNo, date, subject, sender, recipient,
              COALESCE(direction, 'entrant') AS direction,
              COALESCE(kind, 'bureau') AS kind
       FROM ArchiveEntry WHERE workspaceId = ?
       ORDER BY date DESC LIMIT 8`,
      ws,
    ),
  ]);

  function bucket() {
    return { total: 0, entrant: 0, sortant: 0, month: 0 };
  }
  const counts = { papier: bucket(), bureau: bucket(), reponse: bucket() };
  for (const row of groups) {
    const kind = row.kind === 'papier' || row.kind === 'reponse' ? row.kind : 'bureau';
    const n = Number(row.n) || 0;
    counts[kind].total += n;
    if (row.direction === 'sortant') counts[kind].sortant += n;
    else counts[kind].entrant += n;
  }
  for (const row of monthGroups) {
    const kind = row.kind === 'papier' || row.kind === 'reponse' ? row.kind : 'bureau';
    counts[kind].month += Number(row.n) || 0;
  }
  res.json({
    ...counts,
    locked: Number(lockedRows[0]?.n) || 0,
    recent,
  });
});

router.get('/archives', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const direction = String(req.query.direction || '');
  const category = String(req.query.category || '');
  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');
  const sort = String(req.query.sort || 'date');
  const order = req.query.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const where = buildArchiveWhere(q, direction, category, dateFrom, dateTo, await idsMatchingMailRef(q));
  const kind = String(req.query.kind || '').trim();
  if (ARCHIVE_KINDS.has(kind)) {
    const ids = await archiveIdsForKind(kind);
    (where.AND as Array<{ id?: { in: string[] } }>).push({ id: { in: ids.length ? ids : ['__none__'] } });
  }

  const orderBy =
    sort === 'subject'
      ? { subject: order as 'asc' | 'desc' }
      : sort === 'registerNo'
        ? { registerNo: order as 'asc' | 'desc' }
        : { date: order as 'asc' | 'desc' };

  const [found, total] = await Promise.all([
    prisma.archiveEntry.findMany({ where, orderBy, skip, take: limit }),
    prisma.archiveEntry.count({ where }),
  ]);
  const extra = await archiveExtraByIds(found.map((item) => item.id));
  const items = found.map((item) => withArchiveExtra(item, extra.get(item.id)));
  res.json({ items, total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

router.post('/archives', upload.single('file'), async (req, res) => {
  const code = parseAccessCode(req.body.accessCode);
  if (!code.ok) return res.status(400).json({ message: 'Le code doit contenir exactement 6 chiffres' });
  const kind = ARCHIVE_KINDS.has(String(req.body.kind || '')) ? String(req.body.kind) : 'bureau';
  const registerNo = kind === 'bureau' ? await nextReference('BO') : (req.body.registerNo || null);
  const entry = await prisma.archiveEntry.create({
    data: {
      registerNo,
      date: req.body.date ? new Date(req.body.date) : new Date(),
      subject: req.body.subject,
      sender: req.body.sender || null,
      recipient: req.body.recipient || null,
      category: req.body.category || null,
      direction: req.body.direction || 'entrant',
      remark: req.body.remark || null,
      filePath: req.file ? `/uploads/${req.file.filename}` : null,
    },
  });
  await saveArchiveExtra(entry.id, kind, code.value ? hashArchiveCode(code.value) : null);
  if (kind === 'bureau') await writeMailRef(entry.id, String(req.body.mailRef || '').trim() || null);
  await audit(req, 'création', 'ArchiveEntry', entry.id, entry.subject);
  const extra = await archiveExtraByIds([entry.id]);
  res.status(201).json(withArchiveExtra(entry, extra.get(entry.id), true));
});

router.get('/archives/:id/history', async (req, res) => {
  const entryId = String(req.params.id);
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: 'ArchiveEntry', entityId: entryId },
        { details: { contains: entryId } },
      ],
    },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(logs);
});

router.post('/archives/:id/unlock', async (req, res) => {
  const id = String(req.params.id);
  const entry = await prisma.archiveEntry.findUnique({ where: { id } });
  if (!entry) return res.status(404).json({ message: 'Entrée introuvable' });
  try {
    const row = await requireArchivePassword(id, req.body?.accessCode ?? req.body?.currentCode);
    res.json(withArchiveExtra(entry, row, true));
  } catch (err) {
    const status = err && typeof err === 'object' && 'status' in err ? Number((err as { status?: number }).status) : 500;
    if (status === 403) return res.status(403).json({ message: 'Mot de passe incorrect' });
    throw err;
  }
});

router.get('/archives/:id', async (req, res) => {
  const entry = await prisma.archiveEntry.findUnique({ where: { id: String(req.params.id) } });
  if (!entry) return res.status(404).json({ message: 'Entrée introuvable' });
  const extra = await archiveExtraByIds([entry.id]);
  res.json(withArchiveExtra(entry, extra.get(entry.id)));
});

router.put('/archives/:id', upload.single('file'), async (req, res) => {
  const id = String(req.params.id);
  const data: Record<string, unknown> = {};
  if (req.body.registerNo != null) data.registerNo = req.body.registerNo || null;
  if (req.body.subject != null) data.subject = req.body.subject;
  if (req.body.sender != null) data.sender = req.body.sender || null;
  if (req.body.recipient != null) data.recipient = req.body.recipient || null;
  if (req.body.category != null) data.category = req.body.category || null;
  if (req.body.direction != null) data.direction = req.body.direction;
  if (req.body.remark != null) data.remark = req.body.remark || null;
  if (req.body.date) data.date = new Date(req.body.date);
  if (req.file) data.filePath = `/uploads/${req.file.filename}`;
  const hasCode = Object.prototype.hasOwnProperty.call(req.body, 'accessCode');
  const code = hasCode ? parseAccessCode(req.body.accessCode) : null;
  if (code && !code.ok) return res.status(400).json({ message: 'Le code doit contenir exactement 6 chiffres' });
  const kind = ARCHIVE_KINDS.has(String(req.body.kind || '')) ? String(req.body.kind) : '';
  let row;
  try {
    row = await requireArchivePassword(id, req.body.currentCode);
  } catch (err) {
    const status = err && typeof err === 'object' && 'status' in err ? Number((err as { status?: number }).status) : 500;
    if (status === 403) return res.status(403).json({ message: 'Mot de passe incorrect' });
    throw err;
  }

  const effectiveKind = kind || row.kind;
  if (effectiveKind === 'bureau') {
    delete data.registerNo;
    const current = await prisma.archiveEntry.findUnique({ where: { id }, select: { registerNo: true } });
    if (current && !current.registerNo) data.registerNo = await nextReference('BO');
  }

  const entry = await prisma.archiveEntry.update({ where: { id }, data });
  const clear = req.body.clearPassword === '1' || req.body.clearPassword === true;
  const nextCode = clear ? null : (code?.ok && code.value ? hashArchiveCode(code.value) : row.accessCode);
  if (clear || (code?.ok && code.value) || kind) {
    await saveArchiveExtra(id, kind || row.kind, nextCode);
  }
  if (effectiveKind === 'bureau' && Object.prototype.hasOwnProperty.call(req.body, 'mailRef')) {
    await writeMailRef(id, String(req.body.mailRef || '').trim() || null);
  }
  const extra = await archiveExtraByIds([id]);
  await audit(req, 'modification', 'ArchiveEntry', id, entry.subject);
  res.json(withArchiveExtra(entry, extra.get(id), true));
});

router.delete('/archives/:id', async (req, res) => {
  const id = String(req.params.id);
  const entry = await prisma.archiveEntry.findUnique({ where: { id } });
  if (!entry) return res.status(404).json({ message: 'Entrée introuvable' });
  try {
    await requireArchivePassword(id, req.body?.currentCode ?? req.body?.accessCode);
  } catch (err) {
    const status = err && typeof err === 'object' && 'status' in err ? Number((err as { status?: number }).status) : 500;
    if (status === 403) return res.status(403).json({ message: 'Mot de passe incorrect' });
    throw err;
  }
  await prisma.archiveEntry.delete({ where: { id } });
  await audit(req, 'suppression', 'ArchiveEntry', id, entry.subject);
  res.json({ ok: true });
});

router.post('/archives/:id/send-email', async (req, res) => {
  const id = String(req.params.id);
  const to = String(req.body?.to || '').trim();
  const message = String(req.body?.message || '').trim();
  const entry = await prisma.archiveEntry.findUnique({ where: { id } });
  if (!entry) return res.status(404).json({ message: 'Entrée introuvable' });
  const emailTo = to || entry.emailTo || entry.recipient;
  if (!emailTo || !emailTo.includes('@')) {
    return res.status(400).json({ message: 'Adresse email destinataire requise' });
  }
  const body =
    message ||
    `Bonjour,\n\nVeuillez trouver ci-joint les informations du bureau d'ordre GIC.\n\nObjet : ${entry.subject}\nN° pièce : ${entry.registerNo || '—'}\nRéférence : ${(await archiveExtraByIds([entry.id])).get(entry.id)?.mailRef || '—'}\nExpéditeur : ${entry.sender || '—'}\n\nGIC — Expertise & Consulting Company`;
  await sendEmail(emailTo, `Bureau d'ordre GIC — ${entry.subject}`, body);
  await prisma.archiveEntry.update({
    where: { id },
    data: { emailTo, emailSentAt: new Date() },
  });
  if (entry.entityType && entry.entityId) {
    await logConversation({
      entityType: entry.entityType as 'Client',
      entityId: entry.entityId,
      channel: 'email',
      subject: entry.subject,
      body,
      recipient: emailTo,
      userId: req.user?.id,
      userName: req.user?.email,
    });
  }
  await audit(req, 'email_bureau_ordre', 'ArchiveEntry', id, emailTo);
  res.json({ ok: true });
});

router.post('/upload', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'Fichier requis' });
  const {
    name, category, entityType, entityId, clientId, propertyId, chantierId,
    rentalId, saleId, supplierId, enginId, expiresAt, feeAmount,
    estimatedStartDate, estimatedEndDate,
  } = req.body;
  const linkedRentalId =
    rentalId || (entityType === 'Rental' && entityId ? String(entityId) : null);
  const linkedSaleId =
    saleId || (entityType === 'Sale' && entityId ? String(entityId) : null);
  const linkedEnginId =
    enginId || (entityType === 'Engin' && entityId ? String(entityId) : null);
  const linkedChantierId =
    chantierId || (entityType === 'Chantier' && entityId ? String(entityId) : null);
  const doc = await prisma.document.create({
    data: {
      name: name || req.file.originalname,
      category: category || 'general',
      mimeType: req.file.mimetype,
      size: req.file.size,
      path: `/uploads/${req.file.filename}`,
      entityType: entityType || null,
      entityId: entityId || null,
      clientId: clientId || null,
      propertyId: propertyId || null,
      chantierId: linkedChantierId || null,
      rentalId: linkedRentalId || null,
      saleId: linkedSaleId || null,
      supplierId: supplierId || (entityType === 'Supplier' && entityId ? String(entityId) : null),
      enginId: linkedEnginId || null,
      expiresAt: expiresAt ? new Date(expiresAt) : null,
      feeAmount: parseOptionalFee(feeAmount),
      estimatedStartDate: parseOptionalDate(estimatedStartDate),
      estimatedEndDate: parseOptionalDate(estimatedEndDate),
    },
    include: docInclude,
  });
  await audit(req, 'upload', 'Document', doc.id, doc.name);
  res.status(201).json(doc);
});

router.get('/:id/history', async (req, res) => {
  const docId = String(req.params.id);
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: 'Document', entityId: docId },
        { details: { contains: docId } },
      ],
    },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(logs);
});

router.get('/:id/related', async (req, res) => {
  const id = String(req.params.id);
  const doc = await prisma.document.findUnique({ where: { id } });
  if (!doc) return res.status(404).json({ message: 'Document introuvable' });

  const or: object[] = [];
  if (doc.clientId) or.push({ clientId: doc.clientId });
  if (doc.propertyId) or.push({ propertyId: doc.propertyId });
  if (doc.chantierId) or.push({ chantierId: doc.chantierId });
  if (doc.supplierId) or.push({ supplierId: doc.supplierId });
  if (doc.saleId) or.push({ saleId: doc.saleId });
  if (doc.rentalId) or.push({ rentalId: doc.rentalId });
  if (doc.enginId) or.push({ enginId: doc.enginId });
  if (doc.entityType && doc.entityId) {
    or.push({ entityType: doc.entityType, entityId: doc.entityId });
  }

  if (!or.length) return res.json([]);

  const related = await prisma.document.findMany({
    where: {
      id: { not: id },
      OR: or,
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: {
      id: true,
      name: true,
      category: true,
      status: true,
      mimeType: true,
      size: true,
      path: true,
      expiresAt: true,
      createdAt: true,
    },
  });
  res.json(related);
});

router.put('/:id/file', upload.single('file'), async (req, res) => {
  const id = String(req.params.id);
  if (!req.file) return res.status(400).json({ message: 'Fichier requis' });
  const existing = await prisma.document.findUnique({ where: { id } });
  if (!existing) return res.status(404).json({ message: 'Document introuvable' });

  const oldFilename = path.basename(existing.path);
  const oldFull = path.join(uploadDir, oldFilename);
  if (fs.existsSync(oldFull) && oldFilename !== req.file.filename) {
    try {
      fs.unlinkSync(oldFull);
    } catch {
      /* ignore */
    }
  }

  const keepName = String(req.body.keepName || '') === '1' || String(req.body.keepName || '') === 'true';
  const doc = await prisma.document.update({
    where: { id },
    data: {
      path: `/uploads/${req.file.filename}`,
      mimeType: req.file.mimetype,
      size: req.file.size,
      name: keepName ? existing.name : String(req.body.name || req.file.originalname || existing.name),
      status: 'pending',
    },
    include: docInclude,
  });
  await audit(req, 'remplacement', 'Document', id, doc.name);
  res.json(doc);
});

router.get('/:id', async (req, res) => {
  const doc = await prisma.document.findUnique({
    where: { id: String(req.params.id) },
    include: docInclude,
  });
  if (!doc) return res.status(404).json({ message: 'Document introuvable' });
  res.json(doc);
});

router.put('/:id', async (req, res) => {
  const id = String(req.params.id);
  const data: Record<string, unknown> = {};
  if (req.body.name != null) data.name = req.body.name;
  if (req.body.category != null) data.category = req.body.category || null;
  if (req.body.status != null) {
    const status = String(req.body.status);
    if (!['pending', 'valid', 'invalid'].includes(status)) {
      return res.status(400).json({ message: 'Statut document invalide' });
    }
    data.status = status;
    if (status === 'valid') data.lateNotifiedAt = null;
  }
  if (req.body.entityType != null) data.entityType = req.body.entityType || null;
  if (req.body.entityId != null) data.entityId = req.body.entityId || null;
  if (req.body.expiresAt !== undefined) data.expiresAt = req.body.expiresAt ? new Date(req.body.expiresAt) : null;
  if (req.body.feeAmount !== undefined) data.feeAmount = parseOptionalFee(req.body.feeAmount);
  if (req.body.estimatedStartDate !== undefined) {
    data.estimatedStartDate = parseOptionalDate(req.body.estimatedStartDate);
  }
  if (req.body.estimatedEndDate !== undefined) {
    data.estimatedEndDate = parseOptionalDate(req.body.estimatedEndDate);
  }
  if (req.body.chantierId !== undefined) {
    data.chantierId = req.body.chantierId ? String(req.body.chantierId) : null;
  }

  const doc = await prisma.document.update({ where: { id }, data, include: docInclude });
  await audit(req, 'modification', 'Document', id, doc.name);
  res.json(doc);
});

router.delete('/:id', async (req, res) => {
  const doc = await prisma.document.findUnique({ where: { id: req.params.id } });
  if (!doc) return res.status(404).json({ message: 'Document introuvable' });
  const filename = path.basename(doc.path);
  const fullPath = path.join(uploadDir, filename);
  if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
  await prisma.document.delete({ where: { id: req.params.id } });
  await audit(req, 'suppression', 'Document', req.params.id, doc.name);
  res.json({ ok: true });
});

router.get('/', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '');
  const entityType = String(req.query.entityType || '');
  const entityId = String(req.query.entityId || '');
  const alert = String(req.query.alert || '');
  const sort = String(req.query.sort || 'createdAt');
  const order = req.query.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const paginated = !!(
    req.query.page ||
    req.query.limit ||
    req.query.q ||
    req.query.category ||
    req.query.entityType ||
    req.query.entityId ||
    req.query.alert
  );

  if (!paginated && !entityType && !entityId) {
    const docs = await prisma.document.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: docInclude,
    });
    return res.json(docs);
  }

  const where = buildDocumentWhere(q, category, entityType, entityId, alert);
  const orderBy =
    sort === 'name'
      ? { name: order as 'asc' | 'desc' }
      : sort === 'category'
        ? { category: order as 'asc' | 'desc' }
        : sort === 'size'
          ? { size: order as 'asc' | 'desc' }
          : sort === 'expiresAt'
            ? { expiresAt: order as 'asc' | 'desc' }
            : { createdAt: order as 'asc' | 'desc' };

  const [items, total] = await Promise.all([
    prisma.document.findMany({ where, include: docInclude, orderBy, skip, take: limit }),
    prisma.document.count({ where }),
  ]);
  res.json({ items, total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

export default router;
