import { randomUUID } from 'crypto';
import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { audit } from '../lib/audit.js';
import { upload } from '../lib/upload.js';
import { assertBankAccount, removeAutomaticMovement, syncCaisseBalanceEntry } from '../lib/cashSync.js';
import { getWorkspaceId } from '../lib/workspace.js';

const DIRECTIONS = new Set(['entree', 'sortie']);
const MODES = new Set(['especes', 'cheque']);

type Filters = {
  q: string;
  accountId: string;
  direction: string;
  mode: string;
  remark: string;
  createdBy: string;
  dateFrom: string;
  dateTo: string;
};

function filtersFrom(query: Record<string, unknown>): Filters {
  return {
    q: String(query.q || '').trim(),
    accountId: String(query.accountId || '').trim(),
    direction: String(query.direction || '').trim(),
    mode: String(query.mode || '').trim(),
    remark: String(query.remark || '').trim(),
    createdBy: String(query.createdBy || '').trim(),
    dateFrom: String(query.dateFrom || '').trim(),
    dateTo: String(query.dateTo || '').trim(),
  };
}

function filterSql(f: Filters) {
  const where = [
    'm.workspaceId = ?',
    "(m.sourceType IS NULL OR m.sourceType = '')",
  ];
  const params: unknown[] = [getWorkspaceId()];
  if (f.accountId) {
    where.push('m.accountId = ?');
    params.push(f.accountId);
  }
  if (f.direction && DIRECTIONS.has(f.direction)) {
    where.push('m.direction = ?');
    params.push(f.direction);
  }
  if (f.mode && MODES.has(f.mode)) {
    where.push('m.mode = ?');
    params.push(f.mode);
  }
  if (f.remark) {
    where.push('IFNULL(m.remark, \'\') LIKE ?');
    params.push(`%${f.remark}%`);
  }
  if (f.createdBy) {
    where.push('IFNULL(m.createdBy, \'\') LIKE ?');
    params.push(`%${f.createdBy}%`);
  }
  if (f.q) {
    where.push('(m.designation LIKE ? OR IFNULL(m.remark, \'\') LIKE ? OR IFNULL(a.name, \'\') LIKE ?)');
    const like = `%${f.q}%`;
    params.push(like, like, like);
  }
  if (f.dateFrom) {
    where.push('date(m.date) >= date(?)');
    params.push(f.dateFrom);
  }
  if (f.dateTo) {
    where.push('date(m.date) <= date(?)');
    params.push(f.dateTo);
  }
  return { sql: where.join(' AND '), params };
}

type MovementRow = {
  id: string;
  date: string;
  direction: string;
  amount: number;
  purpose: string;
  designation: string;
  accountId: string | null;
  accountName: string | null;
  mode: string | null;
  balanceAccountId: string | null;
  remark: string | null;
  proofFile: string | null;
  createdBy: string | null;
  workLabel: string | null;
  reconnuName: string | null;
  reconnuId: string | null;
};

function mapMovement(row: MovementRow) {
  return {
    id: row.id,
    date: row.date,
    direction: row.direction,
    amount: Number(row.amount || 0),
    purpose: row.purpose,
    designation: row.designation,
    accountId: row.accountId,
    mode: row.direction === 'sortie' ? 'especes' : (row.mode || null),
    balanceAccountId: row.balanceAccountId,
    remark: row.remark,
    proofFile: row.proofFile,
    createdBy: row.createdBy,
    workLabel: row.workLabel,
    reconnuId: row.reconnuId,
    reconnuName: row.reconnuName,
    account: row.accountId ? { id: row.accountId, name: row.accountName || '' } : null,
  };
}

const MOVEMENT_SELECT = `
  SELECT m.id, m.date, m.direction, m.amount, m.purpose, m.designation,
         m.accountId, a.name AS accountName, m.mode, m.balanceAccountId, m.remark, m.proofFile,
         m.createdBy, m.workLabel, m.reconnuName, m.reconnuId
  FROM OfficeCashMovement m
  LEFT JOIN OfficeCashAccount a ON a.id = m.accountId
`;

