import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { nextReference } from '../lib/references.js';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { audit } from '../lib/audit.js';
import { requiredCinPhoneError } from '../lib/requiredContact.js';
import { applyBankField, applyRibField } from '../lib/rib.js';
import { assertUniqueCin, normalizeCin, replyIfCinDuplicate } from '../lib/uniqueness.js';
import { getWorkspaceId } from '../lib/workspace.js';

function buildWhere(q: string, active = '', cinIds: string[] = []) {
  const activeFilter =
    active === 'true'
      ? { isActive: true }
      : active === 'false'
        ? { isActive: false }
        : {};

  return {
    AND: [
      q
        ? {
            OR: [
              { firstName: { contains: q } },
              { lastName: { contains: q } },
              { phone1: { contains: q } },
              { phone2: { contains: q } },
              { reference: { contains: q } },
              { relation: { contains: q } },
              { address: { contains: q } },
              { bankName: { contains: q } },
              { rib: { contains: q } },
              { remark: { contains: q } },
              ...(cinIds.length ? [{ id: { in: cinIds } }] : []),
            ],
          }
        : {},
      activeFilter,
    ],
  };
}

let cinColumnReady = false;

async function ensureReconnuCinColumn() {
  if (cinColumnReady) return;
  try {
    await prisma.$executeRawUnsafe('ALTER TABLE "Reconnu" ADD COLUMN identityNumber TEXT');
  } catch {
    /* colonne déjà présente */
  }
  cinColumnReady = true;
}

/** Le client Prisma en cours ne connaît pas encore la colonne : écriture et lecture en SQL. */
function takeCin(data: Record<string, unknown>) {
  const raw = 'identityNumber' in data ? data.identityNumber : data.cin;
  delete data.identityNumber;
  delete data.cin;
  const value = normalizeCin(raw);
  return value || null;
}

async function saveReconnuCin(id: string, cin: string | null) {
  await ensureReconnuCinColumn();
  await prisma.$executeRawUnsafe('UPDATE "Reconnu" SET identityNumber = ? WHERE id = ?', cin, id);
}

async function attachReconnuCins<T extends { id: string }>(rows: T[]) {
  if (!rows.length) return rows;
  await ensureReconnuCinColumn();
  const placeholders = rows.map(() => '?').join(', ');
  const found = await prisma.$queryRawUnsafe<Array<{ id: string; identityNumber: string | null }>>(
    `SELECT id, identityNumber FROM "Reconnu" WHERE id IN (${placeholders})`,
    ...rows.map((row) => row.id),
  );
  const byId = new Map(found.map((row) => [row.id, row.identityNumber || null]));
  return rows.map((row) => ({ ...row, identityNumber: byId.get(row.id) ?? null }));
}

