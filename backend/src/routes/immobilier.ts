import { Router } from 'express';
import path from 'path';
import { prisma } from '../lib/prisma.js';
import { nextReference } from '../lib/references.js';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { audit } from '../lib/audit.js';
import { upload, uploadExcel } from '../lib/upload.js';
import {
  importProjectRows,
  parseCsvProjectRows,
  parseExcelProjectRows,
} from '../lib/importProjects.js';
import { sendExcel } from '../lib/exportExcel.js';
import { attachCoClients, decoratePropertyParties } from '../lib/dealParties.js';
import { entityTypeVariants } from '../lib/documentEntity.js';
import { matchesLabel } from '../lib/searchText.js';
import { attachPlaceCoords, readCoordPair, savePlaceCoords } from '../lib/placeCoords.js';

function designationKey(value: unknown) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr');
}

async function projectIdOfFloor(floorId: unknown) {
  const id = String(floorId || '').trim();
  if (!id) return null;
  const floor = await prisma.floor.findUnique({
    where: { id },
    select: { lot: { select: { bloc: { select: { tranche: { select: { projectId: true } } } } } } },
  });
  return floor?.lot?.bloc?.tranche?.projectId || null;
}

/** Projet du bien : celui saisi, sinon celui de l'étage. */
async function resolvePropertyProjectId(projectId: unknown, floorId: unknown) {
  const explicit = String(projectId || '').trim();
  if (explicit) return explicit;
  return projectIdOfFloor(floorId);
}

async function duplicateDesignationMessage(name: unknown, projectId: string | null, exceptId?: string) {
  const key = designationKey(name);
  if (!key) return 'La désignation est obligatoire';
  const rows = await prisma.property.findMany({
    where: projectId
      ? {
          OR: [
            { projectId },
            { floor: { lot: { bloc: { tranche: { projectId } } } } },
          ],
        }
      : { projectId: null, floorId: null },
    select: { id: true, name: true },
  });
  const taken = rows.some((row) => row.id !== exceptId && designationKey(row.name) === key);
  return taken ? 'Désignation en double dans ce projet, elle existe déjà.' : null;
}

async function duplicateTitleMessage(titleNumber: unknown, exceptId?: string) {
  const key = designationKey(titleNumber);
  if (!key) return null;
  const rows = await prisma.property.findMany({
    where: { NOT: { titleNumber: null } },
    select: { id: true, titleNumber: true },
  });
  const taken = rows.some((row) => row.id !== exceptId && designationKey(row.titleNumber) === key);
  return taken ? 'N° de titre en double, il existe déjà.' : null;
}

function buildPropertyWhere(q: string, status: string, projectId: string) {
  return {
    AND: [
      q
        ? {
            OR: [
              { name: { contains: q } },
              { reference: { contains: q } },
              { city: { contains: q } },
              { titleNumber: { contains: q } },
              { description: { contains: q } },
              { status: { contains: q } },
              { type: { contains: q } },
              { contractualDesc: { contains: q } },
              { project: { name: { contains: q } } },
              { project: { reference: { contains: q } } },
              { project: { city: { contains: q } } },
            ],
          }
        : {},
      status ? { status } : {},
      projectId ? { projectId } : {},
    ],
  };
}

function propertyDealType(type: unknown, status?: unknown) {
  const raw = String(type || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  if (raw === 'location' || raw === 'loue' || raw === 'louer') return 'location';
  if (raw === 'vente' || raw === 'vendu' || raw === 'vendre') return 'vente';
  const st = String(status || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  if (st === 'loue') return 'location';
  if (st === 'vendu') return 'vente';
  return 'vente';
}

function occupancyForDeal(deal: 'vente' | 'location', status?: unknown) {
  const st = String(status || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
  if (st === 'reserve') return 'réservé';
  if (st === 'disponible') return 'disponible';
  if (deal === 'location') {
    if (st === 'loue' || st === 'indisponible') return 'loué';
    return 'disponible';
  }
  if (st === 'vendu' || st === 'indisponible') return 'vendu';
  return 'disponible';
}

const PROPERTY_LIST_SELECT = {
  id: true,
  reference: true,
  name: true,
  status: true,
  price: true,
  surface: true,
  floorId: true,
  floor: {
    select: {
      name: true,
      lot: { select: { name: true, bloc: { select: { name: true, tranche: { select: { name: true } } } } } },
    },
  },
} as const;

function hierarchyLabel(floor: {
  name?: string | null;
  lot?: { name?: string | null; bloc?: { name?: string | null; tranche?: { name?: string | null } | null } | null } | null;
} | null | undefined) {
  if (!floor) return '';
  return [floor.lot?.bloc?.tranche?.name, floor.lot?.bloc?.name, floor.lot?.name, floor.name]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(' › ');
}

async function loadPropertyTypes(ids: string[]) {
  const map = new Map<string, string>();
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return map;
  try {
    const rows = await prisma.$queryRawUnsafe(
      `SELECT id, type FROM Property WHERE id IN (${unique.map(() => '?').join(',')})`,
      ...unique,
    ) as Array<{ id: string; type: string | null }>;
    for (const row of rows) map.set(row.id, row.type || 'vente');
  } catch {
    /* Prisma client pas encore régénéré */
  }
  return map;
}

function withPropertyTypes<T extends { id: string; status?: string; type?: string }>(
  rows: T[],
  types: Map<string, string>,
): T[] {
  return rows.map((row) => {
    const type = types.get(row.id) || propertyDealType(row.type, row.status);
    const deal = type === 'location' ? 'location' as const : 'vente' as const;
    return {
      ...row,
      type,
      status: occupancyForDeal(deal, row.status),
    };
  });
}

async function persistPropertyType(id: string, type: string) {
  try {
    await prisma.$executeRawUnsafe('UPDATE Property SET type = ? WHERE id = ?', type, id);
  } catch (err) {
    console.error('Property.type', err);
  }
}

const router = Router();
router.use(requireAuth);
router.use(requirePermission);

// --- Localisations ---
router.get('/locations', async (_req, res) => {
  const rows = await prisma.location.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { projects: true } } } });
  res.json(await attachPlaceCoords('Location', rows));
});

router.post('/locations', async (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ message: 'Nom de la localisation requis' });
  const city = req.body.city ? String(req.body.city).trim() : null;
  const all = await prisma.location.findMany({ select: { id: true, name: true, city: true } });
  const dup = all.find(
    (l) =>
      l.name.trim().toLowerCase() === name.toLowerCase() &&
      (l.city || '').trim().toLowerCase() === (city || '').toLowerCase(),
  );
  if (dup) return res.status(400).json({ message: `La localisation « ${name} » existe déjà` });
  const coords = readCoordPair(req.body);
  if (coords.error) return res.status(400).json({ message: coords.error });
  const loc = await prisma.location.create({
    data: {
      name,
      city,
      description: req.body.description ? String(req.body.description).trim() : null,
    },
  });
  await savePlaceCoords('Location', loc.id, coords.coordX, coords.coordY);
  await audit(req, 'création', 'Location', loc.id, loc.name);
  res.status(201).json({ ...loc, coordX: coords.coordX, coordY: coords.coordY });
});

function normalizeProjectOwnershipType(v: unknown) {
  const s = String(v || 'personnel').trim().toLowerCase();
  return s === 'client' ? 'client' : 'personnel';
}