async function listMovements(f: Filters, skip: number, take: number) {
  const { sql, params } = filterSql(f);
  const rows = await prisma.$queryRawUnsafe<MovementRow[]>(
    `${MOVEMENT_SELECT} WHERE ${sql} ORDER BY m.date DESC, m.createdAt DESC LIMIT ? OFFSET ?`,
    ...params,
    take,
    skip,
  );
  return rows.map(mapMovement);
}

async function movementById(id: string) {
  const rows = await prisma.$queryRawUnsafe<MovementRow[]>(
    `${MOVEMENT_SELECT} WHERE m.id = ? AND m.workspaceId = ? LIMIT 1`,
    id,
    getWorkspaceId(),
  );
  return rows[0] ? mapMovement(rows[0]) : null;
}

async function totalsFor(f: Filters) {
  const { sql, params } = filterSql(f);
  const rows = await prisma.$queryRawUnsafe<{ direction: string; total: number; count: number }[]>(
    `SELECT m.direction AS direction, COALESCE(SUM(m.amount), 0) AS total, COUNT(*) AS count
     FROM OfficeCashMovement m
     LEFT JOIN OfficeCashAccount a ON a.id = m.accountId
     WHERE ${sql}
     GROUP BY m.direction`,
    ...params,
  );
  let entrees = 0;
  let sorties = 0;
  let count = 0;
  for (const row of rows) {
    count += Number(row.count || 0);
    if (row.direction === 'entree') entrees = Number(row.total || 0);
    if (row.direction === 'sortie') sorties = Number(row.total || 0);
  }
  return { count, entrees, sorties, solde: entrees - sorties };
}

async function accountById(id: string) {
  const rows = await prisma.$queryRawUnsafe<{ id: string; name: string; isActive: number }[]>(
    `SELECT id, name, isActive FROM OfficeCashAccount WHERE id = ? AND workspaceId = ? LIMIT 1`,
    id,
    getWorkspaceId(),
  );
  return rows[0] || null;
}

async function validatePayload(body: Record<string, unknown>) {
  const direction = String(body.direction || '');
  const amount = Number(body.amount);
  const designation = String(body.designation || '').trim();
  const accountId = String(body.accountId || '').trim();
  let mode = String(body.mode || '').trim().toLowerCase();
  const remark = String(body.remark || '').trim();

  if (!DIRECTIONS.has(direction)) return { error: 'Direction invalide (entree | sortie)' };
  if (!designation) return { error: 'Désignation obligatoire' };
  if (!Number.isFinite(amount) || amount <= 0) return { error: 'Montant obligatoire et positif' };
  if (!accountId) return { error: 'Le compte est obligatoire' };
  const account = await accountById(accountId);
  if (!account || !account.isActive) return { error: 'Compte introuvable' };
  if (direction === 'sortie') mode = 'especes';
  if (!MODES.has(mode)) return { error: 'Une entrée se fait en espèces ou par chèque' };
  const bank = await assertBankAccount(body.balanceAccountId);
  if ('error' in bank && bank.error) return { error: bank.error };

  return {
    direction,
    amount,
    designation,
    accountId,
    accountName: account.name,
    mode,
    balanceAccountId: bank.accountId,
    remark: remark || null,
    date: body.date ? new Date(String(body.date)) : new Date(),
  };
}

const router = Router();
router.use(requireAuth);
router.use(requirePermission);

router.get('/accounts', async (_req, res) => {
  const rows = await prisma.$queryRawUnsafe<{
    id: string;
    name: string;
    isActive: number;
    remark: string | null;
    entrees: number;
    sorties: number;
  }[]>(
    `SELECT a.id, a.name, a.isActive, a.remark,
            COALESCE(SUM(CASE WHEN m.direction = 'entree' AND (m.sourceType IS NULL OR m.sourceType = '') THEN m.amount ELSE 0 END), 0) AS entrees,
            COALESCE(SUM(CASE WHEN m.direction = 'sortie' AND (m.sourceType IS NULL OR m.sourceType = '') THEN m.amount ELSE 0 END), 0) AS sorties
     FROM OfficeCashAccount a
     LEFT JOIN OfficeCashMovement m ON m.accountId = a.id AND m.workspaceId = a.workspaceId
     WHERE a.workspaceId = ?
     GROUP BY a.id, a.name, a.isActive, a.remark
     ORDER BY a.name COLLATE NOCASE`,
    getWorkspaceId(),
  );
  res.json({
    items: rows.map((row) => ({
      id: row.id,
      name: row.name,
      isActive: !!row.isActive,
      remark: row.remark,
      entrees: Number(row.entrees || 0),
      sorties: Number(row.sorties || 0),
      solde: Number(row.entrees || 0) - Number(row.sorties || 0),
    })),
  });
});