async function reconnuIdsByCin(q: string) {
  const needle = normalizeCin(q);
  if (!needle) return [] as string[];
  try {
    await ensureReconnuCinColumn();
    const rows = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM "Reconnu"
       WHERE identityNumber IS NOT NULL AND TRIM(identityNumber) != ''
         AND REPLACE(UPPER(TRIM(identityNumber)), ' ', '') LIKE '%' || ? || '%'
         AND IFNULL(workspaceId, 'demo') = ?`,
      needle,
      getWorkspaceId(),
    );
    return rows.map((row) => row.id);
  } catch {
    return [];
  }
}

async function backfillReferences() {
  const missing = await prisma.reconnu.findMany({
    where: { reference: null },
    select: { id: true },
    take: 200,
  });
  for (const r of missing) {
    const reference = await nextReference('REC');
    await prisma.reconnu.update({ where: { id: r.id }, data: { reference } });
  }
}

const router = Router();
router.use(requireAuth);
router.use(requirePermission);

backfillReferences().catch(() => {});

router.get('/stats', async (_req, res) => {
  const [total, active, withPhone, withMovements] = await Promise.all([
    prisma.reconnu.count(),
    prisma.reconnu.count({ where: { isActive: true } }),
    prisma.reconnu.count({
      where: {
        OR: [
          { phone1: { not: null }, NOT: { phone1: '' } },
          { phone2: { not: null }, NOT: { phone2: '' } },
        ],
      },
    }),
    prisma.reconnu.count({ where: { movements: { some: {} } } }),
  ]);
  res.json({ total, active, withPhone, withMovements });
});

router.get('/', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const active = String(req.query.active || '');
  const sort = String(req.query.sort || 'lastName');
  const order = req.query.order === 'desc' ? 'desc' : 'asc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;

  const orderBy =
    sort === 'createdAt'
      ? { createdAt: order as 'asc' | 'desc' }
      : sort === 'reference'
        ? { reference: order as 'asc' | 'desc' }
        : [{ lastName: order as 'asc' | 'desc' }, { firstName: order as 'asc' | 'desc' }];

  const cinIds = q ? await reconnuIdsByCin(q) : [];
  const where = buildWhere(q, active, cinIds);
  const [items, total] = await Promise.all([
    prisma.reconnu.findMany({
      where,
      include: { _count: { select: { movements: true } } },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.reconnu.count({ where }),
  ]);
  res.json({ items: await attachReconnuCins(items), total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

router.post('/', async (req, res) => {
  const { firstName, lastName } = req.body || {};
  if (!firstName || !lastName) {
    return res.status(400).json({ message: 'Prénom et nom obligatoires' });
  }
  const data = { ...req.body };
  const cin = takeCin(data);
  const contactError = requiredCinPhoneError({
    cin: { value: cin, required: false },
    phone1: { value: req.body.phone1, required: true },
  });
  if (contactError) return res.status(400).json({ message: contactError });
  try {
    await assertUniqueCin('reconnu', cin);
  } catch (err) {
    if (replyIfCinDuplicate(res, err)) return;
    throw err;
  }
  delete data.id;
  delete data.reference;
  delete data._count;
  delete data.movements;
  applyBankField(data);
  const ribError = applyRibField(data);
  if (ribError) return res.status(400).json({ message: ribError });
  data.reference = await nextReference('REC');
  if (data.isActive === undefined) data.isActive = true;

  const reconnu = await prisma.reconnu.create({ data });
  await saveReconnuCin(reconnu.id, cin);
  await audit(req, 'création', 'Reconnu', reconnu.id, `${reconnu.reference} ${reconnu.firstName} ${reconnu.lastName}`);
  const [saved] = await attachReconnuCins([reconnu]);
  res.status(201).json(saved);
});

router.get('/:id', async (req, res) => {
  const reconnu = await prisma.reconnu.findUnique({
    where: { id: String(req.params.id) },
    include: {
      movements: {
        orderBy: { date: 'desc' },
        take: 50,
        include: {
          chantier: { select: { id: true, name: true } },
        },
      },
      _count: { select: { movements: true } },
    },
  });
  if (!reconnu) return res.status(404).json({ message: 'Reconnu introuvable' });
  const [withCin] = await attachReconnuCins([reconnu]);

  const [entrees, sorties] = await Promise.all([
    prisma.officeCashMovement.aggregate({
      where: { reconnuId: reconnu.id, direction: 'entree' },
      _sum: { amount: true },
    }),
    prisma.officeCashMovement.aggregate({
      where: { reconnuId: reconnu.id, direction: 'sortie' },
      _sum: { amount: true },
    }),
  ]);

  res.json({
    ...withCin,
    stats: {
      totalEntrees: entrees._sum.amount || 0,
      totalSorties: sorties._sum.amount || 0,
    },
  });
});

router.put('/:id', async (req, res) => {
  const id = String(req.params.id);
  const data = { ...req.body };
  const cinProvided = 'identityNumber' in data || 'cin' in data;
  const cin = cinProvided ? takeCin(data) : undefined;
  delete data.id;
  delete data.reference;
  delete data._count;
  delete data.movements;
  delete data.stats;
  applyBankField(data);
  const ribError = applyRibField(data);
  if (ribError) return res.status(400).json({ message: ribError });
  const contactError = requiredCinPhoneError({
    cin: cinProvided ? { value: cin, required: false } : undefined,
    phone1: { value: data.phone1, required: 'phone1' in data },
  });
  if (contactError) return res.status(400).json({ message: contactError });
  if (cinProvided) {
    try {
      await assertUniqueCin('reconnu', cin, id);
    } catch (err) {
      if (replyIfCinDuplicate(res, err)) return;
      throw err;
    }
  }

  const reconnu = await prisma.reconnu.update({ where: { id }, data });
  if (cinProvided) await saveReconnuCin(reconnu.id, cin ?? null);
  await audit(req, 'modification', 'Reconnu', reconnu.id, `${reconnu.reference || ''} ${reconnu.firstName} ${reconnu.lastName}`);
  const [saved] = await attachReconnuCins([reconnu]);
  res.json(saved);
});

router.delete('/:id', async (req, res) => {
  const id = String(req.params.id);
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de suppression obligatoire' });

  const movements = await prisma.officeCashMovement.count({ where: { reconnuId: id } });
  if (movements > 0) {
    return res.status(400).json({
      message: `Reconnu lié à ${movements} mouvement(s) de caisse bureau — impossible de supprimer`,
    });
  }

  await prisma.reconnu.delete({ where: { id } });
  await audit(req, 'suppression', 'Reconnu', id, motif);
  res.json({ ok: true });
});

export default router;