function buildProjectWhere(q: string, status: string, locationId: string, ownershipType = '') {
  return {
    AND: [
      q
        ? {
            OR: [
              { name: { contains: q } },
              { reference: { contains: q } },
              { city: { contains: q } },
              { address: { contains: q } },
              { description: { contains: q } },
              { remark: { contains: q } },
              { status: { contains: q } },
              { ownershipType: { contains: q } },
              { client: { firstName: { contains: q } } },
              { client: { lastName: { contains: q } } },
              { client: { reference: { contains: q } } },
              { client: { email: { contains: q } } },
              { location: { name: { contains: q } } },
              { location: { city: { contains: q } } },
              ...(matchesLabel(q, ['personnel', 'personnel gic']) ? [{ ownershipType: 'personnel' }] : []),
              ...(matchesLabel(q, ['pour un client']) ? [{ ownershipType: 'client' }] : []),
            ],
          }
        : {},
      status ? { status } : {},
      locationId ? { locationId } : {},
      ownershipType ? { ownershipType: normalizeProjectOwnershipType(ownershipType) } : {},
    ],
  };
}

async function backfillProjectReferences() {
  const rows = await prisma.project.findMany({
    where: { reference: null },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
  for (const p of rows) {
    const reference = await nextReference('PRJ');
    await prisma.project.update({ where: { id: p.id }, data: { reference } });
  }
}

backfillProjectReferences().catch(() => {});

const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp'];

// --- Projets (routes spécifiques avant :id générique) ---
router.get('/projects/export/csv', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '');
  const locationId = String(req.query.locationId || '');
  const ownershipType = String(req.query.ownershipType || '');
  const where = buildProjectWhere(q, status, locationId, ownershipType);
  const projects = await prisma.project.findMany({
    where,
    include: { location: true, client: { select: { id: true, firstName: true, lastName: true, reference: true } }, _count: { select: { properties: true, tranches: true } } },
    orderBy: { createdAt: 'desc' },
  });
  const header = 'Référence;Nom;Type;Client;Ville;Adresse;Localisation;Statut;Tranches;Biens;Description;Remarque';
  const ownershipLabel = (t?: string | null) => (t === 'client' ? 'Client' : 'Personnel (GIC)');
  const clientLabel = (p: { client?: { firstName: string; lastName: string; reference: string } | null }) =>
    p.client ? `${p.client.firstName} ${p.client.lastName} (${p.client.reference})` : '';
  const rows = projects.map(
    (p) =>
      `${p.reference || ''};${p.name};${ownershipLabel(p.ownershipType)};${clientLabel(p)};${p.city || ''};${(p.address || '').replace(/;/g, ',')};${p.location?.name || ''};${p.status};${p._count.tranches};${p._count.properties};${(p.description || '').replace(/;/g, ',')};${(p.remark || '').replace(/;/g, ',')}`
  );
  const csv = [header, ...rows].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=projets-gic.csv');
  res.send('\uFEFF' + csv);
});

router.post('/projects/import/csv', async (req, res) => {
  const csv = String(req.body?.csv || '').trim();
  if (!csv) return res.status(400).json({ message: 'Contenu CSV requis' });
  const result = await importProjectRows(parseCsvProjectRows(csv));
  await audit(req, 'import_csv', 'Project', undefined, `${result.created} créés`);
  res.json(result);
});

router.post('/projects/import/xlsx', uploadExcel.single('file'), async (req, res) => {
  if (!req.file?.buffer) return res.status(400).json({ message: 'Fichier Excel (.xlsx) requis' });
  const rows = parseExcelProjectRows(req.file.buffer);
  if (!rows.length) return res.status(400).json({ message: 'Fichier vide ou format non reconnu' });
  const result = await importProjectRows(rows);
  await audit(req, 'import_xlsx', 'Project', undefined, `${result.created} créés`);
  res.json(result);
});

router.get('/projects/stats', async (_req, res) => {
  const [total, actifs, inactifs, personnel, clientProjects, biens, tranches] = await Promise.all([
    prisma.project.count(),
    prisma.project.count({ where: { status: 'actif' } }),
    prisma.project.count({ where: { status: 'inactif' } }),
    prisma.project.count({ where: { ownershipType: 'personnel' } }),
    prisma.project.count({ where: { ownershipType: 'client' } }),
    prisma.property.count(),
    prisma.tranche.count(),
  ]);
  res.json({ total, actifs, inactifs, personnel, clientProjects, biens, tranches });
});