router.post('/accounts', async (req, res) => {
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
  const remark = String(req.body?.remark || '').trim();
  if (!name) return res.status(400).json({ message: 'Le nom du compte est obligatoire' });
  const dup = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id FROM OfficeCashAccount WHERE workspaceId = ? AND lower(name) = lower(?) LIMIT 1`,
    getWorkspaceId(),
    name,
  );
  if (dup[0]) return res.status(400).json({ message: 'Ce compte existe déjà' });
  const id = randomUUID().replace(/-/g, '').slice(0, 25);
  const now = new Date().toISOString();
  await prisma.$executeRawUnsafe(
    `INSERT INTO OfficeCashAccount (id, workspaceId, name, isActive, remark, createdAt, updatedAt)
     VALUES (?, ?, ?, 1, ?, ?, ?)`,
    id,
    getWorkspaceId(),
    name,
    remark || null,
    now,
    now,
  );
  await audit(req, 'création', 'CaisseCompte', id, name);
  res.status(201).json({ id, name, isActive: true, remark: remark || null, entrees: 0, sorties: 0, solde: 0 });
});

router.put('/accounts/:id', async (req, res) => {
  const id = String(req.params.id);
  const existing = await accountById(id);
  if (!existing) return res.status(404).json({ message: 'Compte introuvable' });
  const name = req.body?.name != null
    ? String(req.body.name).trim().replace(/\s+/g, ' ')
    : existing.name;
  if (!name) return res.status(400).json({ message: 'Le nom du compte est obligatoire' });
  const dup = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id FROM OfficeCashAccount WHERE workspaceId = ? AND lower(name) = lower(?) AND id != ? LIMIT 1`,
    getWorkspaceId(),
    name,
    id,
  );
  if (dup[0]) return res.status(400).json({ message: 'Ce compte existe déjà' });
  const isActive = req.body?.isActive === undefined ? existing.isActive : (req.body.isActive ? 1 : 0);
  const remark = req.body?.remark != null ? String(req.body.remark).trim() : null;
  await prisma.$executeRawUnsafe(
    `UPDATE OfficeCashAccount SET name = ?, isActive = ?, remark = COALESCE(?, remark), updatedAt = ? WHERE id = ?`,
    name,
    isActive,
    req.body?.remark != null ? (remark || null) : null,
    new Date().toISOString(),
    id,
  );
  await audit(req, 'modification', 'CaisseCompte', id, name);
  res.json({ id, name, isActive: !!isActive });
});

router.delete('/accounts/:id', async (req, res) => {
  const id = String(req.params.id);
  const existing = await accountById(id);
  if (!existing) return res.status(404).json({ message: 'Compte introuvable' });
  const used = await prisma.$queryRawUnsafe<{ n: number }[]>(
    `SELECT COUNT(*) AS n FROM OfficeCashMovement WHERE accountId = ?`,
    id,
  );
  if (Number(used[0]?.n || 0) > 0) {
    return res.status(400).json({ message: 'Ce compte a des mouvements — suppression impossible' });
  }
  await prisma.$executeRawUnsafe(`DELETE FROM OfficeCashAccount WHERE id = ? AND workspaceId = ?`, id, getWorkspaceId());
  await audit(req, 'suppression', 'CaisseCompte', id, existing.name);
  res.json({ ok: true });
});

router.get('/stats', async (req, res) => {
  const totals = await totalsFor(filtersFrom(req.query as Record<string, unknown>));
  res.json({
    count: totals.count,
    totalEntrees: totals.entrees,
    totalSorties: totals.sorties,
    solde: totals.solde,
  });
});

router.get('/', async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const filters = filtersFrom(req.query as Record<string, unknown>);
  const [items, totals] = await Promise.all([
    listMovements(filters, skip, limit),
    totalsFor(filters),
  ]);
  res.json({
    items,
    total: totals.count,
    page,
    limit,
    pages: Math.ceil(totals.count / limit) || 1,
    totals: { entrees: totals.entrees, sorties: totals.sorties, solde: totals.solde },
  });
});

router.post('/', upload.single('proof'), async (req, res) => {
  const parsed = await validatePayload(req.body || {});
  if ('error' in parsed && parsed.error) return res.status(400).json({ message: parsed.error });
  const proofFile = req.file ? `/uploads/${req.file.filename}` : null;
  const created = await prisma.officeCashMovement.create({
    data: {
      direction: parsed.direction!,
      purpose: parsed.direction === 'entree' ? 'alimentation' : 'aleatoire',
      amount: parsed.amount!,
      designation: parsed.designation!,
      remark: parsed.remark,
      date: parsed.date,
      proofFile,
      createdBy: req.user?.email || req.user?.id || null,
    },
  });
  await prisma.$executeRawUnsafe(
    `UPDATE OfficeCashMovement SET accountId = ?, mode = ?, balanceAccountId = ? WHERE id = ?`,
    parsed.accountId,
    parsed.mode,
    parsed.balanceAccountId,
    created.id,
  );
  await syncCaisseBalanceEntry({
    id: created.id,
    direction: parsed.direction!,
    amount: parsed.amount!,
    date: parsed.date!,
    designation: parsed.designation!,
    mode: parsed.mode!,
    accountName: parsed.accountName!,
    balanceAccountId: parsed.balanceAccountId,
    proofFile,
  });
  await audit(req, 'création', 'Caisse', created.id, `${parsed.accountName} — ${parsed.designation}`);
  const row = await movementById(created.id);
  res.status(201).json(row);
});

router.get('/:id', async (req, res) => {
  const row = await movementById(String(req.params.id));
  if (!row) return res.status(404).json({ message: 'Mouvement introuvable' });
  res.json(row);
});

router.put('/:id', upload.single('proof'), async (req, res) => {
  const id = String(req.params.id);
  const existing = await movementById(id);
  if (!existing) return res.status(404).json({ message: 'Mouvement introuvable' });
  const parsed = await validatePayload({
    direction: req.body?.direction ?? existing.direction,
    amount: req.body?.amount ?? existing.amount,
    designation: req.body?.designation ?? existing.designation,
    accountId: req.body?.accountId ?? existing.accountId,
    mode: req.body?.mode ?? existing.mode,
    balanceAccountId: req.body?.balanceAccountId ?? existing.balanceAccountId,
    remark: req.body?.remark ?? existing.remark ?? '',
    date: req.body?.date ?? existing.date,
  });
  if ('error' in parsed && parsed.error) return res.status(400).json({ message: parsed.error });
  const proofFile = req.file ? `/uploads/${req.file.filename}` : existing.proofFile;
  await prisma.officeCashMovement.update({
    where: { id },
    data: {
      direction: parsed.direction,
      purpose: parsed.direction === 'entree' ? 'alimentation' : 'aleatoire',
      amount: parsed.amount,
      designation: parsed.designation,
      remark: parsed.remark,
      date: parsed.date,
      ...(req.file ? { proofFile: req.file ? `/uploads/${req.file.filename}` : null } : {}),
    },
  });
  await prisma.$executeRawUnsafe(
    `UPDATE OfficeCashMovement SET accountId = ?, mode = ?, balanceAccountId = ? WHERE id = ?`,
    parsed.accountId,
    parsed.mode,
    parsed.balanceAccountId,
    id,
  );
  await syncCaisseBalanceEntry({
    id,
    direction: parsed.direction!,
    amount: parsed.amount!,
    date: parsed.date!,
    designation: parsed.designation!,
    mode: parsed.mode!,
    accountName: parsed.accountName!,
    balanceAccountId: parsed.balanceAccountId,
    proofFile,
  });
  await audit(req, 'modification', 'Caisse', id, `${parsed.accountName} — ${parsed.designation}`);
  res.json(await movementById(id));
});

router.delete('/:id', async (req, res) => {
  const id = String(req.params.id);
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de suppression obligatoire' });
  const existing = await movementById(id);
  if (!existing) return res.status(404).json({ message: 'Mouvement introuvable' });
  await removeAutomaticMovement('caisse', id);
  await prisma.officeCashMovement.delete({ where: { id } });
  await audit(req, 'suppression', 'Caisse', id, `${existing.designation} — motif: ${motif}`);
  res.json({ ok: true });
});

export default router;