router.get('/projects', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '');
  const locationId = String(req.query.locationId || '');
  const ownershipType = String(req.query.ownershipType || '');
  const sort = String(req.query.sort || 'createdAt');
  const order = req.query.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(500, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const orderBy =
    sort === 'name'
      ? { name: order as 'asc' | 'desc' }
      : sort === 'city'
        ? { city: order as 'asc' | 'desc' }
        : sort === 'reference'
          ? { reference: order as 'asc' | 'desc' }
          : { createdAt: order as 'asc' | 'desc' };

  const where = buildProjectWhere(q, status, locationId, ownershipType);
  const [items, total] = await Promise.all([
    prisma.project.findMany({
      where,
      include: {
        _count: { select: { properties: true, tranches: true, images: true } },
        location: true,
        client: { select: { id: true, firstName: true, lastName: true, reference: true, email: true, phone1: true, phone2: true, identityNumber: true, address: true } },
      },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.project.count({ where }),
  ]);
  res.json({ items: await attachProjectManagers(items), total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

async function saveProjectManager(projectId: string, raw: unknown) {
  const staffId = raw ? String(raw).trim() : '';
  if (!staffId) {
    await prisma.$executeRawUnsafe('UPDATE Project SET managerStaffId = NULL WHERE id = ?', projectId);
    return null;
  }
  const staff = await prisma.internalStaff.findUnique({
    where: { id: staffId },
    select: { id: true, firstName: true, lastName: true, jobTitle: true },
  });
  if (!staff) {
    const err = new Error('Ce chef de chantier ne figure pas dans l\'équipe interne') as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  await prisma.$executeRawUnsafe('UPDATE Project SET managerStaffId = ? WHERE id = ?', staff.id, projectId);
  return staff;
}

async function attachProjectManagers<T extends { id: string }>(projects: T[]) {
  if (!projects.length) return projects.map((project) => ({ ...project, managerStaffId: null as string | null, managerStaff: null }));
  const marks = projects.map(() => '?').join(',');
  let rows: { id: string; managerStaffId: string | null }[] = [];
  try {
    rows = await prisma.$queryRawUnsafe(
      `SELECT id, managerStaffId FROM Project WHERE id IN (${marks})`,
      ...projects.map((project) => project.id),
    );
  } catch {
    rows = [];
  }
  const staffIds = [...new Set(rows.map((row) => row.managerStaffId).filter((id): id is string => !!id))];
  const staff = staffIds.length
    ? await prisma.internalStaff.findMany({
      where: { id: { in: staffIds } },
      select: { id: true, firstName: true, lastName: true, jobTitle: true },
    })
    : [];
  const byStaff = new Map(staff.map((row) => [row.id, row]));
  const byProject = new Map(rows.map((row) => [row.id, row.managerStaffId]));
  return projects.map((project) => {
    const managerStaffId = byProject.get(project.id) || null;
    return {
      ...project,
      managerStaffId,
      managerStaff: managerStaffId ? byStaff.get(managerStaffId) || null : null,
    };
  });
}

function applyProjectOwnershipRules(data: Record<string, unknown>) {
  data.ownershipType = normalizeProjectOwnershipType(data.ownershipType);
  if (data.ownershipType === 'personnel') {
    data.clientId = null;
  } else if (data.clientId === '' || data.clientId == null) {
    data.clientId = null;
  }
}

router.post('/projects', async (req, res) => {
  const ownershipType = normalizeProjectOwnershipType(req.body.ownershipType);
  const clientId = ownershipType === 'client' ? (req.body.clientId || null) : null;
  const coords = readCoordPair(req.body);
  if (coords.error) return res.status(400).json({ message: coords.error });
  if (req.body.managerStaffId) {
    const staff = await prisma.internalStaff.findUnique({
      where: { id: String(req.body.managerStaffId) },
      select: { id: true },
    });
    if (!staff) return res.status(400).json({ message: 'Ce chef de chantier ne figure pas dans l\'équipe interne' });
  }
  const project = await prisma.project.create({
    data: {
      reference: await nextReference('PRJ'),
      name: req.body.name,
      ownershipType,
      clientId,
      city: req.body.city || null,
      address: req.body.address || null,
      description: req.body.description || null,
      remark: req.body.remark || null,
      status: req.body.status || 'actif',
      locationId: req.body.locationId || null,
    },
  });
  await savePlaceCoords('Project', project.id, coords.coordX, coords.coordY);
  let managerStaff = null;
  try {
    managerStaff = await saveProjectManager(project.id, req.body.managerStaffId);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status) return res.status(status).json({ message: err instanceof Error ? err.message : 'Chef de chantier invalide' });
    throw err;
  }
  await audit(req, 'création', 'Project', project.id, project.name);
  res.status(201).json({
    ...project,
    coordX: coords.coordX,
    coordY: coords.coordY,
    managerStaffId: managerStaff?.id || null,
    managerStaff,
  });
});

router.post('/projects/:id/prints', async (req, res) => {
  const projectId = String(req.params.id);
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project) return res.status(404).json({ message: 'Projet introuvable' });
  const title = String(req.body?.title || '').trim().slice(0, 180) || 'Impression';
  await audit(req, 'impression', 'Project', project.id, title);
  res.json({ ok: true });
});

router.get('/projects/:id/history', async (req, res) => {
  const projectId = String(req.params.id);
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: 'Project', entityId: projectId },
        { details: { contains: projectId } },
      ],
    },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  res.json(logs);
});

router.get('/projects/:id/sales', async (req, res) => {
  const projectId = String(req.params.id);
  const sales = await prisma.sale.findMany({
    where: { property: { projectId } },
    include: {
      client: { select: { id: true, reference: true, firstName: true, lastName: true } },
      property: { select: { id: true, reference: true, name: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
  res.json(await attachCoClients('Sale', sales));
});

router.get('/projects/:id/rentals', async (req, res) => {
  const projectId = String(req.params.id);
  const rentals = await prisma.rental.findMany({
    where: {
      property: {
        OR: [
          { projectId },
          { floor: { lot: { bloc: { tranche: { projectId } } } } },
        ],
      },
    },
    include: {
      client: { select: { id: true, reference: true, firstName: true, lastName: true } },
      property: { select: { id: true, reference: true, name: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
  res.json(await attachCoClients('Rental', rentals));
});

router.get('/projects/:id/documents', async (req, res) => {
  const projectId = String(req.params.id);
  const [docs, project] = await Promise.all([
    prisma.document.findMany({
      where: {
        OR: [
          { entityType: { in: entityTypeVariants('Project') }, entityId: projectId },
          { property: { projectId } },
        ],
      },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.project.findUnique({
      where: { id: projectId },
      select: { docChecklist: true },
    }),
  ]);
  res.json({ documents: docs, docChecklist: project?.docChecklist || null });
});

router.put('/projects/:id/doc-checklist', async (req, res) => {
  const projectId = String(req.params.id);
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project) return res.status(404).json({ message: 'Projet introuvable' });

  const customRaw = Array.isArray(req.body?.custom) ? req.body.custom : [];
  const labelsRaw = req.body?.labels && typeof req.body.labels === 'object' ? req.body.labels : {};
  const custom = customRaw
    .filter((item: { key?: unknown; label?: unknown }) =>
      typeof item?.key === 'string' && typeof item?.label === 'string' && String(item.label).trim())
    .map((item: { key: string; label: string; required?: boolean }) => ({
      key: String(item.key).slice(0, 80),
      label: String(item.label).trim().slice(0, 180),
      required: item.required === true,
    }));
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(labelsRaw as Record<string, unknown>)) {
    if (typeof value === 'string' && value.trim()) labels[key] = value.trim().slice(0, 180);
  }
  const docChecklist = JSON.stringify({ custom, labels });
  const updated = await prisma.project.update({
    where: { id: projectId },
    data: { docChecklist },
    select: { id: true, docChecklist: true },
  });
  await audit(req, 'modification', 'Project', projectId, 'Checklist documents projet');
  res.json(updated);
});

function bySavedOrder<T extends { id: string; name?: string | null }>(rows: T[], orders: Map<string, number>) {
  if (!rows.some((row) => (orders.get(row.id) || 0) > 0)) return rows;
  return [...rows].sort((a, b) => (
    (orders.get(a.id) || 0) - (orders.get(b.id) || 0)
    || String(a.name || '').localeCompare(String(b.name || ''), 'fr')
  ));
}

async function loadSortMap(table: 'Tranche' | 'Bloc' | 'Lot' | 'Floor', ids: string[]) {
  const orders = new Map<string, number>();
  if (!ids.length) return orders;
  const rows = await prisma.$queryRawUnsafe<Array<{ id: string; sortOrder: number | null }>>(
    `SELECT id, sortOrder FROM ${table} WHERE id IN (${ids.map(() => '?').join(',')})`,
    ...ids,
  );
  for (const row of rows) orders.set(row.id, Number(row.sortOrder || 0));
  return orders;
}

async function applyStructureOrder(project: {
  tranches: Array<{
    id: string;
    name: string;
    blocs: Array<{
      id: string;
      name: string;
      lots: Array<{ id: string; name: string; floors: Array<{ id: string; name: string }> }>;
    }>;
  }>;
}) {
  const trancheIds = project.tranches.map((row) => row.id);
  const blocIds = project.tranches.flatMap((row) => row.blocs.map((bloc) => bloc.id));
  const lotIds = project.tranches.flatMap((row) => row.blocs.flatMap((bloc) => bloc.lots.map((lot) => lot.id)));
  const floorIds = project.tranches.flatMap((row) => row.blocs.flatMap((bloc) => bloc.lots.flatMap((lot) => lot.floors.map((floor) => floor.id))));
  const [tranches, blocs, lots, floors] = await Promise.all([
    loadSortMap('Tranche', trancheIds),
    loadSortMap('Bloc', blocIds),
    loadSortMap('Lot', lotIds),
    loadSortMap('Floor', floorIds),
  ]);
  project.tranches = bySavedOrder(project.tranches, tranches).map((tranche) => ({
    ...tranche,
    blocs: bySavedOrder(tranche.blocs, blocs).map((bloc) => ({
      ...bloc,
      lots: bySavedOrder(bloc.lots, lots).map((lot) => ({
        ...lot,
        floors: bySavedOrder(lot.floors, floors),
      })),
    })),
  }));
}

router.put('/projects/:id/structure/order', async (req, res) => {
  const projectId = String(req.params.id);
  const kind = String(req.body.kind || '');
  const parentId = String(req.body.parentId || '');
  const ids: string[] = Array.isArray(req.body.ids) ? req.body.ids.map((id: unknown) => String(id)) : [];
  const spec = {
    tranche: { table: 'Tranche', column: 'projectId' },
    bloc: { table: 'Bloc', column: 'trancheId' },
    lot: { table: 'Lot', column: 'blocId' },
    floor: { table: 'Floor', column: 'lotId' },
  }[kind];
  if (!spec || !parentId || !ids.length) return res.status(400).json({ message: 'Ordre invalide' });
  if (kind === 'tranche' && parentId !== projectId) return res.status(400).json({ message: 'Ordre invalide' });
  if (kind === 'bloc') {
    const tranche = await prisma.tranche.findFirst({ where: { id: parentId, projectId } });
    if (!tranche) return res.status(404).json({ message: 'Tranche introuvable' });
  }
  if (kind === 'lot') {
    const bloc = await prisma.bloc.findFirst({ where: { id: parentId, tranche: { projectId } } });
    if (!bloc) return res.status(404).json({ message: 'Bloc introuvable' });
  }
  if (kind === 'floor') {
    const lot = await prisma.lot.findFirst({ where: { id: parentId, bloc: { tranche: { projectId } } } });
    if (!lot) return res.status(404).json({ message: 'Lot introuvable' });
  }
  const rows = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT id FROM ${spec.table} WHERE ${spec.column} = ?`,
    parentId,
  );
  const allowed = new Set(rows.map((row) => row.id));
  const ordered = ids.filter((id) => allowed.has(id));
  for (const row of rows) {
    if (!ordered.includes(row.id)) ordered.push(row.id);
  }
  for (let i = 0; i < ordered.length; i++) {
    await prisma.$executeRawUnsafe(
      `UPDATE ${spec.table} SET sortOrder = ? WHERE id = ?`,
      i + 1,
      ordered[i],
    );
  }
  res.json({ ok: true });
});

router.get('/projects/:id/tree', async (req, res) => {
  const project = await prisma.project.findUnique({
    where: { id: req.params.id },
    include: {
      location: true,
      client: { select: { id: true, firstName: true, lastName: true, reference: true, email: true, phone1: true, phone2: true, identityNumber: true, address: true } },
      images: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
      chantiers: {
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          status: true,
          progressPct: true,
          address: true,
          managerName: true,
          _count: { select: { purchases: true, assignments: true, enginAssignments: true } },
        },
      },
      properties: {
        orderBy: { name: 'asc' },
        select: PROPERTY_LIST_SELECT,
      },
      tranches: {
        orderBy: { name: 'asc' },
        include: {
          blocs: {
            orderBy: { name: 'asc' },
            include: {
              lots: {
                orderBy: { name: 'asc' },
                include: { floors: {
                  orderBy: { name: 'asc' },
                  include: {
                    _count: { select: { properties: true } },
                    properties: {
                      orderBy: { name: 'asc' },
                      select: PROPERTY_LIST_SELECT,
                    },
                  },
                } },
              },
            },
          },
        },
      },
    },
  });
  if (!project) return res.status(404).json({ message: 'Projet introuvable' });
  const propertyIds = [
    ...(project.properties || []).map((p) => p.id),
    ...project.tranches.flatMap((tr) =>
      tr.blocs.flatMap((b) =>
        b.lots.flatMap((l) => l.floors.flatMap((f) => (f.properties || []).map((p) => p.id))),
      ),
    ),
  ];
  const types = await loadPropertyTypes(propertyIds);
  project.properties = withPropertyTypes(project.properties, types);
  for (const tr of project.tranches) {
    for (const b of tr.blocs) {
      for (const l of b.lots) {
        for (const f of l.floors) {
          f.properties = withPropertyTypes(f.properties || [], types);
        }
      }
    }
  }
  await applyStructureOrder(project);
  await attachLevelMeta(project);
  await attachPlaceCoords('Project', [project]);
  if (project.location) await attachPlaceCoords('Location', [project.location]);
  await attachPlaceCoords('Chantier', project.chantiers || []);
  await attachPlaceCoords('Property', project.properties || []);
  res.json(project);
});

router.get('/projects/:id', async (req, res) => {
  const project = await prisma.project.findUnique({
    where: { id: req.params.id },
    include: {
      location: true,
      client: { select: { id: true, firstName: true, lastName: true, reference: true, email: true, phone1: true, phone2: true, identityNumber: true, address: true } },
      images: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
      _count: { select: { properties: true, tranches: true, images: true, chantiers: true } },
      properties: {
        select: { id: true, status: true, price: true },
      },
    },
  });
  if (!project) return res.status(404).json({ message: 'Projet introuvable' });

  const byStatus: Record<string, number> = {};
  let totalValue = 0;
  for (const p of project.properties) {
    byStatus[p.status] = (byStatus[p.status] || 0) + 1;
    totalValue += Number(p.price || 0);
  }

  const { properties, ...rest } = project;
  await attachPlaceCoords('Project', [rest]);
  if (rest.location) await attachPlaceCoords('Location', [rest.location]);
  const [withManager] = await attachProjectManagers([rest]);
  res.json({
    ...withManager,
    summary: {
      biens: properties.length,
      byStatus,
      totalValue,
      tranches: project._count.tranches,
    },
  });
});

router.put('/projects/:id', async (req, res) => {
  const ownershipType = req.body.ownershipType !== undefined
    ? normalizeProjectOwnershipType(req.body.ownershipType)
    : undefined;
  const clientId = ownershipType === 'personnel'
    ? null
    : req.body.clientId === '' ? null : req.body.clientId;
  const coords = ('coordX' in req.body || 'coordY' in req.body) ? readCoordPair(req.body) : null;
  if (coords?.error) return res.status(400).json({ message: coords.error });
  const project = await prisma.project.update({
    where: { id: req.params.id },
    data: {
      name: req.body.name,
      ownershipType,
      clientId,
      city: req.body.city,
      address: req.body.address || null,
      description: req.body.description,
      remark: req.body.remark || null,
      status: req.body.status,
      locationId: req.body.locationId === '' ? null : req.body.locationId,
    },
  });
  if (coords) await savePlaceCoords('Project', project.id, coords.coordX, coords.coordY);
  let managerStaff: { id: string; firstName: string; lastName: string; jobTitle: string | null } | null | undefined;
  if ('managerStaffId' in req.body) {
    try {
      managerStaff = await saveProjectManager(project.id, req.body.managerStaffId);
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status) return res.status(status).json({ message: err instanceof Error ? err.message : 'Chef de chantier invalide' });
      throw err;
    }
  }
  await audit(req, 'modification', 'Project', project.id, project.name);
  const [withManager] = await attachProjectManagers([project]);
  res.json({
    ...withManager,
    ...(managerStaff !== undefined ? { managerStaff } : {}),
    ...(coords ? { coordX: coords.coordX, coordY: coords.coordY } : {}),
  });
});

router.delete('/projects/:id', async (req, res) => {
  const id = req.params.id;
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de suppression obligatoire' });

  const count = await prisma.property.count({ where: { projectId: id } });
  if (count > 0) {
    return res.status(400).json({
      message: `Projet lié à ${count} bien(s) — suppression impossible (RG-PRJ-001)`,
    });
  }

  const tranches = await prisma.tranche.findMany({ where: { projectId: id }, select: { id: true } });
  for (const t of tranches) {
    const blocs = await prisma.bloc.findMany({ where: { trancheId: t.id }, select: { id: true } });
    for (const b of blocs) {
      const lots = await prisma.lot.findMany({ where: { blocId: b.id }, select: { id: true } });
      for (const l of lots) {
        await prisma.floor.deleteMany({ where: { lotId: l.id } });
      }
      await prisma.lot.deleteMany({ where: { blocId: b.id } });
    }
    await prisma.bloc.deleteMany({ where: { trancheId: t.id } });
  }
  await prisma.tranche.deleteMany({ where: { projectId: id } });
  await prisma.project.delete({ where: { id } });
  await audit(req, 'suppression', 'Project', id, motif);
  res.json({ ok: true });
});

router.post('/projects/:id/photo', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'Fichier requis' });
  const ext = path.extname(req.file.originalname).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp', '.pdf'].includes(ext)) {
    return res.status(400).json({ message: 'Format : JPG, PNG, WebP ou PDF' });
  }
  const photo = `/uploads/${req.file.filename}`;
  const projectId = String(req.params.id);
  const count = await prisma.projectImage.count({ where: { projectId } });
  await prisma.projectImage.create({
    data: { projectId, path: photo, sortOrder: count },
  });
  const project = await prisma.project.update({
    where: { id: projectId },
    data: { photo },
  });
  await audit(req, 'photo', 'Project', project.id, project.name);
  res.json(project);
});

router.get('/projects/:id/images', async (req, res) => {
  const projectId = String(req.params.id);
  const images = await prisma.projectImage.findMany({
    where: { projectId },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  });
  res.json(images);
});

router.post('/projects/:id/images', upload.array('files', 30), async (req, res) => {
  const files = req.files as Express.Multer.File[] | undefined;
  if (!files?.length) return res.status(400).json({ message: 'Fichier(s) requis' });
  const projectId = String(req.params.id);
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, photo: true } });
  if (!project) return res.status(404).json({ message: 'Projet introuvable' });

  const count = await prisma.projectImage.count({ where: { projectId } });
  const created: { id: string; path: string }[] = [];
  let order = count;

  for (const file of files) {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!IMAGE_EXT.includes(ext)) continue;
    const imagePath = `/uploads/${file.filename}`;
    const img = await prisma.projectImage.create({
      data: { projectId, path: imagePath, sortOrder: order },
    });
    created.push({ id: img.id, path: img.path });
    order++;
  }

  if (!created.length) {
    return res.status(400).json({ message: 'Format image : JPG, PNG ou WebP' });
  }

  if (!project.photo) {
    await prisma.project.update({ where: { id: projectId }, data: { photo: created[0].path } });
  }

  await audit(req, 'images', 'Project', projectId, `${created.length} image(s)`);
  res.status(201).json({ created });
});

router.post('/projects/:id/images/:imageId/cover', async (req, res) => {
  const projectId = String(req.params.id);
  const imageId = String(req.params.imageId);
  const img = await prisma.projectImage.findFirst({ where: { id: imageId, projectId } });
  if (!img) return res.status(404).json({ message: 'Image introuvable' });
  const project = await prisma.project.update({
    where: { id: projectId },
    data: { photo: img.path },
  });
  res.json(project);
});

router.delete('/projects/:id/images/:imageId', async (req, res) => {
  const projectId = String(req.params.id);
  const imageId = String(req.params.imageId);
  const img = await prisma.projectImage.findFirst({ where: { id: imageId, projectId } });
  if (!img) return res.status(404).json({ message: 'Image introuvable' });

  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { photo: true } });
  await prisma.projectImage.delete({ where: { id: imageId } });

  if (project?.photo === img.path) {
    const next = await prisma.projectImage.findFirst({
      where: { projectId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    await prisma.project.update({
      where: { id: projectId },
      data: { photo: next?.path ?? null },
    });
  }

  await audit(req, 'suppression_image', 'Project', projectId, imageId);
  res.json({ ok: true });
});

/** Caractéristiques déclarées sur la tranche (sans créer les blocs ni les biens). */
function optionalCount(value: unknown) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}

function optionalMeasure(value: unknown) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

function trancheData(body: { name?: unknown; blocCount?: unknown; floorCount?: unknown; apartmentCount?: unknown; surface?: unknown; maxHeight?: unknown; remark?: unknown }) {
  return {
    name: String(body.name || '').trim(),
    blocCount: optionalCount(body.blocCount),
    floorCount: optionalCount(body.floorCount),
    apartmentCount: optionalCount(body.apartmentCount),
    surface: optionalMeasure(body.surface),
    maxHeight: optionalMeasure(body.maxHeight),
    remark: String(body.remark || '').trim() || null,
  };
}

/** Nom, surface, hauteur et remarque — mêmes champs que la tranche, sans les compteurs. */
function levelMeta(body: { name?: unknown; surface?: unknown; maxHeight?: unknown; remark?: unknown }) {
  return {
    name: String(body.name || '').trim(),
    surface: optionalMeasure(body.surface),
    maxHeight: optionalMeasure(body.maxHeight),
    remark: String(body.remark || '').trim() || null,
  };
}

let levelMetaReady = false;

async function ensureLevelMetaColumns() {
  if (levelMetaReady) return;
  for (const table of ['Bloc', 'Lot', 'Floor']) {
    for (const column of ['surface REAL', 'maxHeight REAL', 'remark TEXT']) {
      try {
        await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ADD COLUMN ${column}`);
      } catch {
        /* colonne déjà présente */
      }
    }
  }
  levelMetaReady = true;
}

async function saveLevelMeta(
  table: 'Bloc' | 'Lot' | 'Floor',
  id: string,
  meta: { surface: number | null; maxHeight: number | null; remark: string | null },
) {
  await ensureLevelMetaColumns();
  await prisma.$executeRawUnsafe(
    `UPDATE "${table}" SET surface = ?, maxHeight = ?, remark = ? WHERE id = ?`,
    meta.surface,
    meta.maxHeight,
    meta.remark,
    id,
  );
}

async function readLevelMeta(table: 'Bloc' | 'Lot' | 'Floor', ids: string[]) {
  const empty = new Map<string, { surface: number | null; maxHeight: number | null; remark: string | null }>();
  if (!ids.length) return empty;
  await ensureLevelMetaColumns();
  const marks = ids.map(() => '?').join(',');
  const rows = await prisma.$queryRawUnsafe<Array<{ id: string; surface: number | null; maxHeight: number | null; remark: string | null }>>(
    `SELECT id, surface, maxHeight, remark FROM "${table}" WHERE id IN (${marks})`,
    ...ids,
  );
  return new Map(rows.map((row) => [row.id, { surface: row.surface, maxHeight: row.maxHeight, remark: row.remark }]));
}

async function attachLevelMeta(project: {
  tranches: Array<{
    blocs: Array<{
      id: string;
      lots: Array<{
        id: string;
        floors: Array<{ id: string }>;
      }>;
    }>;
  }>;
}) {
  const blocIds = project.tranches.flatMap((row) => row.blocs.map((bloc) => bloc.id));
  const lotIds = project.tranches.flatMap((row) => row.blocs.flatMap((bloc) => bloc.lots.map((lot) => lot.id)));
  const floorIds = project.tranches.flatMap((row) => row.blocs.flatMap((bloc) => bloc.lots.flatMap((lot) => lot.floors.map((floor) => floor.id))));
  const [blocs, lots, floors] = await Promise.all([
    readLevelMeta('Bloc', blocIds),
    readLevelMeta('Lot', lotIds),
    readLevelMeta('Floor', floorIds),
  ]);
  const blank = { surface: null, maxHeight: null, remark: null };
  for (const tranche of project.tranches) {
    for (const bloc of tranche.blocs) {
      Object.assign(bloc, blocs.get(bloc.id) || blank);
      for (const lot of bloc.lots) {
        Object.assign(lot, lots.get(lot.id) || blank);
        for (const floor of lot.floors) {
          Object.assign(floor, floors.get(floor.id) || blank);
        }
      }
    }
  }
}

router.post('/projects/:id/tranches', async (req, res) => {
  const data = trancheData(req.body);
  if (!data.name) return res.status(400).json({ message: 'Le nom de la tranche est obligatoire' });
  const tranche = await prisma.tranche.create({
    data: { ...data, projectId: String(req.params.id) },
  });
  await audit(req, 'création', 'Tranche', tranche.id, tranche.name);
  res.status(201).json(tranche);
});

router.put('/tranches/:id', async (req, res) => {
  const data = trancheData(req.body);
  if (!data.name) return res.status(400).json({ message: 'Le nom de la tranche est obligatoire' });
  const tranche = await prisma.tranche.update({
    where: { id: req.params.id },
    data,
  });
  res.json(tranche);
});

router.delete('/tranches/:id', async (req, res) => {
  const id = req.params.id;
  const linked = await prisma.property.count({
    where: { floor: { lot: { bloc: { trancheId: id } } } },
  });
  if (linked > 0) {
    return res.status(400).json({ message: 'Tranche liée à des biens — suppression impossible' });
  }
  const blocs = await prisma.bloc.findMany({ where: { trancheId: id }, select: { id: true } });
  for (const b of blocs) {
    const lots = await prisma.lot.findMany({ where: { blocId: b.id }, select: { id: true } });
    for (const l of lots) {
      await prisma.floor.deleteMany({ where: { lotId: l.id } });
    }
    await prisma.lot.deleteMany({ where: { blocId: b.id } });
  }
  await prisma.bloc.deleteMany({ where: { trancheId: id } });
  await prisma.tranche.delete({ where: { id } });
  res.json({ ok: true });
});

router.post('/tranches/:id/blocs', async (req, res) => {
  const data = levelMeta(req.body);
  if (!data.name) return res.status(400).json({ message: 'Le nom du bloc est obligatoire' });
  const bloc = await prisma.bloc.create({
    data: { name: data.name, trancheId: req.params.id },
  });
  await saveLevelMeta('Bloc', bloc.id, data);
  res.status(201).json({ ...bloc, surface: data.surface, maxHeight: data.maxHeight, remark: data.remark });
});

router.put('/blocs/:id', async (req, res) => {
  const data = levelMeta(req.body);
  if (!data.name) return res.status(400).json({ message: 'Le nom du bloc est obligatoire' });
  const bloc = await prisma.bloc.update({
    where: { id: req.params.id },
    data: { name: data.name },
  });
  await saveLevelMeta('Bloc', bloc.id, data);
  res.json({ ...bloc, surface: data.surface, maxHeight: data.maxHeight, remark: data.remark });
});

router.delete('/blocs/:id', async (req, res) => {
  const id = req.params.id;
  const linked = await prisma.property.count({
    where: { floor: { lot: { blocId: id } } },
  });
  if (linked > 0) {
    return res.status(400).json({ message: 'Bloc lié à des biens — suppression impossible' });
  }
  const lots = await prisma.lot.findMany({ where: { blocId: id }, select: { id: true } });
  for (const l of lots) {
    await prisma.floor.deleteMany({ where: { lotId: l.id } });
  }
  await prisma.lot.deleteMany({ where: { blocId: id } });
  await prisma.bloc.delete({ where: { id } });
  res.json({ ok: true });
});

router.post('/blocs/:id/lots', async (req, res) => {
  const data = levelMeta(req.body);
  if (!data.name) return res.status(400).json({ message: 'Le nom du lot est obligatoire' });
  const lot = await prisma.lot.create({
    data: { name: data.name, blocId: req.params.id },
  });
  await saveLevelMeta('Lot', lot.id, data);
  res.status(201).json({ ...lot, surface: data.surface, maxHeight: data.maxHeight, remark: data.remark });
});

router.put('/lots/:id', async (req, res) => {
  const data = levelMeta(req.body);
  if (!data.name) return res.status(400).json({ message: 'Le nom du lot est obligatoire' });
  const lot = await prisma.lot.update({
    where: { id: req.params.id },
    data: { name: data.name },
  });
  await saveLevelMeta('Lot', lot.id, data);
  res.json({ ...lot, surface: data.surface, maxHeight: data.maxHeight, remark: data.remark });
});

router.delete('/lots/:id', async (req, res) => {
  const id = req.params.id;
  const linked = await prisma.property.count({ where: { floor: { lotId: id } } });
  if (linked > 0) {
    return res.status(400).json({ message: 'Lot lié à des biens — suppression impossible' });
  }
  await prisma.floor.deleteMany({ where: { lotId: id } });
  await prisma.lot.delete({ where: { id } });
  res.json({ ok: true });
});

router.post('/lots/:id/floors', async (req, res) => {
  const data = levelMeta(req.body);
  if (!data.name) return res.status(400).json({ message: "Le nom de l'étage est obligatoire" });
  const floor = await prisma.floor.create({
    data: { name: data.name, lotId: req.params.id },
  });
  await saveLevelMeta('Floor', floor.id, data);
  res.status(201).json({ ...floor, surface: data.surface, maxHeight: data.maxHeight, remark: data.remark });
});

router.put('/floors/:id', async (req, res) => {
  const data = levelMeta(req.body);
  if (!data.name) return res.status(400).json({ message: "Le nom de l'étage est obligatoire" });
  const floor = await prisma.floor.update({
    where: { id: req.params.id },
    data: { name: data.name },
  });
  await saveLevelMeta('Floor', floor.id, data);
  res.json({ ...floor, surface: data.surface, maxHeight: data.maxHeight, remark: data.remark });
});

router.delete('/floors/:id', async (req, res) => {
  const id = req.params.id;
  const linked = await prisma.property.count({ where: { floorId: id } });
  if (linked > 0) {
    return res.status(400).json({ message: 'Étage lié à des biens — suppression impossible' });
  }
  await prisma.floor.delete({ where: { id } });
  res.json({ ok: true });
});

// --- Biens ---
router.get('/properties/export/csv', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '');
  const projectId = String(req.query.projectId || '');
  const where = buildPropertyWhere(q, status, projectId);
  const properties = await prisma.property.findMany({
    where,
    include: { project: true, floor: { include: { lot: { include: { bloc: { include: { tranche: true } } } } } } },
    orderBy: { createdAt: 'desc' },
    take: 5000,
  });
  const header = 'Référence;Nom;Projet;Hiérarchie;Ville;Statut;Surface;Pièces;Prix;Titre foncier';
  const rows = properties.map(
    (p) =>
      `${p.reference};${p.name};${p.project?.name || ''};${hierarchyLabel(p.floor)};${p.city || ''};${p.status};${p.surface ?? ''};${p.rooms ?? ''};${p.price ?? ''};${p.titleNumber || ''}`
  );
  const csv = [header, ...rows].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=biens-gic.csv');
  res.send('\uFEFF' + csv);
});

router.get('/properties/export/xlsx', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '');
  const projectId = String(req.query.projectId || '');
  const where = buildPropertyWhere(q, status, projectId);
  const properties = await prisma.property.findMany({
    where,
    include: { project: true, floor: { include: { lot: { include: { bloc: { include: { tranche: true } } } } } } },
    orderBy: { createdAt: 'desc' },
    take: 5000,
  });
  sendExcel(
    res,
    'biens-gic.xlsx',
    'Biens',
    properties.map((p) => ({
      Référence: p.reference,
      Nom: p.name,
      Projet: p.project?.name || '',
      Hiérarchie: hierarchyLabel(p.floor),
      Ville: p.city || '',
      Statut: p.status,
      Surface: p.surface ?? '',
      Pièces: p.rooms ?? '',
      Prix: p.price ?? '',
      'Titre foncier': p.titleNumber || '',
    })),
  );
});

router.get('/properties/stats', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '');
  const projectId = String(req.query.projectId || '');
  const where = buildPropertyWhere(q, status, projectId);

  const [total, disponibles, reserves, vendus, loues, indisponibles, valeur] = await Promise.all([
    prisma.property.count({ where }),
    prisma.property.count({ where: { ...where, status: 'disponible' } }),
    prisma.property.count({ where: { ...where, status: 'réservé' } }),
    prisma.property.count({ where: { ...where, status: 'vendu' } }),
    prisma.property.count({ where: { ...where, status: 'loué' } }),
    prisma.property.count({ where: { ...where, status: 'indisponible' } }),
    prisma.property.aggregate({
      _sum: { price: true },
      where: { AND: [where, { status: { in: ['disponible', 'réservé'] } }] },
    }),
  ]);
  res.json({
    total,
    disponibles,
    reserves,
    vendus,
    loues,
    indisponibles,
    valeurPatrimoine: valeur._sum.price || 0,
  });
});

router.get('/properties', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '');
  const projectId = String(req.query.projectId || '');
  const sort = String(req.query.sort || 'createdAt');
  const order = req.query.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(500, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const orderBy =
    sort === 'name'
      ? { name: order as 'asc' | 'desc' }
      : sort === 'reference'
        ? { reference: order as 'asc' | 'desc' }
        : sort === 'price'
          ? { price: order as 'asc' | 'desc' }
          : { createdAt: order as 'asc' | 'desc' };

  const where = buildPropertyWhere(q, status, projectId);
  const [items, total] = await Promise.all([
    prisma.property.findMany({
      where,
      include: {
        project: true,
        floor: { include: { lot: { include: { bloc: { include: { tranche: true } } } } } },
        sales: {
          where: { status: { not: 'résiliée' } },
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: {
            client: { select: { id: true, firstName: true, lastName: true, reference: true, phone1: true, phone2: true, email: true, identityNumber: true, address: true } },
          },
        },
        rentals: {
          where: { status: { not: 'résiliée' } },
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: {
            client: { select: { id: true, firstName: true, lastName: true, reference: true, phone1: true, phone2: true, email: true, identityNumber: true, address: true } },
          },
        },
      },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.property.count({ where }),
  ]);
  const types = await loadPropertyTypes(items.map((p) => p.id));
  const withParties = await decoratePropertyParties(items);
  const typed = withPropertyTypes(withParties, types);
  await attachPlaceCoords('Property', typed);
  res.json({ items: typed, total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

router.get('/properties/:id/history', async (req, res) => {
  const propertyId = String(req.params.id);
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: 'Property', entityId: propertyId },
        { details: { contains: propertyId } },
      ],
    },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(logs);
});

router.get('/properties/:id', async (req, res) => {
  const property = await prisma.property.findUnique({
    where: { id: req.params.id },
    include: {
      project: true,
      floor: { include: { lot: { include: { bloc: { include: { tranche: true } } } } } },
      sales: { include: { client: true, payments: true } },
      rentals: { include: { client: true, payments: true } },
      documents: true,
    },
  });
  if (!property) return res.status(404).json({ message: 'Bien introuvable' });
  const types = await loadPropertyTypes([property.id]);
  const type = types.get(property.id) || propertyDealType((property as { type?: string }).type, property.status);
  const deal = type === 'location' ? 'location' as const : 'vente' as const;
  const [withParties] = await decoratePropertyParties([property]);
  await attachPlaceCoords('Property', [withParties]);
  res.json({ ...withParties, type, status: occupancyForDeal(deal, property.status) });
});

async function ensurePropertyContract(
  property: { id: string; price: number | null; paymentPlan?: string | null },
  deal: 'vente' | 'location',
  status: string,
  clientId: string,
) {
  if (deal === 'vente' && status === 'vendu') {
    const active = await prisma.sale.findFirst({
      where: { propertyId: property.id, status: { notIn: ['annulée', 'résiliée'] } },
    });
    if (active || !clientId) return;
    const price = Number(property.price || 0);
    const reference = await nextReference('VNT');
    await prisma.sale.create({
      data: {
        reference,
        clientId,
        propertyId: property.id,
        salePrice: price,
        netPrice: price,
        totalPaid: 0,
        remaining: price,
        paymentPlan: property.paymentPlan === 'echeancier' ? 'echeancier' : 'avance',
        status: 'en_cours',
        contractDate: new Date(),
      },
    });
    await prisma.client.update({
      where: { id: clientId },
      data: { isBuyer: true, isProspect: false },
    });
    return;
  }
  if (deal === 'location' && status === 'loué') {
    const active = await prisma.rental.findFirst({
      where: { propertyId: property.id, status: { notIn: ['terminée'] } },
    });
    if (active || !clientId) return;
    const rent = Number(property.price || 0);
    const reference = await nextReference('LOC');
    const startDate = new Date();
    await prisma.rental.create({
      data: {
        reference,
        clientId,
        propertyId: property.id,
        monthlyRent: rent,
        remaining: rent,
        status: 'active',
        contractDate: startDate,
        startDate,
      },
    });
    await prisma.client.update({
      where: { id: clientId },
      data: { isTenant: true, isProspect: false },
    });
  }
}

router.post('/properties', async (req, res) => {
  const reference = await nextReference('BIEN');
  const deal = propertyDealType(req.body.type, req.body.status);
  const clientId = String(req.body.clientId || '').trim();
  const body = { ...req.body };
  delete body.type;
  delete body.clientId;
  body.status = occupancyForDeal(deal, body.status || 'disponible');
  body.paymentPlan = deal === 'vente' && body.paymentPlan === 'echeancier' ? 'echeancier' : 'avance';
  body.condition = body.condition === 'seconde_main' ? 'seconde_main' : body.condition === 'neuf' ? 'neuf' : null;
  const needsContract = (deal === 'vente' && body.status === 'vendu') || (deal === 'location' && body.status === 'loué');
  if (needsContract && !clientId) {
    return res.status(400).json({ message: 'Choisissez un client pour générer la référence du contrat' });
  }
  const projectId = await resolvePropertyProjectId(body.projectId, body.floorId);
  const duplicateName = await duplicateDesignationMessage(body.name, projectId);
  if (duplicateName) return res.status(400).json({ message: duplicateName });
  const duplicateTitle = await duplicateTitleMessage(body.titleNumber);
  if (duplicateTitle) return res.status(400).json({ message: duplicateTitle });
  if (!String(body.floorId || '').trim()) {
    return res.status(400).json({ message: 'La hiérarchie est obligatoire' });
  }
  const coords = readCoordPair(body);
  if (coords.error) return res.status(400).json({ message: coords.error });
  delete body.coordX;
  delete body.coordY;
  const property = await prisma.property.create({
    data: {
      ...body,
      reference,
      price: req.body.price ? Number(req.body.price) : null,
      surface: req.body.surface ? Number(req.body.surface) : null,
      rooms: req.body.rooms ? Number(req.body.rooms) : null,
      projectId: req.body.projectId || null,
      floorId: req.body.floorId || null,
    },
  });
  await persistPropertyType(property.id, deal);
  await ensurePropertyContract(property, deal, body.status, clientId);
  await savePlaceCoords('Property', property.id, coords.coordX, coords.coordY);
  await audit(req, 'création', 'Property', property.id, reference);
  res.status(201).json({ ...property, type: deal, coordX: coords.coordX, coordY: coords.coordY });
});

async function propertyHasOpenDeal(propertyId: string) {
  const [openSale, openRental] = await Promise.all([
    prisma.sale.findFirst({
      where: { propertyId, status: { notIn: ['annulée', 'résiliée'] } },
      select: { id: true },
    }),
    prisma.rental.findFirst({
      where: { propertyId, status: { notIn: ['terminée'] } },
      select: { id: true },
    }),
  ]);
  return Boolean(openSale || openRental);
}

router.put('/properties/:id', async (req, res) => {
  const coords = ('coordX' in req.body || 'coordY' in req.body) ? readCoordPair(req.body) : null;
  if (coords?.error) return res.status(400).json({ message: coords.error });
  const data = { ...req.body };
  delete data.coordX;
  delete data.coordY;
  const clientId = String(req.body.clientId || '').trim();
  delete data.reference;
  delete data.id;
  delete data.clientId;
  const existing = await prisma.property.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ message: 'Bien introuvable' });
  if (await propertyHasOpenDeal(existing.id)) {
    return res.status(400).json({ message: 'Bien engagé dans une vente ou une location — modification impossible.' });
  }
  const bodyKeys = Object.keys(req.body).filter((key) => key !== 'id' && key !== 'reference');
  if (bodyKeys.length === 1 && bodyKeys[0] === 'status') {
    const types = await loadPropertyTypes([existing.id]);
    const currentType = types.get(existing.id) || propertyDealType(undefined, existing.status);
    const deal = currentType === 'location' ? 'location' as const : 'vente' as const;
    const status = occupancyForDeal(deal, req.body.status);
    const property = await prisma.property.update({ where: { id: existing.id }, data: { status } });
    await attachPlaceCoords('Property', [property]);
    await audit(req, 'modification', 'Property', property.id, `${property.reference} — ${status}`);
    return res.json({ ...property, type: deal, status });
  }
  const types = await loadPropertyTypes([existing.id]);
  const currentType = types.get(existing.id) || propertyDealType(undefined, existing.status);
  const deal = data.type != null && data.type !== ''
    ? propertyDealType(data.type, data.status)
    : (currentType === 'location' ? 'location' : 'vente');
  delete data.type;
  if (deal === 'location' && currentType !== 'location') {
    const sale = await prisma.sale.findFirst({
      where: { propertyId: existing.id, status: { notIn: ['annulée', 'résiliée'] } },
      select: { status: true },
    });
    if (existing.status === 'vendu' || (sale && sale.status !== 'brouillon')) {
      return res.status(400).json({ message: 'Bien vendu — il ne peut pas être loué.' });
    }
  }
  if (data.status === 'indisponible') {
    data.status = deal === 'location' ? 'loué' : 'vendu';
  }
  data.status = occupancyForDeal(deal, data.status ?? existing.status);
  if (existing.status === 'vendu') {
    const sale = await prisma.sale.findFirst({
      where: { propertyId: existing.id, status: { notIn: ['annulée', 'résiliée'] } },
      select: { status: true },
    });
    if (sale && sale.status !== 'brouillon') {
      if (deal === 'location') {
        return res.status(400).json({ message: 'Bien vendu — il ne peut pas être loué.' });
      }
      data.status = 'vendu';
    }
  }
  if (data.paymentPlan != null || deal !== 'vente') {
    data.paymentPlan = deal === 'vente' && data.paymentPlan === 'echeancier' ? 'echeancier' : 'avance';
  }
  if ('condition' in data) {
    data.condition = data.condition === 'seconde_main' ? 'seconde_main' : data.condition === 'neuf' ? 'neuf' : null;
  }
  if (data.price != null) data.price = Number(data.price);
  if (data.surface != null) data.surface = Number(data.surface);
  if (data.rooms != null) data.rooms = Number(data.rooms);
  if (data.projectId === '') data.projectId = null;
  if (data.floorId === '') data.floorId = null;
  if ('floorId' in req.body && !String(data.floorId || '').trim()) {
    return res.status(400).json({ message: 'La hiérarchie est obligatoire' });
  }
  const needsContract = (deal === 'vente' && data.status === 'vendu') || (deal === 'location' && data.status === 'loué');
  if ('name' in data || 'projectId' in data || 'floorId' in data) {
    const nextProjectId = await resolvePropertyProjectId(
      'projectId' in data ? data.projectId : existing.projectId,
      'floorId' in data ? data.floorId : existing.floorId,
    );
    const duplicateName = await duplicateDesignationMessage(
      'name' in data ? data.name : existing.name,
      nextProjectId,
      existing.id,
    );
    if (duplicateName) return res.status(400).json({ message: duplicateName });
  }
  if ('titleNumber' in data) {
    const duplicateTitle = await duplicateTitleMessage(data.titleNumber, existing.id);
    if (duplicateTitle) return res.status(400).json({ message: duplicateTitle });
  }
  if (needsContract && !clientId) {
    const active = deal === 'vente'
      ? await prisma.sale.findFirst({ where: { propertyId: existing.id, status: { notIn: ['annulée', 'résiliée'] } } })
      : await prisma.rental.findFirst({ where: { propertyId: existing.id, status: { notIn: ['terminée'] } } });
    if (!active) {
      return res.status(400).json({ message: 'Choisissez un client pour générer la référence du contrat' });
    }
  }
  const property = await prisma.property.update({ where: { id: req.params.id }, data });
  if (coords) await savePlaceCoords('Property', property.id, coords.coordX, coords.coordY);
  if (deal) await persistPropertyType(property.id, deal);
  await ensurePropertyContract(property, deal, data.status, clientId);
  await audit(req, 'modification', 'Property', property.id, property.reference);
  res.json({ ...property, type: deal, status: occupancyForDeal(deal, property.status), ...(coords ? { coordX: coords.coordX, coordY: coords.coordY } : {}) });
});

router.post('/properties/:id/photo', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'Photo requise' });
  if (await propertyHasOpenDeal(String(req.params.id))) {
    return res.status(400).json({ message: 'Bien engagé dans une vente ou une location — modification impossible.' });
  }
  const ext = path.extname(req.file.originalname).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
    return res.status(400).json({ message: 'Format photo : JPG, PNG ou WebP' });
  }
  const photo = `/uploads/${req.file.filename}`;
  const propertyId = String(req.params.id);
  const property = await prisma.property.update({
    where: { id: propertyId },
    data: { photo },
  });
  await audit(req, 'photo', 'Property', property.id, property.reference);
  res.json(property);
});

router.delete('/properties/:id', async (req, res) => {
  const id = String(req.params.id);
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de suppression obligatoire' });

  const [activeSales, activeRentals] = await Promise.all([
    prisma.sale.count({ where: { propertyId: id, status: { notIn: ['annulée', 'résiliée'] } } }),
    prisma.rental.count({ where: { propertyId: id, status: 'active' } }),
  ]);
  if (activeSales > 0 || activeRentals > 0) {
    return res.status(400).json({
      message: `Bien lié à des transactions actives — suppression impossible (RG-BIEN-003)`,
    });
  }

  await prisma.property.delete({ where: { id } });
  await audit(req, 'suppression', 'Property', id, motif);
  res.json({ ok: true });
});

export default router;
