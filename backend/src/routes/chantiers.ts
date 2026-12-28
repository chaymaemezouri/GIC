import { Router } from 'express';
import path from 'path';
import { randomUUID } from 'crypto';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { audit } from '../lib/audit.js';
import { upload, uploadExcel } from '../lib/upload.js';
import {
  TASKS_REFERENCE,
  STANDARD_TRANCHE_LOTS,
  buildStandardLotPhases,
} from '../lib/tasks.js';
import { buildChantierOverview } from '../lib/chantierOverview.js';
import { chantierEnginCosts } from '../lib/enginCosts.js';
import { listChantierTranches, getChantierTrancheDetail } from '../lib/chantierTranches.js';
import { validateWorkProgressPhases } from '../lib/workProgressPhases.js';
import { nextReference } from '../lib/references.js';
import { attachSubcontractPaymentRefs, saveSubcontractPaymentReference } from '../lib/subcontractPaymentRef.js';
import { parseRib } from '../lib/rib.js';
import { parseCnss } from '../lib/cnss.js';
import { roundMoneyAmount, roundSalaryAmount } from '../lib/salaryAmount.js';
import {
  computeDailyPayroll,
  parseCalendarDate,
  settleDailyPayroll,
  legacyPartialNeedsReview,
  type PayrollCoverPayment,
  type PayrollDay,
} from '../lib/workforcePayroll.js';
import { overtimePay } from '../lib/overtime.js';
import { getWorkspaceId } from '../lib/workspace.js';
import { matchesLabel } from '../lib/searchText.js';
import { attachPlaceCoords, readCoordPair, savePlaceCoords } from '../lib/placeCoords.js';
import { sendExcel } from '../lib/exportExcel.js';
import {
  importWorkforceRows,
  parseCsvWorkforceRows,
  parseExcelWorkforceRows,
} from '../lib/importWorkforce.js';
import { workforceDocHtml } from '../lib/workforcePrint.js';
import { entityTypeVariants } from '../lib/documentEntity.js';
import { getOrCreateCompanySettings } from '../lib/companySettings.js';
import { assertBankAccount, inspectPayrollCashMovement, syncWorkforcePayrollMovement, writePayrollCashMovementTx } from '../lib/cashSync.js';
import { removeAutomaticMovement, removeWorkforceAdvanceMovement, syncSubcontractPaymentMovement, syncWorkforceAdvanceMovement } from '../lib/cashSync.js';
import { workforceScopeFilters } from '../lib/workforceScope.js';
import { assertUniqueCin, replyIfCinDuplicate } from '../lib/uniqueness.js';
import { requiredCinPhoneError } from '../lib/requiredContact.js';
import {
  findSessionConflict,
  normalizeTranche,
  resolveSessionForLine,
} from '../lib/pointageSessions.js';
import { createEntreprise, entrepriseMapByName } from '../lib/entreprises.js';
import crypto from 'crypto';

const router = Router();
const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp'];
router.use(requireAuth);
router.use(requirePermission);

router.get('/tasks/reference', async (_req, res) => {
  res.json(TASKS_REFERENCE);
});

router.get('/tasks/standard', async (_req, res) => {
  res.json(
    STANDARD_TRANCHE_LOTS.map((lot) => ({
      name: lot.name,
      phases: buildStandardLotPhases(lot),
    })),
  );
});

async function seedStandardTrancheProgress(chantierId: string, trancheName: string) {
  const existing = await prisma.workProgress.findMany({
    where: { chantierId, tranche: trancheName },
    select: { taskName: true },
  });
  const existingNames = new Set(existing.map((e) => e.taskName));
  const created = [];
  for (const lot of STANDARD_TRANCHE_LOTS) {
    if (existingNames.has(lot.name)) continue;
    const p = await prisma.workProgress.create({
      data: {
        chantierId,
        tranche: trancheName,
        taskName: lot.name,
        percent: 0,
        phases: buildStandardLotPhases(lot),
      },
    });
    created.push(p);
  }
  if (created.length) {
    const all = await prisma.workProgress.findMany({ where: { chantierId } });
    const avg = all.length ? all.reduce((s, row) => s + row.percent, 0) / all.length : 0;
    await prisma.chantier.update({ where: { id: chantierId }, data: { progressPct: avg } });
  }
  return created;
}

// --- Main-d'œuvre (avant /:id) ---
function buildWorkforceWhere(
  q: string,
  category: string,
  groupe: string,
  active: string,
  declared: string,
  chantierId: string,
  excludeCategory = '',
  salaryPeriod = '',
) {
  return {
    AND: [
      q
        ? {
            OR: [
              { firstName: { contains: q } },
              { lastName: { contains: q } },
              { cin: { contains: q } },
              { phone1: { contains: q } },
              { phone2: { contains: q } },
              { email: { contains: q } },
              { category: { contains: q } },
              { groupe: { contains: q } },
              { reference: { contains: q } },
              { address: { contains: q } },
              { contractType: { contains: q } },
              { cnssNumber: { contains: q } },
              { bankName: { contains: q } },
              { rib: { contains: q } },
              { assignments: { some: { chantier: { name: { contains: q } } } } },
              { assignments: { some: { functionRole: { contains: q } } } },
              { vehicleAssignments: { some: { engin: { matricule: { contains: q } } } } },
              { vehicleAssignments: { some: { engin: { brand: { contains: q } } } } },
              { vehicleAssignments: { some: { engin: { genre: { contains: q } } } } },
              { vehicleAssignments: { some: { engin: { designation: { contains: q } } } } },
              ...(matchesLabel(q, ['jour', 'journalier']) ? [{ salaryPeriod: 'jour' }] : []),
              ...(matchesLabel(q, ['mois', 'mensuel']) ? [{ salaryPeriod: 'mois' }] : []),
              ...(matchesLabel(q, ['declare', 'déclaré']) ? [{ declared: true }] : []),
              ...(matchesLabel(q, ['non declare', 'non déclaré']) ? [{ declared: false }] : []),
              ...(matchesLabel(q, ['actif']) ? [{ isActive: true }] : []),
              ...(matchesLabel(q, ['inactif']) ? [{ isActive: false }] : []),
            ],
          }
        : {},
      ...workforceScopeFilters(category, excludeCategory).AND,
      groupe ? { groupe } : {},
      active === 'true' ? { isActive: true } : active === 'false' ? { isActive: false } : {},
      declared === 'true' ? { declared: true } : declared === 'false' ? { declared: false } : {},
      chantierId ? { assignments: { some: { chantierId } } } : {},
      salaryPeriod === 'jour' || salaryPeriod === 'mois' ? { salaryPeriod } : {},
    ],
  };
}

router.get('/workforce/stats', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '');
  const excludeCategory = String(req.query.excludeCategory || '');
  const groupe = String(req.query.groupe || '');
  const active = String(req.query.active || '');
  const declared = String(req.query.declared || '');
  const chantierId = String(req.query.chantierId || '');
  const where = buildWorkforceWhere(q, category, groupe, active, declared, chantierId, excludeCategory);
  const scopeWhere = workforceScopeFilters(category, excludeCategory);

  const withoutRef = await prisma.workforce.findMany({ where: { reference: null }, select: { id: true } });
  for (const w of withoutRef) {
    await prisma.workforce.update({ where: { id: w.id }, data: { reference: await nextReference('MO') } });
  }

  const [total, actifs, declaredCount, assigned, avgSalary, categories, groupes] = await Promise.all([
    prisma.workforce.count({ where }),
    prisma.workforce.count({ where: { AND: [where, { isActive: true }] } }),
    prisma.workforce.count({ where: { AND: [where, { declared: true }] } }),
    prisma.workforce.count({ where: { AND: [where, { assignments: { some: {} } }] } }),
    prisma.workforce.aggregate({ where, _avg: { dailySalary: true } }),
    prisma.workforce.findMany({
      where: { ...scopeWhere, category: { not: null }, NOT: { category: '' } },
      select: { category: true },
      distinct: ['category'],
      take: 20,
    }),
    prisma.workforce.findMany({
      where: { ...scopeWhere, groupe: { not: null }, NOT: { groupe: '' } },
      select: { groupe: true },
      distinct: ['groupe'],
      take: 20,
    }),
  ]);
  res.json({
    total,
    actifs,
    inactifs: total - actifs,
    declared: declaredCount,
    assigned,
    avgSalary: Math.round(avgSalary._avg.dailySalary || 0),
    categories: categories.map((c) => c.category).filter(Boolean),
    groupes: groupes.map((g) => g.groupe).filter(Boolean),
  });
});

router.get('/workforce/export/csv', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '');
  const excludeCategory = String(req.query.excludeCategory || '');
  const groupe = String(req.query.groupe || '');
  const active = String(req.query.active || '');
  const declared = String(req.query.declared || '');
  const chantierId = String(req.query.chantierId || '');
  const where = buildWorkforceWhere(q, category, groupe, active, declared, chantierId, excludeCategory);

  const workers = await prisma.workforce.findMany({
    where,
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    include: { assignments: { include: { chantier: true }, take: 1 } },
  });
  const header = 'Référence;Prénom;Nom;CIN;Téléphone;Catégorie;Groupe;Contrat;Salaire/j;Déclaré CNSS;Actif;Chantier';
  const rows = workers.map((w) => {
    const ch = w.assignments[0]?.chantier?.name || '';
    return `${w.reference || ''};${w.firstName};${w.lastName};${w.cin || ''};${w.phone1 || ''};${w.category || ''};${w.groupe || ''};${w.contractType || ''};${w.dailySalary};${w.declared ? 'Oui' : 'Non'};${w.isActive ? 'Oui' : 'Non'};${ch}`;
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=main-oeuvre-gic.csv');
  res.send('\uFEFF' + [header, ...rows].join('\n'));
});

router.get('/workforce/export/xlsx', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '');
  const excludeCategory = String(req.query.excludeCategory || '');
  const groupe = String(req.query.groupe || '');
  const active = String(req.query.active || '');
  const declared = String(req.query.declared || '');
  const chantierId = String(req.query.chantierId || '');
  const where = buildWorkforceWhere(q, category, groupe, active, declared, chantierId, excludeCategory);
  const workers = await prisma.workforce.findMany({
    where,
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    include: { assignments: { include: { chantier: true }, take: 1 } },
    take: 5000,
  });
  sendExcel(
    res,
    'main-oeuvre-gic.xlsx',
    'Main-d\'œuvre',
    workers.map((w) => ({
      Référence: w.reference || '',
      Prénom: w.firstName,
      Nom: w.lastName,
      CIN: w.cin || '',
      Téléphone: w.phone1 || '',
      Catégorie: w.category || '',
      Groupe: w.groupe || '',
      Contrat: w.contractType || '',
      'Salaire/j': w.dailySalary,
      'CNSS déclaré': w.declared ? 'Oui' : 'Non',
      Actif: w.isActive ? 'Oui' : 'Non',
      Chantier: w.assignments[0]?.chantier?.name || '',
    }))
  );
});

router.post('/workforce/import/csv', async (req, res) => {
  const { csv } = req.body;
  if (!csv || typeof csv !== 'string') {
    return res.status(400).json({ message: 'Contenu CSV requis' });
  }
  const result = await importWorkforceRows(parseCsvWorkforceRows(csv));
  await audit(req, 'import_csv', 'Workforce', undefined, `${result.created} créés`);
  res.json(result);
});

router.post('/workforce/import/xlsx', uploadExcel.single('file'), async (req, res) => {
  if (!req.file?.buffer) return res.status(400).json({ message: 'Fichier Excel (.xlsx) requis' });
  const rows = parseExcelWorkforceRows(req.file.buffer);
  if (!rows.length) {
    return res.status(400).json({ message: 'Fichier vide ou format non reconnu' });
  }
  const result = await importWorkforceRows(rows);
  await audit(req, 'import_xlsx', 'Workforce', undefined, `${result.created} créés`);
  res.json(result);
});

router.get('/workforce/list', async (req, res) => {
  const category = String(req.query.category || '');
  const excludeCategory = String(req.query.excludeCategory || '');
  const scopeWhere = workforceScopeFilters(category, excludeCategory);
  res.json(
    await prisma.workforce.findMany({
      where: { isActive: true, ...scopeWhere },
      orderBy: { lastName: 'asc' },
      include: { assignments: { include: { chantier: true } } },
    })
  );
});

router.get('/workforce', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '');
  const excludeCategory = String(req.query.excludeCategory || '');
  const groupe = String(req.query.groupe || '');
  const active = String(req.query.active || '');
  const declared = String(req.query.declared || '');
  const chantierId = String(req.query.chantierId || '');
  const salaryPeriod = String(req.query.salaryPeriod || '');
  const sort = String(req.query.sort || 'lastName');
  const order = req.query.order === 'desc' ? 'desc' : 'asc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const where = buildWorkforceWhere(q, category, groupe, active, declared, chantierId, excludeCategory, salaryPeriod);
  const orderBy =
    sort === 'dailySalary'
      ? { dailySalary: order as 'asc' | 'desc' }
      : sort === 'category'
        ? { category: order as 'asc' | 'desc' }
        : sort === 'createdAt'
          ? { createdAt: order as 'asc' | 'desc' }
          : [{ lastName: order as 'asc' | 'desc' }, { firstName: order as 'asc' | 'desc' }];

  const [items, total] = await Promise.all([
    prisma.workforce.findMany({
      where,
      include: {
        assignments: { include: { chantier: { select: { id: true, name: true } } }, take: 3 },
        vehicleAssignments: {
          where: { endDate: null },
          include: { engin: { select: { id: true, brand: true, genre: true, matricule: true } } },
          take: 1,
        },
        _count: { select: { pointages: true, assignments: true, vehicleAssignments: true } },
      },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.workforce.count({ where }),
  ]);
  res.json({ items, total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

router.post('/workforce', async (req, res) => {
  const data = normalizeWorkforcePayFields({ ...req.body });
  if (data.ribError) return res.status(400).json({ message: data.ribError });
  if (data.cnssError) return res.status(400).json({ message: data.cnssError });
  delete data.ribError;
  delete data.cnssError;
  delete data.photoFile;
  delete data.photoUrl;
  data.birthDate = data.birthDate ? new Date(String(data.birthDate)) : null;
  data.hireDate = data.hireDate ? new Date(String(data.hireDate)) : null;
  const contactError = requiredCinPhoneError({
    cin: { value: data.cin, required: true },
    phone1: { value: data.phone1, required: true },
  });
  if (contactError) return res.status(400).json({ message: contactError });
  try {
    await assertUniqueCin('workforce', data.cin == null ? null : String(data.cin));
  } catch (err) {
    if (replyIfCinDuplicate(res, err)) return;
    throw err;
  }
  data.reference = await nextReference('MO');
  const worker = await prisma.workforce.create({ data: data as any });
  await audit(req, 'création', 'Workforce', worker.id, `${worker.reference} — ${worker.firstName} ${worker.lastName}`);
  res.status(201).json(worker);
});

router.get('/workforce/:id/history', async (req, res) => {
  const workforceId = String(req.params.id);
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: 'Workforce', entityId: workforceId },
        { details: { contains: workforceId } },
      ],
    },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(logs);
});

router.get('/workforce/:id/documents', async (req, res) => {
  const workforceId = String(req.params.id);
  const worker = await prisma.workforce.findUnique({ where: { id: workforceId }, select: { id: true } });
  if (!worker) return res.status(404).json({ message: 'Ouvrier introuvable' });
  const [uploaded, generated] = await Promise.all([
    prisma.document.findMany({
      where: { entityType: { in: entityTypeVariants('Workforce') }, entityId: workforceId },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.workforceDocument.findMany({
      where: { workforceId },
      orderBy: { createdAt: 'desc' },
    }),
  ]);
  res.json({ uploaded, generated });
});

router.get('/workforce/:id/print/:docType', async (req, res) => {
  const workforceId = String(req.params.id);
  const docType = String(req.params.docType);
  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');

  const worker = await prisma.workforce.findUnique({
    where: { id: workforceId },
    include: {
      assignments: { include: { chantier: true }, orderBy: { startDate: 'desc' } },
    },
  });
  if (!worker) return res.status(404).json({ message: 'Ouvrier introuvable' });

  const { from, to } = parseDateRange(dateFrom, dateTo);
  const company = await getOrCreateCompanySettings();
  let html = '';
  let printData: Record<string, unknown> = { generatedAt: new Date().toISOString() };

  if (docType === 'fiche_paie') {
    const pointages = await prisma.pointage.findMany({
      where: {
        workforceId,
        validated: true,
        ...(from || to
          ? {
              date: {
                ...(from ? { gte: from } : {}),
                ...(to ? { lte: to } : {}),
              },
            }
          : {}),
      },
      include: { chantier: { select: { name: true } } },
      orderBy: { date: 'asc' },
    });
    const salary = computeWorkerPeriodSalary(worker, pointages);
    printData = { ...printData, dateFrom, dateTo, ...salary };
    html = workforceDocHtml(docType, {
      reference: worker.reference,
      firstName: worker.firstName,
      lastName: worker.lastName,
      dailySalary: isMonthlyWorkforce(worker) ? worker.monthlySalary : worker.dailySalary,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      totalDays: salary.totalDays,
      brut: salary.brut,
      advances: salary.advances,
      bonuses: salary.bonuses,
      net: salary.net,
      pointages: pointages.map((p) => ({
        date: p.date.toISOString().slice(0, 10),
        chantier: p.chantier?.name,
        totalDay: p.totalDay,
        advance: p.advance,
        bonus: p.bonus,
      })),
    }, company);
  } else {
    html = workforceDocHtml(docType, {
      reference: worker.reference,
      firstName: worker.firstName,
      lastName: worker.lastName,
      cin: worker.cin,
      category: worker.category,
      groupe: worker.groupe,
      phone1: worker.phone1,
      contractType: worker.contractType,
      dailySalary: worker.dailySalary,
      declared: worker.declared,
      cnssNumber: worker.cnssNumber,
      hireDate: worker.hireDate?.toISOString().slice(0, 10),
      workPassport: worker.workPassport,
      assignments: worker.assignments.map((a) => ({
        chantier: a.chantier.name,
        functionRole: a.functionRole,
        tranche: a.tranche,
        startDate: a.startDate.toISOString().slice(0, 10),
      })),
    }, company);
  }

  await prisma.workforceDocument.create({
    data: {
      workforceId,
      docType,
      reference: worker.reference,
      data: JSON.stringify(printData),
    },
  });
  await audit(req, 'document', 'Workforce', workforceId, docType);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

router.post('/workforce/:id/assign', async (req, res) => {
  const workforceId = String(req.params.id);
  const chantierId = String(req.body.chantierId || '').trim();
  if (!chantierId) return res.status(400).json({ message: 'Chantier requis' });

  const worker = await prisma.workforce.findUnique({ where: { id: workforceId } });
  if (!worker) return res.status(404).json({ message: 'Ouvrier introuvable' });

  const chantier = await prisma.chantier.findUnique({ where: { id: chantierId }, select: { id: true, name: true } });
  if (!chantier) return res.status(404).json({ message: 'Chantier introuvable' });

  const existing = await prisma.workforceAssignment.findFirst({ where: { workforceId, chantierId } });
  if (existing) return res.status(400).json({ message: 'Ouvrier déjà affecté à ce chantier' });
  const elsewhere = await assignmentOnOtherChantier(workforceId, chantierId);
  if (elsewhere) return res.status(400).json({ message: doubleAssignmentMessage(elsewhere.chantier.name) });

  const tranche = req.body.tranche ? String(req.body.tranche).trim() : null;
  const assignment = await prisma.workforceAssignment.create({
    data: {
      chantierId,
      workforceId,
      functionRole: req.body.functionRole ? String(req.body.functionRole).trim() : null,
      tranche,
    },
    include: { chantier: true },
  });
  await enterTodayPointage(chantierId, workforceId, tranche);
  await audit(
    req,
    'affectation',
    'Workforce',
    workforceId,
    `${worker.firstName} ${worker.lastName} → ${chantier.name}`
  );
  res.status(201).json(assignment);
});

router.delete('/workforce/:id/assign/:assignmentId', async (req, res) => {
  const workforceId = String(req.params.id);
  const assignmentId = String(req.params.assignmentId);
  const assignment = await prisma.workforceAssignment.findFirst({
    where: { id: assignmentId, workforceId },
    include: {
      chantier: { select: { name: true } },
      workforce: { select: { firstName: true, lastName: true } },
    },
  });
  if (!assignment) return res.status(404).json({ message: 'Affectation introuvable' });
  await prisma.workforceAssignment.delete({ where: { id: assignmentId } });
  await leaveTodayPointage(assignment.chantierId, workforceId);
  await audit(
    req,
    'désaffectation',
    'Workforce',
    workforceId,
    `${assignment.workforce.firstName} ${assignment.workforce.lastName} — ${assignment.chantier.name}`
  );
  res.json({ ok: true });
});

router.get('/workforce/:id', async (req, res) => {
  const worker = await prisma.workforce.findUnique({
    where: { id: String(req.params.id) },
    include: {
      assignments: { include: { chantier: true }, orderBy: { startDate: 'desc' } },
      vehicleAssignments: {
        include: {
          engin: { select: { id: true, brand: true, genre: true, matricule: true, status: true, photo: true } },
        },
        orderBy: { startDate: 'desc' },
      },
      pointages: {
        orderBy: { date: 'desc' },
        take: 30,
        include: { chantier: { select: { id: true, name: true } } },
      },
      _count: { select: { pointages: true, assignments: true } },
    },
  });
  if (!worker) return res.status(404).json({ message: 'Ouvrier introuvable' });
  res.json(worker);
});

router.put('/workforce/:id', async (req, res) => {
  const id = String(req.params.id);
  const previous = await prisma.workforce.findUnique({
    where: { id },
    select: { dailySalary: true },
  });
  if (!previous) return res.status(404).json({ message: 'Ouvrier introuvable' });
  const data = normalizeWorkforcePayFields({ ...req.body });
  if (data.ribError) return res.status(400).json({ message: data.ribError });
  if (data.cnssError) return res.status(400).json({ message: data.cnssError });
  delete data.ribError;
  delete data.cnssError;
  delete data.id;
  delete data.reference;
  delete data._count;
  delete data.assignments;
  delete data.vehicleAssignments;
  delete data.pointages;
  if (data.birthDate != null) data.birthDate = data.birthDate ? new Date(String(data.birthDate)) : null;
  if (data.hireDate != null) data.hireDate = data.hireDate ? new Date(String(data.hireDate)) : null;
  if (data.declared != null) data.declared = !!data.declared;
  if (data.isActive != null) data.isActive = !!data.isActive;
  const contactError = requiredCinPhoneError({
    cin: { value: data.cin, required: 'cin' in data },
    phone1: { value: data.phone1, required: 'phone1' in data },
  });
  if (contactError) return res.status(400).json({ message: contactError });
  try {
    if (data.cin !== undefined) await assertUniqueCin('workforce', data.cin == null ? null : String(data.cin), id);
  } catch (err) {
    if (replyIfCinDuplicate(res, err)) return;
    throw err;
  }
  const worker = await prisma.workforce.update({ where: { id }, data: data as any });
  if (Math.abs(Number(previous.dailySalary) - Number(worker.dailySalary)) >= 0.001) {
    await syncPointageRatesFromWorkforce(id, worker.dailySalary);
  }
  await audit(req, 'modification', 'Workforce', id, `${worker.firstName} ${worker.lastName}`);
  res.json(worker);
});

router.delete('/workforce/:id', async (req, res) => {
  const id = String(req.params.id);
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de suppression obligatoire' });

  const pointages = await prisma.pointage.count({ where: { workforceId: id } });
  if (pointages > 0) {
    return res.status(400).json({
      message: `Ouvrier lié à ${pointages} pointage(s) — suppression impossible (désactivez-le plutôt)`,
    });
  }

  await prisma.$transaction([
    prisma.workforceAssignment.deleteMany({ where: { workforceId: id } }),
    prisma.workforce.delete({ where: { id } }),
  ]);
  await audit(req, 'suppression', 'Workforce', id, motif);
  res.json({ ok: true });
});

router.post('/workforce/:id/photo', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'Photo requise' });
  const ext = path.extname(req.file.originalname).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
    return res.status(400).json({ message: 'Format photo : JPG, PNG ou WebP' });
  }
  const photo = `/uploads/${req.file.filename}`;
  const worker = await prisma.workforce.update({
    where: { id: String(req.params.id) },
    data: { photo },
  });
  await audit(req, 'photo', 'Workforce', worker.id, `${worker.firstName} ${worker.lastName}`);
  res.json(worker);
});

router.delete('/workforce/:id/photo', async (req, res) => {
  const worker = await prisma.workforce.update({
    where: { id: String(req.params.id) },
    data: { photo: null },
  });
  await audit(req, 'photo', 'Workforce', worker.id, 'suppression photo');
  res.json(worker);
});

function parseDateRange(dateFrom?: string, dateTo?: string) {
  const from = dateFrom ? parsePointageDate(dateFrom) : null;
  const to = dateTo ? parsePointageDate(dateTo) : null;
  if (to) to.setHours(23, 59, 59, 999);
  return { from, to };
}

function parsePointageDate(dateStr: string) {
  return parseCalendarDate(dateStr);
}

function parseExcludedWorkforceIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((id) => String(id || '').trim()).filter(Boolean))];
}

async function pointageTrancheClause(chantierId: string, tranche: string) {
  const name = tranche.trim();
  if (!name || !chantierId) return null;
  return { tranche: name };
}

function workforceCategoryClause(category?: string, excludeCategory?: string) {
  const cat = String(category || '').trim();
  const exclude = String(excludeCategory || '').trim();
  if (cat) return { workforce: { category: cat } };
  if (exclude) {
    return {
      workforce: {
        OR: [{ category: null }, { category: '' }, { category: { not: exclude } }],
      },
    };
  }
  return null;
}

async function buildPointageWhere(query: {
  dateFrom?: string | null;
  dateTo?: string | null;
  chantierId?: string;
  workforceId?: string;
  validated?: string;
  tranche?: string;
  category?: string;
  excludeCategory?: string;
}) {
  const { from, to } = parseDateRange(query.dateFrom || undefined, query.dateTo || undefined);
  const chantierId = String(query.chantierId || '');
  const workforceId = String(query.workforceId || '');
  const validated = String(query.validated || '');
  const trancheClause = await pointageTrancheClause(chantierId, String(query.tranche || ''));
  const categoryClause = workforceCategoryClause(query.category, query.excludeCategory);

  const AND: object[] = [
    from || to
      ? {
          date: {
            ...(from ? { gte: from } : {}),
            ...(to ? { lte: to } : {}),
          },
        }
      : {},
    chantierId ? { chantierId } : {},
    workforceId ? { workforceId } : {},
    ...(trancheClause ? [trancheClause] : []),
    ...(categoryClause ? [categoryClause] : []),
    validated === 'true' ? { validated: true } : validated === 'false' ? { validated: false } : {},
  ].filter((clause) => Object.keys(clause).length > 0);

  return { AND };
}

function pointageRate(p: { dayRate?: number | null }, fallback: number) {
  if (fallback > 0) return fallback;
  return p.dayRate != null && p.dayRate > 0 ? p.dayRate : 0;
}

function storedDayRate(dailySalary: number | null | undefined) {
  const n = Number(dailySalary || 0);
  return n > 0 ? n : null;
}

function pointageBrut(
  p: { totalDay: number; dayRate?: number | null },
  dailySalary: number
) {
  return p.totalDay * pointageRate(p, dailySalary);
}

/** Avance saisie, en dirhams, sans plafond lié au tarif journalier. */
function boundAdvance(requested: number) {
  const value = Number(requested);
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 100) / 100;
}

/** Heures × 0,125 × taux journalier. Un montant dirhams explicite reste accepté. */
function pointageBonus(body: { bonus?: unknown; overtimeHours?: unknown }, rate: number, existing: number) {
  if (body.overtimeHours != null && body.overtimeHours !== '') return overtimePay(Number(body.overtimeHours), rate);
  if (body.bonus != null && body.bonus !== '') return boundAdvance(Number(body.bonus));
  return existing;
}

let overtimeColumnReady = false;
async function ensureOvertimeColumn(db: Pick<typeof prisma, '$executeRawUnsafe'> = prisma) {
  if (overtimeColumnReady) return;
  try {
    await db.$executeRawUnsafe('ALTER TABLE Pointage ADD COLUMN overtimeHours REAL');
  } catch {
    /* already exists */
  }
  overtimeColumnReady = true;
}

async function saveOvertimeMarker(id: string, body: { overtimeHours?: unknown; bonus?: unknown }) {
  await ensureOvertimeColumn();
  let value: number | null = null;
  if (body.overtimeHours != null && body.overtimeHours !== '') {
    const hours = Number(body.overtimeHours);
    value = Number.isFinite(hours) && hours >= 0 ? hours : 0;
  } else if (body.bonus != null && body.bonus !== '') {
    value = -1;
  } else return;
  await prisma.$executeRawUnsafe('UPDATE Pointage SET overtimeHours = ? WHERE id = ?', value, id);
}

async function attachOvertimeHours<T extends { id: string }>(rows: T[], db: Pick<typeof prisma, '$executeRawUnsafe' | '$queryRawUnsafe'> = prisma): Promise<(T & { overtimeHours: number | null })[]> {
  if (!rows.length) return rows.map((row) => ({ ...row, overtimeHours: null }));
  await ensureOvertimeColumn(db);
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(',');
  const extra = await db.$queryRawUnsafe<{ id: string; overtimeHours: number | null }[]>(
    `SELECT id, overtimeHours FROM Pointage WHERE id IN (${placeholders})`,
    ...ids,
  );
  const byId = new Map(extra.map((row) => [row.id, row.overtimeHours]));
  return rows.map((row) => ({ ...row, overtimeHours: byId.has(row.id) ? byId.get(row.id) ?? null : null }));
}

function resolvedOvertimeAmount(
  p: { bonus: number; overtimeHours?: number | null; dayRate?: number | null },
  dailySalary: number,
) {
  const rate = pointageRate(p, dailySalary);
  // Heures saisies uniquement. Une prime déjà enregistrée reste un montant en dirhams.
  if (p.overtimeHours == null || p.overtimeHours < 0) return roundMoneyAmount(p.bonus);
  return overtimePay(p.overtimeHours, rate);
}

type PayrollExtra = {
  id: string;
  workforceId: string;
  chantierId: string;
  tranche: string;
  kind: string;
  amount: number;
  occurredAt: Date | string;
  remark: string | null;
};

function sqlQuote(value: string) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function extraTotals(rows: Array<{ kind: string; amount: number }>) {
  return {
    bonuses: roundMoneyAmount(rows.filter((row) => row.kind === 'bonus').reduce((s, row) => s + row.amount, 0)),
    advances: roundMoneyAmount(rows.filter((row) => row.kind === 'advance').reduce((s, row) => s + row.amount, 0)),
  };
}

async function listPayrollExtras(where: {
  workforceId?: string;
  workforceIds?: string[];
  chantierId?: string;
  tranche?: string;
  from?: Date | null;
  to?: Date | null;
}, db: Pick<typeof prisma, '$queryRawUnsafe'> = prisma): Promise<PayrollExtra[]> {
  const ids = where.workforceIds || (where.workforceId ? [where.workforceId] : []);
  if (!ids.length) return [];
  const clauses = [`workforceId IN (${ids.map(sqlQuote).join(',')})`];
  if (where.chantierId != null) clauses.push(`chantierId = ${sqlQuote(where.chantierId)}`);
  if (where.tranche != null) clauses.push(`tranche = ${sqlQuote(where.tranche)}`);
  if (where.from) clauses.push(`occurredAt >= ${sqlQuote(where.from.toISOString())}`);
  if (where.to) clauses.push(`occurredAt <= ${sqlQuote(where.to.toISOString())}`);
  try {
    return await db.$queryRawUnsafe<PayrollExtra[]>(
      `SELECT id, workforceId, chantierId, tranche, kind, amount, occurredAt, remark
       FROM WorkforcePayrollAdjustment
       WHERE ${clauses.join(' AND ')}
       ORDER BY occurredAt ASC, createdAt ASC`,
    );
  } catch {
    return [];
  }
}

async function getPayrollExtra(id: string): Promise<PayrollExtra | null> {
  try {
    const rows = await prisma.$queryRawUnsafe<PayrollExtra[]>(
      `SELECT id, workforceId, chantierId, tranche, kind, amount, occurredAt, remark
       FROM WorkforcePayrollAdjustment WHERE id = ${sqlQuote(id)} LIMIT 1`,
    );
    return rows[0] || null;
  } catch {
    return null;
  }
}

function computeSalary(
  dailySalary: number,
  pointages: Array<{ totalDay: number; advance: number; bonus: number; dayRate?: number | null }>
) {
  const computed = computeDailyPayroll(dailySalary, pointages);
  return { ...computed, net: computed.netDue };
}

function payrollRecordPaid(record: { amountPaid?: number | null; payments?: Array<{ amount: number }> | null }) {
  const sum = (record.payments || []).reduce((total, payment) => total + (Number(payment.amount) || 0), 0);
  if (sum > 0.001) return roundMoneyAmount(Math.max(sum, Number(record.amountPaid) || 0));
  return roundMoneyAmount(Number(record.amountPaid) || 0);
}

function salaryPayStatus(netDue: number, amountPaid: number, remaining: number) {
  if (amountPaid > 0 && remaining <= 0) return 'paid';
  if (amountPaid > 0) return 'partial';
  if (netDue > 0) return 'pending';
  return 'none';
}

/** Paie au mois = hors pointage (salaire fixe). */
function paymentInstant(value: unknown) {
  const raw = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return new Date();
  const [year, month, day] = raw.split('-').map(Number);
  return new Date(year, month - 1, day, 12, 0, 0, 0);
}

function requiredPaymentDate(value: unknown) {
  const raw = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  return paymentInstant(raw);
}

async function recomputePayrollPaid(recordId: string, req: Parameters<typeof audit>[0]) {
  const rec = await prisma.workforcePayrollRecord.findUnique({
    where: { id: recordId },
    include: {
      payments: { orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }] },
      workforce: { select: { firstName: true, lastName: true, reference: true } },
    },
  });
  if (!rec) return null;
  const amountPaid = rec.payments.reduce((s, p) => s + p.amount, 0);
  const remaining = Math.max(0, rec.netDue - amountPaid);
  const last = rec.payments[rec.payments.length - 1];
  const status = remaining <= 0 && rec.netDue > 0 ? 'paid' : amountPaid > 0 ? 'partial' : 'pending';
  const updated = await prisma.workforcePayrollRecord.update({
    where: { id: recordId },
    data: {
      amountPaid,
      remaining,
      status,
      paymentMode: last?.paymentMode || rec.paymentMode,
      paidAt: last?.paidAt || null,
    },
    include: { workforce: { select: { firstName: true, lastName: true, reference: true } } },
  });
  await syncWorkforcePayrollMovement(updated, req);
  return updated;
}

function pointageTrancheMatch(tranche: string) {
  if (!tranche) return { OR: [{ tranche: null }, { tranche: '' }] };
  return { tranche };
}

function isMonthlyWorkforce(w: { salaryPeriod?: string | null; contractType?: string | null }) {
  return String(w.salaryPeriod || '').toLowerCase() === 'mois';
}

function computeWorkerPeriodSalary(
  w: { salaryPeriod?: string | null; dailySalary: number; monthlySalary?: number | null },
  pointages: Array<{ totalDay: number; advance: number; bonus: number; dayRate?: number | null }>,
) {
  if (isMonthlyWorkforce(w)) {
    const brut = roundSalaryAmount(Number(w.monthlySalary) || 0);
    return { totalDays: 0, advances: 0, bonuses: 0, brut, net: brut, pointageCount: 0, salaryPeriod: 'mois' as const };
  }
  return { ...computeSalary(roundSalaryAmount(w.dailySalary), pointages), salaryPeriod: 'jour' as const };
}

type PayrollDb = Pick<typeof prisma, 'workforcePayrollRecord' | 'workforcePayrollPayment' | 'pointage' | '$queryRawUnsafe' | '$executeRawUnsafe'>;

class PayrollPayError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function isSqliteBusy(err: unknown) {
  const text = err instanceof Error ? `${err.message} ${err.name}` : String(err);
  return /SQLITE_BUSY|database is locked|P1008|P2034/i.test(text);
}

async function loadPaymentCovers(paymentIds: string[], db: PayrollDb = prisma) {
  const covers = new Map<string, { dateFrom: Date | null; dateTo: Date | null }>();
  if (!paymentIds.length) return covers;
  try {
    const rows = await db.$queryRawUnsafe<Array<{ id: string; dateFrom: string | null; dateTo: string | null }>>(
      `SELECT id, dateFrom, dateTo FROM WorkforcePayrollPayment WHERE id IN (${paymentIds.map(() => '?').join(',')})`,
      ...paymentIds,
    );
    for (const row of rows) {
      covers.set(row.id, {
        dateFrom: row.dateFrom ? new Date(row.dateFrom) : null,
        dateTo: row.dateTo ? new Date(row.dateTo) : null,
      });
    }
  } catch {
    /* colonnes ajoutées au démarrage */
  }
  return covers;
}

async function savePaymentCover(paymentId: string, from: Date, to: Date, db: PayrollDb = prisma, clientRequestId: string | null = null) {
  await db.$executeRawUnsafe(
    'UPDATE WorkforcePayrollPayment SET dateFrom = ?, dateTo = ?, clientRequestId = ? WHERE id = ?',
    from.toISOString(),
    to.toISOString(),
    clientRequestId,
    paymentId,
  );
}

function coversOverlap(payment: PayrollCoverPayment, from: Date | null, to: Date | null) {
  const window = payment.dateFrom && payment.dateTo
    ? { from: payment.dateFrom, to: payment.dateTo }
    : {
        from: new Date(payment.periodYear, payment.periodMonth - 1, 1),
        to: new Date(payment.periodYear, payment.periodMonth, 0, 23, 59, 59, 999),
      };
  if (from && window.to < from) return false;
  if (to && window.from > to) return false;
  return true;
}

async function loadWorkerPayrollContext(workerIds: string[], chantierId: string, from: Date | null, to: Date | null, db: PayrollDb = prisma) {
  const records = workerIds.length
    ? await db.workforcePayrollRecord.findMany({
        where: { workforceId: { in: workerIds } },
        include: { payments: { orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }] } },
      })
    : [];
  const paymentIds = records.flatMap((record) => record.payments.map((payment) => payment.id));
  const covers = await loadPaymentCovers(paymentIds, db);
  const paymentsByWorker = new Map<string, PayrollCoverPayment[]>();
  for (const record of records) {
    const list = paymentsByWorker.get(record.workforceId) || [];
    if (record.payments.length) {
      for (const payment of record.payments) {
        const cover = covers.get(payment.id);
        list.push({
          amount: payment.amount,
          paidAt: payment.paidAt,
          dateFrom: cover?.dateFrom || null,
          dateTo: cover?.dateTo || null,
          periodYear: record.periodYear,
          periodMonth: record.periodMonth,
          chantierId: record.chantierId,
        });
      }
    } else if (payrollRecordPaid(record) > 0) {
      list.push({
        amount: payrollRecordPaid(record),
        paidAt: record.paidAt || record.createdAt,
        dateFrom: null,
        dateTo: null,
        periodYear: record.periodYear,
        periodMonth: record.periodMonth,
        chantierId: record.chantierId,
      });
    }
    paymentsByWorker.set(record.workforceId, list);
  }

  let spanFrom = from;
  let spanTo = to;
  for (const payments of paymentsByWorker.values()) {
    for (const payment of payments) {
      if (!coversOverlap(payment, from, to)) continue;
      const window = payment.dateFrom && payment.dateTo
        ? { from: payment.dateFrom, to: payment.dateTo }
        : {
            from: new Date(payment.periodYear, payment.periodMonth - 1, 1),
            to: new Date(payment.periodYear, payment.periodMonth, 0, 23, 59, 59, 999),
          };
      if (!spanFrom || window.from < spanFrom) spanFrom = window.from;
      if (!spanTo || window.to > spanTo) spanTo = window.to;
    }
  }

  const rawPointages = workerIds.length
    ? await db.pointage.findMany({
        where: {
          workforceId: { in: workerIds },
          ...(chantierId ? { chantierId } : {}),
          ...(spanFrom || spanTo
            ? { date: { ...(spanFrom ? { gte: spanFrom } : {}), ...(spanTo ? { lte: spanTo } : {}) } }
            : {}),
        },
      })
    : [];
  return { records, paymentsByWorker, rawPointages, spanFrom, spanTo };
}

function normalizeWorkforcePayFields(data: Record<string, unknown>) {
  const periodRaw = String(data.salaryPeriod ?? '').toLowerCase();
  const contractRaw = String(data.contractType ?? '').toLowerCase();
  const isMois = periodRaw === 'mois' || periodRaw === 'mensuel' || (!periodRaw && contractRaw === 'mensuel');
  data.salaryPeriod = isMois ? 'mois' : 'jour';
  const chosenContract = String(data.contractType ?? '').trim();
  data.contractType = chosenContract || (isMois ? 'Mensuel' : 'Journalier');
  data.dailySalary = roundSalaryAmount(Number(data.dailySalary || 0));
  data.monthlySalary = roundSalaryAmount(Number(data.monthlySalary || 0));
  data.bankName =
    data.bankName != null && String(data.bankName).trim() !== '' ? String(data.bankName).trim() : null;
  const parsedRib = parseRib(data.rib);
  data.rib = parsedRib.rib;
  if (parsedRib.error) data.ribError = parsedRib.error;
  if ('cnssNumber' in data) {
    const parsedCnss = parseCnss(data.cnssNumber);
    data.cnssNumber = parsedCnss.cnss;
    if (parsedCnss.error) data.cnssError = parsedCnss.error;
  }
  return data;
}

/** Le tarif du pointage suit le salaire journalier de la fiche ouvrier. */
async function syncPointageRatesFromWorkforce(workforceId: string, dailySalary: number) {
  await prisma.pointage.updateMany({
    where: { workforceId },
    data: { dayRate: storedDayRate(dailySalary) },
  });
}

async function syncSavedPointageAdvance(pointageId: string, req?: { user?: { email?: string } }) {
  const row = await prisma.pointage.findUnique({
    where: { id: pointageId },
    include: {
      workforce: { select: { firstName: true, lastName: true } },
      chantier: { select: { name: true } },
    },
  });
  if (!row) {
    await removeWorkforceAdvanceMovement('pointage', pointageId);
    return;
  }
  await syncWorkforceAdvanceMovement({
    kind: 'pointage',
    id: row.id,
    amount: row.advance,
    date: row.date,
    workerName: `${row.workforce.firstName} ${row.workforce.lastName}`,
    chantierName: row.chantier?.name,
  }, req as never);
}

async function syncSavedPayrollAdvance(adjustmentId: string, req?: { user?: { email?: string } }) {
  const extra = await getPayrollExtra(adjustmentId);
  if (!extra || extra.kind !== 'advance') {
    await removeWorkforceAdvanceMovement('adjustment', adjustmentId);
    return;
  }
  const worker = await prisma.workforce.findUnique({
    where: { id: extra.workforceId },
    select: { firstName: true, lastName: true },
  });
  const chantier = extra.chantierId
    ? await prisma.chantier.findUnique({ where: { id: extra.chantierId }, select: { name: true } })
    : null;
  await syncWorkforceAdvanceMovement({
    kind: 'adjustment',
    id: extra.id,
    amount: extra.amount,
    date: new Date(extra.occurredAt),
    workerName: worker ? `${worker.firstName} ${worker.lastName}` : 'Ouvrier',
    chantierName: chantier?.name,
    remark: extra.remark,
  }, req as never);
}

async function getSalaryRows(
  dateFrom: string,
  dateTo: string,
  q: string,
  category: string,
  active: string,
  chantierId: string,
  periodYear?: number,
  periodMonth?: number,
  excludeCategory = '',
) {
  const { from, to } = parseDateRange(dateFrom, dateTo);
  const py = periodYear ?? (from ? from.getFullYear() : new Date().getFullYear());
  const pm = periodMonth ?? (from ? from.getMonth() + 1 : new Date().getMonth() + 1);
  const where = buildWorkforceWhere(q, category, '', active, '', chantierId, excludeCategory);
  const workers = await prisma.workforce.findMany({
    where,
    include: {
      assignments: { include: { chantier: { select: { id: true, name: true } } }, take: 1 },
    },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  });

  if (!workers.length) return [];

  const workerIds = workers.map((w) => w.id);
  const context = await loadWorkerPayrollContext(workerIds, chantierId, from, to);
  const payrollRecords = context.records.filter((record) => record.periodYear === py && record.periodMonth === pm);

  const pointages = (await attachOvertimeHours(context.rawPointages)).map((p) => {
    const worker = workers.find((row) => row.id === p.workforceId);
    return { ...p, bonus: resolvedOvertimeAmount(p, worker?.dailySalary || 0) };
  });
  const payrollExtras = await listPayrollExtras({
    workforceIds: workerIds,
    ...(chantierId ? { chantierId } : {}),
    from: context.spanFrom,
    to: context.spanTo,
  });
  const byWorker = new Map<string, typeof pointages>();
  for (const p of pointages) {
    const list = byWorker.get(p.workforceId) || [];
    list.push(p);
    byWorker.set(p.workforceId, list);
  }
  const payrollByWorker = new Map<string, typeof payrollRecords>();
  for (const record of payrollRecords) {
    const list = payrollByWorker.get(record.workforceId) || [];
    list.push(record);
    payrollByWorker.set(record.workforceId, list);
  }

  return workers.map((w) => {
    const workerPointages = byWorker.get(w.id) || [];
    const viewPointages = workerPointages.filter((p) => {
      if (from && p.date < from) return false;
      if (to && p.date > to) return false;
      return true;
    });
    const computed = computeWorkerPeriodSalary(w, viewPointages);
    const records = payrollByWorker.get(w.id) || [];
    const siteKey = chantierId && !isMonthlyWorkforce(w) ? chantierId : '';
    const matched = chantierId
      ? records.filter((r) => r.chantierId === siteKey)
      : records;
    const payroll = matched.find((r) => r.chantierId === siteKey) || matched[0];
    const workerExtras = payrollExtras.filter((row) => row.workforceId === w.id);
    let amountPaid = 0;
    let advances = computed.advances;
    let bonuses = computed.bonuses;
    let netDue = computed.net;
    let remaining = 0;
    let status: 'paid' | 'partial' | 'pending' | 'none' = 'none';
    let totalDays = computed.totalDays;
    let brut = computed.brut;
    let pointageCount = computed.pointageCount;
    if (isMonthlyWorkforce(w)) {
      amountPaid = roundMoneyAmount(matched.reduce((s, r) => s + payrollRecordPaid(r), 0));
      const extra = extraTotals(workerExtras.filter((row) => {
        const at = new Date(row.occurredAt);
        if (from && at < from) return false;
        if (to && at > to) return false;
        return true;
      }));
      advances = roundMoneyAmount(computed.advances + extra.advances);
      bonuses = roundMoneyAmount(computed.bonuses + extra.bonuses);
      netDue = Math.max(0, roundMoneyAmount(computed.brut + bonuses - advances));
      remaining = Math.max(0, roundMoneyAmount(netDue - amountPaid));
      status = salaryPayStatus(netDue, amountPaid, remaining);
    } else {
      const rate = roundSalaryAmount(w.dailySalary);
      const days: PayrollDay[] = workerPointages.map((p) => ({
        date: p.date,
        totalDay: p.totalDay,
        rate: rate > 0 ? rate : Number(p.dayRate) || 0,
        bonus: p.bonus,
        advance: p.advance,
        chantierId: p.chantierId,
      }));
      const settled = settleDailyPayroll({
        days,
        payments: context.paymentsByWorker.get(w.id) || [],
        extras: workerExtras.map((row) => ({
          date: new Date(row.occurredAt),
          kind: row.kind,
          amount: row.amount,
          chantierId: row.chantierId,
        })),
        viewFrom: from,
        viewTo: to,
        chantierId: chantierId || undefined,
      });
      totalDays = settled.totalDays;
      brut = settled.brut;
      advances = settled.advances;
      bonuses = settled.bonuses;
      netDue = settled.netDue;
      amountPaid = settled.amountPaid;
      remaining = settled.remaining;
      status = settled.status;
      pointageCount = settled.pointageCount;
    }
    const coverageReview = legacyPartialNeedsReview(
      context.paymentsByWorker.get(w.id) || [],
      netDue,
      remaining,
      from,
      to,
    ) ? 'manual' : null;
    return {
      id: w.id,
      firstName: w.firstName,
      lastName: w.lastName,
      phone1: w.phone1,
      phone2: w.phone2,
      cin: w.cin,
      category: w.category,
      groupe: w.groupe,
      dailySalary: roundSalaryAmount(w.dailySalary),
      monthlySalary: roundSalaryAmount(w.monthlySalary),
      salaryPeriod: computed.salaryPeriod,
      bankName: w.bankName,
      rib: w.rib,
      declared: w.declared,
      isActive: w.isActive,
      chantier: w.assignments[0]?.chantier || null,
      periodYear: py,
      periodMonth: pm,
      salary: {
        ...computed,
        totalDays,
        brut,
        pointageCount,
        advances,
        bonuses,
        net: netDue,
        netDue,
        amountPaid,
        remaining,
        status,
        payrollId: payroll?.id ?? null,
        coverageReview,
      },
    };
  }).filter((row) => {
    if (row.salaryPeriod === 'mois') return true;
    if (row.salary.pointageCount > 0) return true;
    if (row.salary.amountPaid > 0) return true;
    if (row.salary.advances > 0 || row.salary.bonuses > 0) return true;
    return false;
  });
}

router.get('/salaries/stats', async (req, res) => {
  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '');
  const excludeCategory = String(req.query.excludeCategory || '');
  const active = String(req.query.active || '');
  const chantierId = String(req.query.chantierId || '');
  const payStatus = String(req.query.payStatus || '');

  let rows = await getSalaryRows(dateFrom, dateTo, q, category, active, chantierId, undefined, undefined, excludeCategory);
  if (payStatus === 'a_payer') {
    rows = rows.filter((r) => r.salary.status === 'pending');
  } else if (payStatus === 'paye') {
    rows = rows.filter((r) => r.salary.status === 'paid');
  } else if (payStatus === 'partiel') {
    rows = rows.filter((r) => r.salary.status === 'partial');
  }
  const withPointage = rows.filter((r) => r.salary.pointageCount > 0 || r.salaryPeriod === 'mois');

  res.json({
    totalWorkers: rows.length,
    withPointage: withPointage.length,
    totalDays: rows.reduce((s, r) => s + r.salary.totalDays, 0),
    totalBrut: rows.reduce((s, r) => s + r.salary.brut, 0),
    totalNet: rows.reduce((s, r) => s + r.salary.netDue, 0),
    totalAdvances: rows.reduce((s, r) => s + r.salary.advances, 0),
    totalBonuses: rows.reduce((s, r) => s + r.salary.bonuses, 0),
    totalPaid: rows.reduce((s, r) => s + r.salary.amountPaid, 0),
    totalRemaining: rows.reduce((s, r) => s + r.salary.remaining, 0),
  });
});

router.get('/salaries/export/csv', async (req, res) => {
  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '');
  const excludeCategory = String(req.query.excludeCategory || '');
  const active = String(req.query.active || '');
  const chantierId = String(req.query.chantierId || '');

  const rows = await getSalaryRows(dateFrom, dateTo, q, category, active, chantierId, undefined, undefined, excludeCategory);
  const header = 'Prénom;Nom;Catégorie;Salaire/j;Journées;Heures sup;Avances;Net dû;Payé;Reste;Statut;Pointages;Chantier';
  const lines = rows.map(
    (r) =>
      `${r.firstName};${r.lastName};${r.category || ''};${r.dailySalary};${r.salary.totalDays.toFixed(2)};${r.salary.bonuses};${r.salary.advances};${r.salary.netDue};${r.salary.amountPaid};${r.salary.remaining};${r.salary.status};${r.salary.pointageCount};${r.chantier?.name || ''}`
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=salaires-gic.csv');
  res.send('\uFEFF' + [header, ...lines].join('\n'));
});

router.get('/salaries', async (req, res) => {
  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');
  const q = String(req.query.q || '').trim();
  const category = String(req.query.category || '');
  const excludeCategory = String(req.query.excludeCategory || '');
  const active = String(req.query.active || '');
  const chantierId = String(req.query.chantierId || '');
  const sort = String(req.query.sort || 'lastName');
  const order = req.query.order === 'desc' ? 'desc' : 'asc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));

  const payStatus = String(req.query.payStatus || '');
  let rows = await getSalaryRows(dateFrom, dateTo, q, category, active, chantierId, undefined, undefined, excludeCategory);

  if (payStatus === 'a_payer') {
    rows = rows.filter((r) => r.salary.status === 'pending');
  } else if (payStatus === 'paye') {
    rows = rows.filter((r) => r.salary.status === 'paid');
  } else if (payStatus === 'partiel') {
    rows = rows.filter((r) => r.salary.status === 'partial');
  }

  rows.sort((a, b) => {
    let va: number | string = a.lastName;
    let vb: number | string = b.lastName;
    if (sort === 'net') { va = a.salary.net; vb = b.salary.net; }
    else if (sort === 'brut') { va = a.salary.brut; vb = b.salary.brut; }
    else if (sort === 'totalDays') { va = a.salary.totalDays; vb = b.salary.totalDays; }
    else if (sort === 'dailySalary') { va = a.dailySalary; vb = b.dailySalary; }
    if (typeof va === 'number' && typeof vb === 'number') return order === 'asc' ? va - vb : vb - va;
    return order === 'asc' ? String(va).localeCompare(String(vb)) : String(vb).localeCompare(String(va));
  });

  const total = rows.length;
  const skip = (page - 1) * limit;
  const items = rows.slice(skip, skip + limit);

  res.json({ items, total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

router.get('/salaries/coverage-review', async (req, res) => {
  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');
  const rows = await getSalaryRows(dateFrom, dateTo, '', '', '', '');
  const items = rows
    .filter((row) => row.salary.coverageReview === 'manual')
    .map((row) => ({
      workforceId: row.id,
      firstName: row.firstName,
      lastName: row.lastName,
      periodYear: row.periodYear,
      periodMonth: row.periodMonth,
      netDue: row.salary.netDue,
      amountPaid: row.salary.amountPaid,
      remaining: row.salary.remaining,
      coverageReview: 'manual',
      message: 'Paiement ancien partiel sans intervalle de journées — validation manuelle requise',
    }));
  res.json({ items, total: items.length });
});

router.post('/salaries/:workforceId/pay', async (req, res) => {
  const workforceId = String(req.params.workforceId);
  const amount = roundMoneyAmount(Number(req.body.amount));
  const paymentMode = String(req.body.paymentMode || 'especes');
  const remark = req.body.remark ? String(req.body.remark) : null;
  const requestedSite = String(req.body.chantierId || '').trim();

  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ message: 'Montant invalide' });
  }
  const bankAccount = await assertBankAccount(req.body.cashAccountId);
  if ('error' in bankAccount && bankAccount.error) return res.status(400).json({ message: bankAccount.error });

  const worker = await prisma.workforce.findUnique({ where: { id: workforceId } });
  if (!worker) return res.status(404).json({ message: 'Ouvrier introuvable' });

  const siteKey = requestedSite && !isMonthlyWorkforce(worker) ? requestedSite : '';
  const trancheSpecified = Object.prototype.hasOwnProperty.call(req.body, 'tranche');
  const trancheKey = siteKey && trancheSpecified ? String(req.body.tranche || '').trim() : '';
  const dateFromBody = String(req.body.dateFrom || '');
  const dateToBody = String(req.body.dateTo || '');
  const fallbackYear = Number(req.body.periodYear) || new Date().getFullYear();
  const fallbackMonth = Number(req.body.periodMonth) || new Date().getMonth() + 1;
  const periodStart = new Date(fallbackYear, fallbackMonth - 1, 1);
  const periodEnd = new Date(fallbackYear, fallbackMonth, 0, 23, 59, 59, 999);
  const ranged = dateFromBody || dateToBody
    ? parseDateRange(dateFromBody || undefined, dateToBody || undefined)
    : { from: periodStart, to: periodEnd };
  const from = ranged.from || periodStart;
  const to = ranged.to || periodEnd;
  const periodYear = from.getFullYear();
  const periodMonth = from.getMonth() + 1;

  const clientRequestId = String(req.body.clientRequestId || '').trim().slice(0, 80) || null;
  const paidAt = paymentInstant(req.body.paidAt);
  const preparedReference = await nextReference('MO');
  await ensureOvertimeColumn();

  let record;
  try {
    record = await prisma.$transaction(async (tx) => {
      const db = tx as unknown as PayrollDb;
      await db.$queryRawUnsafe('PRAGMA busy_timeout=15000');
      await db.$executeRawUnsafe(
        `INSERT INTO "WorkforcePayrollPayLock" ("workforceId", "workspaceId", "touchedAt")
         VALUES (?, ?, ?)
         ON CONFLICT("workforceId") DO UPDATE SET "touchedAt" = excluded."touchedAt"`,
        workforceId,
        getWorkspaceId(),
        new Date().toISOString(),
      );

      if (clientRequestId) {
        const repeated = await db.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id FROM "WorkforcePayrollPayment" WHERE "clientRequestId" = ? AND "workspaceId" = ? LIMIT 1`,
          clientRequestId,
          getWorkspaceId(),
        );
        if (repeated.length) {
          throw new PayrollPayError(409, 'Cette demande de paiement a déjà été enregistrée');
        }
      }

      const context = await loadWorkerPayrollContext([workforceId], siteKey, from, to, db);
      const rawPointages = context.rawPointages.filter((p) => {
        if (siteKey && trancheSpecified && String(p.tranche || '') !== trancheKey) return false;
        return true;
      });
      const pointages = (await attachOvertimeHours(rawPointages, db)).map((p) => ({
        ...p,
        bonus: resolvedOvertimeAmount(p, worker.dailySalary || 0),
      }));
      const viewPointages = pointages.filter((p) => p.date >= from && p.date <= to);
      const computed = computeWorkerPeriodSalary(worker, viewPointages);
      const extras = await listPayrollExtras({
        workforceId,
        chantierId: siteKey || undefined,
        tranche: siteKey && trancheSpecified ? trancheKey : undefined,
        from: context.spanFrom,
        to: context.spanTo,
      }, db);
      const extra = extraTotals(extras.filter((row) => {
        const at = new Date(row.occurredAt);
        return at >= from && at <= to;
      }));
      let bonuses = roundMoneyAmount(computed.bonuses + extra.bonuses);
      let advances = roundMoneyAmount(computed.advances + extra.advances);
      let netDue = Math.max(0, roundMoneyAmount(computed.brut + bonuses - advances));
      let remainingBefore = netDue;

      if (!isMonthlyWorkforce(worker)) {
        const rate = roundSalaryAmount(worker.dailySalary);
        const settled = settleDailyPayroll({
          days: pointages.map((p) => ({
            date: p.date,
            totalDay: p.totalDay,
            rate: rate > 0 ? rate : Number(p.dayRate) || 0,
            bonus: p.bonus,
            advance: p.advance,
            chantierId: p.chantierId,
          })),
          payments: context.paymentsByWorker.get(workforceId) || [],
          extras: extras.map((row) => ({
            date: new Date(row.occurredAt),
            kind: row.kind,
            amount: row.amount,
            chantierId: row.chantierId,
          })),
          viewFrom: from,
          viewTo: to,
          chantierId: siteKey || undefined,
        });
        bonuses = settled.bonuses;
        advances = settled.advances;
        netDue = settled.netDue;
        remainingBefore = settled.remaining;
      }

      if (netDue <= 0) throw new PayrollPayError(400, 'Aucun salaire dû pour cette période');
      if (remainingBefore <= 0) throw new PayrollPayError(400, 'Ces journées sont déjà réglées');

      const periodRecords = await db.workforcePayrollRecord.findMany({
        where: { workforceId, periodYear, periodMonth },
        include: { payments: { select: { amount: true } } },
      });
      const existing = periodRecords.find((r) => r.chantierId === siteKey && String(r.tranche || '') === trancheKey);
      const paidElsewhere = roundMoneyAmount(periodRecords
        .filter((r) => r.chantierId !== siteKey)
        .reduce((s, r) => s + payrollRecordPaid(r), 0));
      const prevPaid = payrollRecordPaid(existing || { amountPaid: 0, payments: [] });
      const amountPaid = roundMoneyAmount(prevPaid + amount);
      const globalPaid = roundMoneyAmount(
        periodRecords.filter((r) => !String(r.chantierId || '')).reduce((s, r) => s + payrollRecordPaid(r), 0),
      );
      const cap = isMonthlyWorkforce(worker)
        ? (siteKey ? Math.max(0, roundMoneyAmount(netDue - globalPaid)) : Math.max(0, roundMoneyAmount(netDue - paidElsewhere)))
        : remainingBefore;
      const paidOnSite = siteKey && !trancheSpecified
        ? roundMoneyAmount(periodRecords.filter((r) => r.chantierId === siteKey).reduce((s, r) => s + payrollRecordPaid(r), 0))
        : prevPaid;
      const paidForCap = isMonthlyWorkforce(worker) ? (siteKey && !trancheSpecified ? paidOnSite : prevPaid) : 0;
      const nextForCap = roundMoneyAmount(paidForCap + amount);
      if (nextForCap > cap + 0.01) {
        const left = Math.round(Math.max(0, cap - paidForCap) * 100) / 100;
        throw new PayrollPayError(400, `Montant supérieur au reste dû (${left.toLocaleString('fr-MA')} MAD)`);
      }
      if (!isMonthlyWorkforce(worker) && amount > remainingBefore + 0.01) {
        throw new PayrollPayError(400, `Montant supérieur au reste dû (${remainingBefore.toLocaleString('fr-MA')} MAD)`);
      }

      const remaining = isMonthlyWorkforce(worker)
        ? (siteKey
          ? Math.max(0, roundMoneyAmount(netDue - amountPaid))
          : Math.max(0, roundMoneyAmount(netDue - amountPaid - paidElsewhere)))
        : Math.max(0, roundMoneyAmount(remainingBefore - amount));
      const status = salaryPayStatus(netDue, roundMoneyAmount(netDue - remaining), remaining);
      const reference = existing?.reference || preparedReference;

      const saved = await db.workforcePayrollRecord.upsert({
        where: {
          workforceId_periodYear_periodMonth_chantierId_tranche: {
            workforceId,
            periodYear,
            periodMonth,
            chantierId: siteKey,
            tranche: trancheKey,
          },
        },
        create: {
          reference,
          workforceId,
          ...(siteKey ? { chantierId: siteKey } : {}),
          tranche: trancheKey,
          periodYear,
          periodMonth,
          brut: computed.brut,
          advances,
          bonuses,
          netDue,
          amountPaid,
          remaining,
          paymentMode,
          status,
          paidAt,
          remark,
        },
        update: {
          brut: computed.brut,
          advances,
          bonuses,
          netDue,
          amountPaid,
          remaining,
          paymentMode,
          status,
          paidAt,
          ...(remark != null ? { remark } : {}),
        },
        include: { workforce: { select: { firstName: true, lastName: true, reference: true } } },
      });

      await db.$executeRawUnsafe(
        `UPDATE WorkforcePayrollRecord SET cashAccountId = ? WHERE id = ?`,
        bankAccount.accountId,
        saved.id,
      );
      const createdPayment = await db.workforcePayrollPayment.create({
        data: {
          recordId: saved.id,
          amount,
          paymentMode,
          paidAt,
          remark,
        },
      });
      await savePaymentCover(createdPayment.id, from, to, db, clientRequestId);
      await writePayrollCashMovementTx(db, saved, bankAccount.accountId);

      if (!isMonthlyWorkforce(worker)) {
        const after = await loadWorkerPayrollContext([workforceId], siteKey, from, to, db);
        const afterRaw = after.rawPointages.filter((p) => {
          if (siteKey && trancheSpecified && String(p.tranche || '') !== trancheKey) return false;
          return true;
        });
        const afterPointages = (await attachOvertimeHours(afterRaw, db)).map((p) => ({
          ...p,
          bonus: resolvedOvertimeAmount(p, worker.dailySalary || 0),
        }));
        const afterExtras = await listPayrollExtras({
          workforceId,
          chantierId: siteKey || undefined,
          tranche: siteKey && trancheSpecified ? trancheKey : undefined,
          from: after.spanFrom,
          to: after.spanTo,
        }, db);
        const rate = roundSalaryAmount(worker.dailySalary);
        const verified = settleDailyPayroll({
          days: afterPointages.map((p) => ({
            date: p.date,
            totalDay: p.totalDay,
            rate: rate > 0 ? rate : Number(p.dayRate) || 0,
            bonus: p.bonus,
            advance: p.advance,
            chantierId: p.chantierId,
          })),
          payments: after.paymentsByWorker.get(workforceId) || [],
          extras: afterExtras.map((row) => ({
            date: new Date(row.occurredAt),
            kind: row.kind,
            amount: row.amount,
            chantierId: row.chantierId,
          })),
          viewFrom: from,
          viewTo: to,
          chantierId: siteKey || undefined,
        });
        const applied = roundMoneyAmount(remainingBefore - verified.remaining);
        if (verified.remaining < -0.01 || applied > amount + 0.01 || amount > remainingBefore + 0.01) {
          throw new PayrollPayError(409, 'Le reste dû a changé pendant l’enregistrement. Réessayez.');
        }
      }
      return saved;
    }, { maxWait: 20000, timeout: 20000 });
  } catch (err) {
    if (err instanceof PayrollPayError) return res.status(err.status).json({ message: err.message });
    if (isSqliteBusy(err)) {
      return res.status(409).json({ message: 'Un autre paiement est en cours pour cet ouvrier. Réessayez.' });
    }
    const text = err instanceof Error ? err.message : String(err);
    if (/UNIQUE constraint failed|clientRequestId/i.test(text)) {
      return res.status(409).json({ message: 'Cette demande de paiement a déjà été enregistrée' });
    }
    throw err;
  }

  try {
    await syncWorkforcePayrollMovement(record, req);
  } catch (err) {
    console.error('Caisse paie : reprise après paiement', err);
  }
  let cash = await inspectPayrollCashMovement(record.id, record.amountPaid);
  if (cash.missing || cash.mismatch) {
    try {
      await syncWorkforcePayrollMovement(record, req);
    } catch (err) {
      console.error('Caisse paie : seconde reprise', err);
    }
    cash = await inspectPayrollCashMovement(record.id, record.amountPaid);
  }
  if (cash.missing || cash.duplicate || cash.mismatch) {
    await audit(
      req,
      'caisse_ecart',
      'WorkforcePayrollRecord',
      record.id,
      cash.duplicate
        ? 'Mouvement de caisse en double détecté'
        : cash.missing
          ? 'Mouvement de caisse manquant après paiement'
          : 'Montant de caisse différent du salaire payé',
    );
    return res.status(500).json({
      message: cash.duplicate
        ? 'Paiement enregistré, mais plusieurs mouvements de caisse ont été détectés. Validation manuelle requise.'
        : 'Paiement enregistré, mais le mouvement de caisse n’a pas pu être confirmé. Réessayez la synchronisation.',
      payrollId: record.id,
      cash,
    });
  }
  await audit(
    req,
    'décaissement',
    'WorkforcePayrollRecord',
    record.id,
    `${worker.firstName} ${worker.lastName} — ${amount.toLocaleString('fr-MA')} MAD`,
  );

  res.json(record);
});

router.get('/salaries/:workforceId/payments', async (req, res) => {
  const workforceId = String(req.params.workforceId);
  const periodYear = Number(req.query.periodYear) || new Date().getFullYear();
  const periodMonth = Number(req.query.periodMonth) || new Date().getMonth() + 1;
  const chantierId = String(req.query.chantierId || '').trim();
  const worker = await prisma.workforce.findUnique({ where: { id: workforceId }, select: { id: true } });
  if (!worker) return res.status(404).json({ message: 'Ouvrier introuvable' });

  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');
  const allPeriods = String(req.query.all || '') === '1';
  const range = !allPeriods && (dateFrom || dateTo) ? parseDateRange(dateFrom || undefined, dateTo || undefined) : null;
  const records = await prisma.workforcePayrollRecord.findMany({
    where: {
      workforceId,
      ...(range || allPeriods ? {} : { periodYear, periodMonth }),
      ...(chantierId ? { OR: [{ chantierId }, { chantierId: '' }] } : {}),
    },
    include: { payments: { orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }] } },
    orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }],
  });
  const paymentIds = records.flatMap((record) => record.payments.map((payment) => payment.id));
  const covers = range ? await loadPaymentCovers(paymentIds) : new Map();

  const overlaps = (payment: { dateFrom?: Date | null; dateTo?: Date | null }, record: { periodYear: number; periodMonth: number }) => {
    if (!range) return true;
    return coversOverlap({
      amount: 0,
      paidAt: new Date(),
      dateFrom: payment.dateFrom || null,
      dateTo: payment.dateTo || null,
      periodYear: record.periodYear,
      periodMonth: record.periodMonth,
    }, range.from, range.to);
  };

  const items = records.flatMap((record) => {
    if (record.payments.length) {
      return record.payments.filter((payment) => overlaps(covers.get(payment.id) || {}, record)).map((payment) => ({
        id: payment.id as string | null,
        recordId: record.id,
        amount: roundMoneyAmount(payment.amount),
        paidAt: payment.paidAt as Date | null,
        paymentMode: payment.paymentMode,
        remark: payment.remark,
        chantierId: record.chantierId || '',
        tranche: record.tranche || '',
        legacy: false,
      }));
    }
    if (payrollRecordPaid(record) <= 0) return [];
    if (!overlaps({}, record)) return [];
    return [{
      id: null as string | null,
      recordId: record.id,
      amount: payrollRecordPaid(record),
      paidAt: record.paidAt,
      paymentMode: record.paymentMode,
      remark: record.remark,
      chantierId: record.chantierId || '',
      tranche: record.tranche || '',
      legacy: true,
    }];
  });

  const pointageAdvances = await prisma.pointage.findMany({
    where: { workforceId, advance: { gt: 0 } },
    include: { chantier: { select: { id: true, name: true } } },
    orderBy: { date: 'desc' },
  });
  const extras = (await listPayrollExtras({ workforceId })).filter((row) => row.kind === 'advance' && Number(row.amount) > 0);
  const extraSiteIds = [...new Set(extras.map((row) => row.chantierId).filter(Boolean))];
  const extraSites = extraSiteIds.length
    ? await prisma.chantier.findMany({ where: { id: { in: extraSiteIds } }, select: { id: true, name: true } })
    : [];
  const extraSiteName = new Map(extraSites.map((site) => [site.id, site.name]));
  const advances = [
    ...pointageAdvances.map((row) => ({
      id: row.id,
      source: 'pointage' as const,
      amount: roundMoneyAmount(row.advance),
      date: row.date,
      chantierId: row.chantierId || '',
      chantierName: row.chantier?.name || '',
      remark: null as string | null,
    })),
    ...extras.map((row) => ({
      id: row.id,
      source: 'adjustment' as const,
      amount: roundMoneyAmount(Number(row.amount) || 0),
      date: row.occurredAt,
      chantierId: row.chantierId || '',
      chantierName: extraSiteName.get(row.chantierId) || '',
      remark: row.remark,
    })),
  ];

  res.json({ items, advances });
});

router.put('/salaries/payments/:payId', async (req, res) => {
  const payId = String(req.params.payId);
  const amount = roundMoneyAmount(Number(req.body.amount));
  const paidAt = requiredPaymentDate(req.body.paidAt);
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ message: 'Montant invalide' });
  if (!paidAt) return res.status(400).json({ message: 'La date du paiement est obligatoire' });
  const payment = await prisma.workforcePayrollPayment.findUnique({ where: { id: payId } });
  if (!payment) return res.status(404).json({ message: 'Paiement introuvable' });
  await prisma.workforcePayrollPayment.update({
    where: { id: payId },
    data: {
      amount,
      paidAt,
      paymentMode: req.body.paymentMode != null ? String(req.body.paymentMode) : payment.paymentMode,
      remark: req.body.remark !== undefined ? (req.body.remark ? String(req.body.remark) : null) : payment.remark,
    },
  });
  const updated = await recomputePayrollPaid(payment.recordId, req);
  await audit(req, 'modification', 'WorkforcePayrollPayment', payId, `${amount.toLocaleString('fr-MA')} MAD`);
  res.json(updated);
});

router.delete('/salaries/payments/:payId', async (req, res) => {
  const payId = String(req.params.payId);
  const payment = await prisma.workforcePayrollPayment.findUnique({ where: { id: payId } });
  if (!payment) return res.status(404).json({ message: 'Paiement introuvable' });
  await prisma.workforcePayrollPayment.delete({ where: { id: payId } });
  const updated = await recomputePayrollPaid(payment.recordId, req);
  await audit(req, 'suppression', 'WorkforcePayrollPayment', payId, `${payment.amount.toLocaleString('fr-MA')} MAD`);
  res.json(updated || { ok: true });
});

router.put('/salaries/records/:recordId', async (req, res) => {
  const recordId = String(req.params.recordId);
  const amount = roundMoneyAmount(Number(req.body.amount));
  const paidAt = requiredPaymentDate(req.body.paidAt);
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ message: 'Montant invalide' });
  if (!paidAt) return res.status(400).json({ message: 'La date du paiement est obligatoire' });
  const record = await prisma.workforcePayrollRecord.findUnique({ where: { id: recordId } });
  if (!record) return res.status(404).json({ message: 'Paiement introuvable' });
  const childCount = await prisma.workforcePayrollPayment.count({ where: { recordId } });
  if (childCount > 0) return res.status(400).json({ message: 'Modifiez chaque paiement de l\'historique' });
  const remaining = Math.max(0, roundMoneyAmount(record.netDue - amount));
  const updated = await prisma.workforcePayrollRecord.update({
    where: { id: recordId },
    data: {
      amountPaid: amount,
      remaining,
      status: salaryPayStatus(record.netDue, amount, remaining),
      paymentMode: req.body.paymentMode != null ? String(req.body.paymentMode) : record.paymentMode,
      paidAt,
      remark: req.body.remark !== undefined ? (req.body.remark ? String(req.body.remark) : null) : record.remark,
    },
    include: { workforce: { select: { firstName: true, lastName: true, reference: true } } },
  });
  await syncWorkforcePayrollMovement(updated, req);
  await audit(req, 'modification', 'WorkforcePayrollRecord', recordId, `${amount.toLocaleString('fr-MA')} MAD`);
  res.json(updated);
});

router.delete('/salaries/records/:recordId', async (req, res) => {
  const recordId = String(req.params.recordId);
  const record = await prisma.workforcePayrollRecord.findUnique({ where: { id: recordId } });
  if (!record) return res.status(404).json({ message: 'Paiement introuvable' });
  const childCount = await prisma.workforcePayrollPayment.count({ where: { recordId } });
  if (childCount > 0) return res.status(400).json({ message: 'Supprimez chaque paiement de l\'historique' });
  const updated = await prisma.workforcePayrollRecord.update({
    where: { id: recordId },
    data: {
      amountPaid: 0,
      remaining: Math.max(0, record.netDue),
      status: record.netDue > 0 ? 'pending' : 'pending',
      paidAt: null,
    },
    include: { workforce: { select: { firstName: true, lastName: true, reference: true } } },
  });
  await syncWorkforcePayrollMovement(updated, req);
  await audit(req, 'suppression', 'WorkforcePayrollRecord', recordId, `${record.amountPaid.toLocaleString('fr-MA')} MAD`);
  res.json(updated);
});

router.put('/:id/payroll-payments/:payId', async (req, res) => {
  const chantierId = String(req.params.id);
  const payId = String(req.params.payId);
  const amount = Number(req.body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ message: 'Montant invalide' });
  }
  try {
    const payment = await prisma.workforcePayrollPayment.findUnique({
      where: { id: payId },
      include: { record: true },
    });
    if (!payment) return res.status(404).json({ message: 'Paiement introuvable' });
    if (payment.record.chantierId && payment.record.chantierId !== chantierId) {
      return res.status(404).json({ message: 'Paiement introuvable' });
    }
    await prisma.workforcePayrollPayment.update({
      where: { id: payId },
      data: {
        amount,
        paymentMode: req.body.paymentMode != null ? String(req.body.paymentMode) : payment.paymentMode,
        paidAt: req.body.paidAt != null ? paymentInstant(req.body.paidAt) : payment.paidAt,
        remark: req.body.remark !== undefined ? (req.body.remark ? String(req.body.remark) : null) : payment.remark,
      },
    });
    const updated = await recomputePayrollPaid(payment.recordId, req);
    await audit(req, 'modification', 'WorkforcePayrollPayment', payId, `${amount.toLocaleString('fr-MA')} MAD`);
    res.json(updated);
  } catch (err) {
    console.error('PUT payroll-payments', err);
    res.status(500).json({ message: 'Impossible de modifier ce paiement' });
  }
});

router.delete('/:id/payroll-payments/:payId', async (req, res) => {
  const chantierId = String(req.params.id);
  const payId = String(req.params.payId);
  try {
    const payment = await prisma.workforcePayrollPayment.findUnique({
      where: { id: payId },
      include: { record: true },
    });
    if (!payment) return res.status(404).json({ message: 'Paiement introuvable' });
    if (payment.record.chantierId && payment.record.chantierId !== chantierId) {
      return res.status(404).json({ message: 'Paiement introuvable' });
    }
    await prisma.workforcePayrollPayment.delete({ where: { id: payId } });
    const updated = await recomputePayrollPaid(payment.recordId, req);
    await audit(req, 'suppression', 'WorkforcePayrollPayment', payId, `${payment.amount.toLocaleString('fr-MA')} MAD`);
    res.json(updated);
  } catch (err) {
    console.error('DELETE payroll-payments', err);
    res.status(500).json({ message: 'Impossible de supprimer ce paiement' });
  }
});

router.post('/:id/payroll-adjustments', async (req, res) => {
  const chantierId = String(req.params.id);
  const workforceId = String(req.body.workforceId || '');
  const kind = String(req.body.kind || '');
  const amount = Number(req.body.amount);
  const tranche = String(req.body.tranche || '').trim();
  if (!workforceId || (kind !== 'bonus' && kind !== 'advance')) {
    return res.status(400).json({ message: 'Type invalide' });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ message: 'Montant invalide' });
  }
  const occurredAt = paymentInstant(req.body.occurredAt);
  const periodYear = Number(req.body.periodYear) || occurredAt.getFullYear();
  const periodMonth = Number(req.body.periodMonth) || occurredAt.getMonth() + 1;
  try {
    const id = randomUUID().replace(/-/g, '').slice(0, 25);
    const remark = req.body.remark ? String(req.body.remark) : null;
    const now = new Date().toISOString();
    await prisma.$executeRawUnsafe(
      `INSERT INTO WorkforcePayrollAdjustment
        (id, workforceId, chantierId, tranche, periodYear, periodMonth, kind, amount, occurredAt, remark, createdAt, updatedAt)
       VALUES (
         ${sqlQuote(id)}, ${sqlQuote(workforceId)}, ${sqlQuote(chantierId)}, ${sqlQuote(tranche)},
         ${periodYear}, ${periodMonth}, ${sqlQuote(kind)}, ${amount},
         ${sqlQuote(occurredAt.toISOString())}, ${remark == null ? 'NULL' : sqlQuote(remark)},
         ${sqlQuote(now)}, ${sqlQuote(now)}
       )`,
    );
    const row = await getPayrollExtra(id);
    if (kind === 'advance') await syncSavedPayrollAdvance(id, req);
    await audit(req, 'creation', 'WorkforcePayrollAdjustment', id, `${kind} ${amount.toLocaleString('fr-MA')} MAD`);
    res.status(201).json(row);
  } catch (err) {
    console.error('POST payroll-adjustments', err);
    res.status(500).json({ message: 'Impossible d\'ajouter cette ligne' });
  }
});

router.put('/:id/payroll-adjustments/:adjId', async (req, res) => {
  const chantierId = String(req.params.id);
  const adjId = String(req.params.adjId);
  const amount = Number(req.body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ message: 'Montant invalide' });
  }
  try {
    const existing = await getPayrollExtra(adjId);
    if (!existing || existing.chantierId !== chantierId) {
      return res.status(404).json({ message: 'Ligne introuvable' });
    }
    const occurredAt = req.body.occurredAt != null ? paymentInstant(req.body.occurredAt) : new Date(existing.occurredAt);
    const remark = req.body.remark !== undefined
      ? (req.body.remark ? String(req.body.remark) : null)
      : existing.remark;
    await prisma.$executeRawUnsafe(
      `UPDATE WorkforcePayrollAdjustment SET
         amount = ${amount},
         occurredAt = ${sqlQuote(occurredAt.toISOString())},
         remark = ${remark == null ? 'NULL' : sqlQuote(remark)},
         periodYear = ${occurredAt.getFullYear()},
         periodMonth = ${occurredAt.getMonth() + 1},
         updatedAt = ${sqlQuote(new Date().toISOString())}
       WHERE id = ${sqlQuote(adjId)}`,
    );
    const row = await getPayrollExtra(adjId);
    if (existing.kind === 'advance') await syncSavedPayrollAdvance(adjId, req);
    await audit(req, 'modification', 'WorkforcePayrollAdjustment', adjId, `${existing.kind} ${amount.toLocaleString('fr-MA')} MAD`);
    res.json(row);
  } catch (err) {
    console.error('PUT payroll-adjustments', err);
    res.status(500).json({ message: 'Impossible de modifier cette ligne' });
  }
});

router.delete('/:id/payroll-adjustments/:adjId', async (req, res) => {
  const chantierId = String(req.params.id);
  const adjId = String(req.params.adjId);
  try {
    const existing = await getPayrollExtra(adjId);
    if (!existing || existing.chantierId !== chantierId) {
      return res.status(404).json({ message: 'Ligne introuvable' });
    }
    await prisma.$executeRawUnsafe(`DELETE FROM WorkforcePayrollAdjustment WHERE id = ${sqlQuote(adjId)}`);
    if (existing.kind === 'advance') await removeWorkforceAdvanceMovement('adjustment', adjId);
    await audit(req, 'suppression', 'WorkforcePayrollAdjustment', adjId, `${existing.kind} ${existing.amount.toLocaleString('fr-MA')} MAD`);
    res.json({ ok: true });
  } catch (err) {
    console.error('DELETE payroll-adjustments', err);
    res.status(500).json({ message: 'Impossible de supprimer cette ligne' });
  }
});

router.put('/:id/payroll-records/:recordId', async (req, res) => {
  const chantierId = String(req.params.id);
  const recordId = String(req.params.recordId);
  const amount = Number(req.body.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ message: 'Montant invalide' });
  }
  const record = await prisma.workforcePayrollRecord.findUnique({ where: { id: recordId } });
  if (!record) return res.status(404).json({ message: 'Paiement introuvable' });
  if (record.chantierId && record.chantierId !== chantierId) {
    return res.status(404).json({ message: 'Paiement introuvable' });
  }
  let childCount = 0;
  try {
    childCount = await prisma.workforcePayrollPayment.count({ where: { recordId } });
  } catch {
    childCount = 0;
  }
  if (childCount > 0) {
    return res.status(400).json({ message: 'Modifiez chaque paiement de l\'historique' });
  }
  const remaining = Math.max(0, record.netDue - amount);
  const status = remaining <= 0 && record.netDue > 0 ? 'paid' : amount > 0 ? 'partial' : 'pending';
  const updated = await prisma.workforcePayrollRecord.update({
    where: { id: recordId },
    data: {
      amountPaid: amount,
      remaining,
      status,
      paymentMode: req.body.paymentMode != null ? String(req.body.paymentMode) : record.paymentMode,
      paidAt: req.body.paidAt != null ? paymentInstant(req.body.paidAt) : record.paidAt,
      remark: req.body.remark !== undefined ? (req.body.remark ? String(req.body.remark) : null) : record.remark,
    },
    include: { workforce: { select: { firstName: true, lastName: true, reference: true } } },
  });
  await syncWorkforcePayrollMovement(updated, req);
  await audit(req, 'modification', 'WorkforcePayrollRecord', recordId, `${amount.toLocaleString('fr-MA')} MAD`);
  res.json(updated);
});

router.delete('/:id/payroll-records/:recordId', async (req, res) => {
  const chantierId = String(req.params.id);
  const recordId = String(req.params.recordId);
  const record = await prisma.workforcePayrollRecord.findUnique({ where: { id: recordId } });
  if (!record) return res.status(404).json({ message: 'Paiement introuvable' });
  if (record.chantierId && record.chantierId !== chantierId) {
    return res.status(404).json({ message: 'Paiement introuvable' });
  }
  let childCount = 0;
  try {
    childCount = await prisma.workforcePayrollPayment.count({ where: { recordId } });
  } catch {
    childCount = 0;
  }
  if (childCount > 0) {
    return res.status(400).json({ message: 'Supprimez chaque paiement de l\'historique' });
  }
  const updated = await prisma.workforcePayrollRecord.update({
    where: { id: recordId },
    data: {
      amountPaid: 0,
      remaining: Math.max(0, record.netDue),
      status: record.netDue > 0 ? 'pending' : 'pending',
      paidAt: null,
    },
    include: { workforce: { select: { firstName: true, lastName: true, reference: true } } },
  });
  await syncWorkforcePayrollMovement(updated, req);
  await audit(req, 'suppression', 'WorkforcePayrollRecord', recordId, `${record.amountPaid.toLocaleString('fr-MA')} MAD`);
  res.json(updated);
});

router.get('/:id/payroll-lines', async (req, res) => {
  const chantierId = String(req.params.id);
  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');
  const category = String(req.query.category || '').trim();
  const excludeCategory = String(req.query.excludeCategory || '').trim();
  const { from, to } = parseDateRange(dateFrom, dateTo);
  const py = from ? from.getFullYear() : new Date().getFullYear();
  const pm = from ? from.getMonth() + 1 : new Date().getMonth() + 1;

  const chantier = await prisma.chantier.findUnique({
    where: { id: chantierId },
    select: { id: true, name: true },
  });
  if (!chantier) return res.status(404).json({ message: 'Chantier introuvable' });

  const categoryWhere = category
    ? { category }
    : excludeCategory
      ? { OR: [{ category: null }, { category: '' }, { category: { not: excludeCategory } }] }
      : {};

  const [pointageRows, assignments] = await Promise.all([
    prisma.pointage.findMany({
      where: {
        chantierId,
        ...(from || to
          ? { date: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } }
          : {}),
        workforce: categoryWhere,
      },
      include: {
        session: { select: { remark: true } },
        workforce: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            category: true,
            dailySalary: true,
            monthlySalary: true,
            salaryPeriod: true,
            contractType: true,
          },
        },
      },
    }),
    prisma.workforceAssignment.findMany({
      where: { chantierId },
      select: { workforceId: true, tranche: true, functionRole: true },
    }),
  ]);

  const pointages = (await attachOvertimeHours(pointageRows)).map((p) => ({
    ...p,
    bonus: resolvedOvertimeAmount(p, p.workforce.dailySalary || 0),
  }));

  function taskFor(workforceId: string, tranche: string, category: string | null) {
    const rows = assignments.filter((row) => row.workforceId === workforceId);
    const exact = rows.find((row) => String(row.tranche || '') === tranche && row.functionRole);
    const any = rows.find((row) => row.functionRole);
    return exact?.functionRole || any?.functionRole || category || '';
  }

  type DayLine = {
    id: string;
    date: Date;
    tranche: string;
    task: string;
    remark: string;
    days: number;
    hours: number;
    rate: number;
    brut: number;
    advance: number;
    bonus: number;
    net: number;
    validated: boolean;
  };
  type Bucket = {
    workforceId: string;
    firstName: string;
    lastName: string;
    category: string | null;
    monthly: boolean;
    tranche: string;
    task: string;
    totalDays: number;
    advances: number;
    bonuses: number;
    brut: number;
    days: DayLine[];
  };
  const buckets = new Map<string, Bucket>();
  for (const p of pointages) {
    if (isMonthlyWorkforce(p.workforce)) continue;
    const tranche = String(p.tranche || '');
    const key = `${p.workforceId}::${tranche}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        workforceId: p.workforce.id,
        firstName: p.workforce.firstName,
        lastName: p.workforce.lastName,
        category: p.workforce.category,
        monthly: false,
        tranche,
        task: taskFor(p.workforce.id, tranche, p.workforce.category),
        totalDays: 0,
        advances: 0,
        bonuses: 0,
        brut: 0,
        days: [],
      };
      buckets.set(key, bucket);
    }
    const rate = pointageRate(p, roundSalaryAmount(p.workforce.dailySalary || 0));
    const brut = p.totalDay * rate;
    bucket.totalDays += p.totalDay;
    bucket.advances += p.advance;
    bucket.bonuses += p.bonus;
    bucket.brut += brut;
    bucket.days.push({
      id: p.id,
      date: p.date,
      tranche,
      task: bucket.task,
      remark: p.session?.remark || '',
      days: p.totalDay,
      hours: p.hours,
      rate,
      brut,
      advance: p.advance,
      bonus: p.bonus,
      net: brut + p.bonus - p.advance,
      validated: p.validated,
    });
  }

  const monthlyWorkers = await prisma.workforce.findMany({
    where: {
      salaryPeriod: 'mois',
      assignments: { some: { chantierId } },
      ...categoryWhere,
    },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      category: true,
      monthlySalary: true,
    },
  });
  for (const w of monthlyWorkers) {
    const key = `${w.id}::`;
    if (buckets.has(key)) continue;
    buckets.set(key, {
      workforceId: w.id,
      firstName: w.firstName,
      lastName: w.lastName,
      category: w.category,
      monthly: true,
      tranche: '',
      task: taskFor(w.id, '', w.category),
      totalDays: 0,
      advances: 0,
      bonuses: 0,
      brut: roundSalaryAmount(Number(w.monthlySalary) || 0),
      days: [],
    });
  }

  const ids = [...new Set([...buckets.values()].map((b) => b.workforceId))];
  let records: Array<{
    id: string;
    workforceId: string;
    chantierId: string;
    tranche: string | null;
    periodYear: number;
    periodMonth: number;
    amountPaid: number;
    paymentMode: string | null;
    paidAt: Date | null;
    remark: string | null;
    payments?: Array<{ id: string; amount: number; paidAt: Date; paymentMode: string | null; remark: string | null }>;
  }> = [];
  if (ids.length) {
    try {
      records = await prisma.workforcePayrollRecord.findMany({
        where: { workforceId: { in: ids } },
        include: { payments: { orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }] } },
      });
    } catch {
      records = await prisma.workforcePayrollRecord.findMany({
        where: { workforceId: { in: ids } },
      });
    }
  }

  const extras = ids.length
    ? await listPayrollExtras({
        workforceIds: ids,
        chantierId,
        from,
        to,
      })
    : [];
  for (const row of extras) {
    const key = `${row.workforceId}::${row.tranche || ''}`;
    const bucket = buckets.get(key);
    if (!bucket) continue;
    if (row.kind === 'bonus') bucket.bonuses += row.amount;
    else if (row.kind === 'advance') bucket.advances += row.amount;
  }

  const presentIds = new Set([...buckets.values()].map((b) => b.workforceId));
  const recordOverlapsView = (record: { periodYear: number; periodMonth: number }) => {
    const start = new Date(record.periodYear, record.periodMonth - 1, 1);
    const end = new Date(record.periodYear, record.periodMonth, 0, 23, 59, 59, 999);
    if (from && end < from) return false;
    if (to && start > to) return false;
    return true;
  };
  const paidMissingIds = [...new Set(
    records
      .filter((r) => payrollRecordPaid(r) > 0 && recordOverlapsView(r) && (r.chantierId === chantierId || !String(r.chantierId || '')))
      .map((r) => r.workforceId)
      .filter((id) => !presentIds.has(id)),
  )];
  if (paidMissingIds.length) {
    const paidWorkers = await prisma.workforce.findMany({
      where: { id: { in: paidMissingIds }, ...categoryWhere },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        category: true,
        monthlySalary: true,
        salaryPeriod: true,
        contractType: true,
      },
    });
    for (const w of paidWorkers) {
      const monthly = isMonthlyWorkforce(w);
      buckets.set(`${w.id}::`, {
        workforceId: w.id,
        firstName: w.firstName,
        lastName: w.lastName,
        category: w.category,
        monthly,
        tranche: '',
        task: taskFor(w.id, '', w.category),
        totalDays: 0,
        advances: 0,
        bonuses: 0,
        brut: monthly ? roundSalaryAmount(Number(w.monthlySalary) || 0) : 0,
        days: [],
      });
    }
  }

  const payrollContext = ids.length ? await loadWorkerPayrollContext(ids, chantierId, from, to) : null;
  const settledByWorker = new Map<string, ReturnType<typeof settleDailyPayroll>>();
  if (payrollContext) {
    const settleWorkers = await prisma.workforce.findMany({
      where: { id: { in: ids } },
      select: { id: true, dailySalary: true, salaryPeriod: true, contractType: true },
    });
    const settlePointages = await attachOvertimeHours(payrollContext.rawPointages);
    const settleExtras = await listPayrollExtras({
      workforceIds: ids,
      chantierId,
      from: payrollContext.spanFrom,
      to: payrollContext.spanTo,
    });
    for (const worker of settleWorkers) {
      if (isMonthlyWorkforce(worker)) continue;
      const daily = roundSalaryAmount(worker.dailySalary);
      settledByWorker.set(worker.id, settleDailyPayroll({
        days: settlePointages.filter((p) => p.workforceId === worker.id).map((p) => ({
          date: p.date,
          totalDay: p.totalDay,
          rate: daily > 0 ? daily : Number(p.dayRate) || 0,
          bonus: resolvedOvertimeAmount(p, daily),
          advance: p.advance,
          chantierId: p.chantierId,
        })),
        payments: payrollContext.paymentsByWorker.get(worker.id) || [],
        extras: settleExtras.filter((row) => row.workforceId === worker.id).map((row) => ({
          date: new Date(row.occurredAt),
          kind: row.kind,
          amount: row.amount,
          chantierId: row.chantierId,
        })),
        viewFrom: from,
        viewTo: to,
        chantierId,
      }));
    }
  }

  const lines = [...buckets.values()]
    .map((b) => {
      const brutRound = b.monthly ? roundSalaryAmount(b.brut) : roundMoneyAmount(b.brut);
      const bonusRound = roundMoneyAmount(b.bonuses);
      const advanceRound = roundMoneyAmount(b.advances);
      const dueRound = Math.max(0, roundMoneyAmount(brutRound + bonusRound - advanceRound));
      const own = records.filter((r) => r.workforceId === b.workforceId && r.periodYear === py && r.periodMonth === pm && r.chantierId === (b.monthly ? '' : chantierId));
      const record = own.find((r) => String(r.tranche || '') === (b.monthly ? '' : b.tranche));
      const settled = settledByWorker.get(b.workforceId);
      const workerPaid = settled
        ? settled.amountPaid
        : roundMoneyAmount(records
          .filter((r) => r.workforceId === b.workforceId && r.periodYear === py && r.periodMonth === pm && (b.monthly
            ? !String(r.chantierId || '')
            : r.chantierId === chantierId || !String(r.chantierId || '')))
          .reduce((s, r) => s + payrollRecordPaid(r), 0));
      const workerDue = settled
        ? settled.netDue
        : [...buckets.values()]
          .filter((row) => row.workforceId === b.workforceId)
          .reduce((s, row) => {
            const brut = row.monthly ? roundSalaryAmount(row.brut) : roundMoneyAmount(row.brut);
            return s + Math.max(0, roundMoneyAmount(brut + roundMoneyAmount(row.bonuses) - roundMoneyAmount(row.advances)));
          }, 0);
      const paid = workerDue > 0
        ? roundMoneyAmount(workerPaid * (dueRound / workerDue))
        : (workerPaid > 0 ? workerPaid : 0);
      const remaining = Math.max(0, roundMoneyAmount(dueRound - paid));
      const status = salaryPayStatus(dueRound, paid, remaining);
      const ledger = (record?.payments || []).map((p) => ({
        id: p.id,
        recordId: record?.id,
        amount: roundMoneyAmount(p.amount),
        paidAt: p.paidAt,
        paymentMode: p.paymentMode,
        tranche: record?.tranche,
        remark: p.remark,
      }));
      const payments = ledger.length
        ? ledger
        : own
          .filter((r) => payrollRecordPaid(r) > 0 && (!String(r.tranche || '') || String(r.tranche || '') === (b.monthly ? '' : b.tranche)))
          .map((r) => ({
            recordId: r.id,
            amount: payrollRecordPaid(r),
            paidAt: r.paidAt,
            paymentMode: r.paymentMode,
            tranche: r.tranche,
            remark: r.remark,
          }));
      return {
        id: `${b.workforceId}::${b.tranche}`,
        workforceId: b.workforceId,
        firstName: b.firstName,
        lastName: b.lastName,
        category: b.category,
        monthly: b.monthly,
        chantierName: chantier.name,
        tranche: b.tranche,
        task: b.task,
        totalDays: b.totalDays,
        advances: advanceRound,
        bonuses: bonusRound,
        brut: brutRound,
        netDue: dueRound,
        amountPaid: paid,
        remaining,
        status,
        paymentMode: record?.paymentMode || null,
        paidAt: record?.paidAt || null,
        remark: record?.remark || null,
        payments,
        adjustments: extras
          .filter((row) => row.workforceId === b.workforceId && String(row.tranche || '') === b.tranche)
          .map((row) => ({
            id: row.id,
            kind: row.kind,
            amount: roundSalaryAmount(row.amount),
            occurredAt: row.occurredAt,
            remark: row.remark,
          })),
        days: b.days
          .slice()
          .sort((a, c) => c.date.getTime() - a.date.getTime()),
      };
    })
    .sort((a, b) => a.lastName.localeCompare(b.lastName, 'fr') || a.tranche.localeCompare(b.tranche, 'fr'));

  const totals = lines.reduce(
    (s, line) => ({
      totalDays: s.totalDays + line.totalDays,
      advances: s.advances + line.advances,
      remaining: s.remaining + line.remaining,
    }),
    { totalDays: 0, advances: 0, remaining: 0 },
  );

  res.json({ periodYear: py, periodMonth: pm, lines, totals });
});

router.get('/salaries/:workforceId', async (req, res) => {
  const workforceId = String(req.params.workforceId);
  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');
  const { from, to } = parseDateRange(dateFrom, dateTo);

  const worker = await prisma.workforce.findUnique({
    where: { id: workforceId },
    include: { assignments: { include: { chantier: true }, take: 3 } },
  });
  if (!worker) return res.status(404).json({ message: 'Ouvrier introuvable' });

  const pointages = await prisma.pointage.findMany({
    where: {
      workforceId,
      ...(from || to
        ? {
            date: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lte: to } : {}),
            },
          }
        : {}),
    },
    include: { chantier: { select: { id: true, name: true } } },
    orderBy: { date: 'desc' },
  });

  const salary = computeWorkerPeriodSalary(worker, pointages);
  let settled = null as null | ReturnType<typeof settleDailyPayroll>;
  let coveragePayments: PayrollCoverPayment[] = [];
  if (!isMonthlyWorkforce(worker)) {
    const context = await loadWorkerPayrollContext([workforceId], '', from, to);
    coveragePayments = context.paymentsByWorker.get(workforceId) || [];
    const spanPointages = (await attachOvertimeHours(context.rawPointages)).map((p) => ({
      ...p,
      bonus: resolvedOvertimeAmount(p, worker.dailySalary || 0),
    }));
    const extras = await listPayrollExtras({
      workforceId,
      from: context.spanFrom,
      to: context.spanTo,
    });
    const rate = roundSalaryAmount(worker.dailySalary);
    settled = settleDailyPayroll({
      days: spanPointages.map((p) => ({
        date: p.date,
        totalDay: p.totalDay,
        rate: rate > 0 ? rate : Number(p.dayRate) || 0,
        bonus: p.bonus,
        advance: p.advance,
        chantierId: p.chantierId,
      })),
      payments: context.paymentsByWorker.get(workforceId) || [],
      extras: extras.map((row) => ({
        date: new Date(row.occurredAt),
        kind: row.kind,
        amount: row.amount,
        chantierId: row.chantierId,
      })),
      viewFrom: from,
      viewTo: to,
    });
  }
  let amountPaid = settled ? settled.amountPaid : 0;
  let remaining = settled ? settled.remaining : 0;
  let netDue = settled ? settled.netDue : salary.net;
  if (isMonthlyWorkforce(worker)) {
    const periodYear = (from || new Date()).getFullYear();
    const periodMonth = (from || new Date()).getMonth() + 1;
    const records = await prisma.workforcePayrollRecord.findMany({
      where: { workforceId, periodYear, periodMonth },
      include: { payments: { select: { amount: true } } },
    });
    amountPaid = roundMoneyAmount(records.reduce((sum, record) => sum + payrollRecordPaid(record), 0));
    netDue = Math.max(0, roundMoneyAmount(salary.net));
    remaining = Math.max(0, roundMoneyAmount(netDue - amountPaid));
  }

  res.json({
    worker,
    salary: {
      ...salary,
      ...(settled || {}),
      net: netDue,
      netDue,
      amountPaid,
      remaining,
      dailySalary: roundSalaryAmount(worker.dailySalary),
      monthlySalary: roundSalaryAmount(worker.monthlySalary),
      salaryPeriod: salary.salaryPeriod,
      coverageReview: settled && legacyPartialNeedsReview(
        coveragePayments,
        settled.netDue,
        settled.remaining,
        from,
        to,
      ) ? 'manual' : null,
    },
    pointages: isMonthlyWorkforce(worker) ? [] : pointages,
  });
});

router.get('/pointage/stats', async (req, res) => {
  const where = await buildPointageWhere({
    dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : null,
    dateTo: req.query.dateTo ? String(req.query.dateTo) : null,
    chantierId: String(req.query.chantierId || ''),
    workforceId: String(req.query.workforceId || ''),
    validated: String(req.query.validated || ''),
    tranche: String(req.query.tranche || ''),
    category: String(req.query.category || ''),
    excludeCategory: String(req.query.excludeCategory || ''),
  });

  const [total, validatedCount, agg, rows] = await Promise.all([
    prisma.pointage.count({ where }),
    prisma.pointage.count({ where: { AND: [...(where.AND as object[]), { validated: true }] } }),
    prisma.pointage.aggregate({ where, _sum: { totalDay: true, advance: true, bonus: true } }),
    prisma.pointage.findMany({
      where,
      include: { workforce: { select: { dailySalary: true } } },
    }),
  ]);

  const estimatedCost = rows.reduce(
    (s, p) => s + pointageBrut(p, p.workforce?.dailySalary || 0),
    0
  );

  res.json({
    total,
    validated: validatedCount,
    pending: total - validatedCount,
    totalDays: agg._sum.totalDay || 0,
    advances: agg._sum.advance || 0,
    bonuses: agg._sum.bonus || 0,
    estimatedCost,
  });
});

router.get('/pointage/export/csv', async (req, res) => {
  const where = await buildPointageWhere({
    dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : null,
    dateTo: req.query.dateTo ? String(req.query.dateTo) : null,
    chantierId: String(req.query.chantierId || ''),
    workforceId: String(req.query.workforceId || ''),
    validated: String(req.query.validated || ''),
    tranche: String(req.query.tranche || ''),
  });

  const pointages = await prisma.pointage.findMany({
    where,
    include: { workforce: true, chantier: true },
    orderBy: { date: 'desc' },
  });

  const header = 'Date;Ouvrier;Chantier;Journée;Heures;Total j.;Tarif/j;Avance;Heure sup;Validé';
  const rows = pointages.map(
    (p) =>
      `${p.date.toISOString().slice(0, 10)};${p.workforce.firstName} ${p.workforce.lastName};${p.chantier?.name || ''};${p.dayValue};${p.hours};${p.totalDay};${p.workforce.dailySalary > 0 ? p.workforce.dailySalary : (p.dayRate ?? 0)};${p.advance};${p.bonus};${p.validated ? 'Oui' : 'Non'}`
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=pointage-gic.csv');
  res.send('\uFEFF' + [header, ...rows].join('\n'));
});

router.get('/pointage/export/xlsx', async (req, res) => {
  const where = await buildPointageWhere({
    dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : null,
    dateTo: req.query.dateTo ? String(req.query.dateTo) : null,
    chantierId: String(req.query.chantierId || ''),
    workforceId: String(req.query.workforceId || ''),
    validated: String(req.query.validated || ''),
    tranche: String(req.query.tranche || ''),
  });

  const pointages = await prisma.pointage.findMany({
    where,
    include: { workforce: true, chantier: true },
    orderBy: { date: 'desc' },
    take: 5000,
  });

  sendExcel(
    res,
    'pointage-gic.xlsx',
    'Pointage',
    pointages.map((p) => ({
      Date: p.date.toISOString().slice(0, 10),
      Référence: p.workforce.reference || '',
      Ouvrier: `${p.workforce.firstName} ${p.workforce.lastName}`,
      Chantier: p.chantier?.name || '',
      Journée: p.dayValue,
      Heures: p.hours,
      'Total j.': p.totalDay,
      'Tarif/j': p.workforce.dailySalary > 0 ? p.workforce.dailySalary : (p.dayRate ?? 0),
      Avance: p.advance,
      'Heure sup': p.bonus,
      Validé: p.validated ? 'Oui' : 'Non',
    }))
  );
});

router.get('/pointage/salary-summary', async (req, res) => {
  const workforceId = String(req.query.workforceId || '');
  if (!workforceId) return res.status(400).json({ message: 'workforceId requis' });
  const dateFrom = String(req.query.dateFrom || '');
  const dateTo = String(req.query.dateTo || '');
  const { from, to } = parseDateRange(dateFrom, dateTo);

  const worker = await prisma.workforce.findUnique({ where: { id: workforceId } });
  if (!worker) return res.status(404).json({ message: 'Ouvrier introuvable' });
  const pointages = await prisma.pointage.findMany({
    where: {
      workforceId,
      validated: true,
      ...(from || to
        ? {
            date: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lte: to } : {}),
            },
          }
        : {}),
    },
  });
  const salary = computeWorkerPeriodSalary(worker, pointages);
  res.json({
    ...salary,
    dailySalary: worker.dailySalary,
    monthlySalary: worker.monthlySalary,
    salaryPeriod: salary.salaryPeriod,
  });
});

// --- Gestion du pointage : un pointage = une journée d'un chantier / d'une tranche ---
const sessionLineInclude = {
  workforce: true,
  chantier: { select: { id: true, name: true } },
} as const;

function summarizeSessionLines(
  lines: Array<{
    totalDay: number;
    advance: number;
    bonus: number;
    dayRate: number | null;
    validated: boolean;
    workforce?: { dailySalary: number } | null;
  }>,
) {
  return {
    linesCount: lines.length,
    validatedCount: lines.filter((l) => l.validated).length,
    totalDays: lines.reduce((s, l) => s + l.totalDay, 0),
    brut: lines.reduce((s, l) => s + pointageBrut(l, l.workforce?.dailySalary || 0), 0),
    advances: lines.reduce((s, l) => s + l.advance, 0),
    bonuses: lines.reduce((s, l) => s + resolvedOvertimeAmount(l, l.workforce?.dailySalary || 0), 0),
  };
}

async function sessionScopeList(chantierId: string, tranche: string) {
  return prisma.pointageSession.findMany({
    where: { chantierId, ...(tranche ? { tranche } : {}) },
    orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    include: { lines: { include: { workforce: { select: { dailySalary: true, category: true } } } } },
  });
}

async function sessionDetail(id: string) {
  const session = await prisma.pointageSession.findUnique({
    where: { id },
    include: {
      chantier: { select: { id: true, name: true } },
      lines: { include: sessionLineInclude, orderBy: { workforce: { lastName: 'asc' } } },
    },
  });
  if (!session) return null;
  const lines = await attachOvertimeHours(session.lines);
  return { ...session, lines, ...summarizeSessionLines(lines) };
}

router.get('/pointage/sessions', async (req, res) => {
  const chantierId = String(req.query.chantierId || '').trim();
  if (!chantierId) return res.status(400).json({ message: 'chantierId requis' });
  const tranche = normalizeTranche(req.query.tranche);
  const category = String(req.query.category || '').trim();
  const excludeCategory = String(req.query.excludeCategory || '').trim();
  const sessions = await sessionScopeList(chantierId, tranche);
  const scoped = sessions
    .map((s) => ({
      ...s,
      lines: s.lines.filter((line) => {
        const cat = line.workforce?.category || '';
        if (category) return cat === category;
        if (excludeCategory) return cat !== excludeCategory;
        return true;
      }),
    }))
    .filter((s) => !category && !excludeCategory || s.lines.length > 0);
  res.json(
    scoped.map((s, i) => {
      const { lines, ...rest } = s;
      return { ...rest, index: i + 1, ...summarizeSessionLines(lines) };
    }),
  );
});

function coversPointageDay(
  assignment: { startDate: Date; endDate: Date | null; suspendedFrom: Date | null; suspendedUntil: Date | null },
  day: Date,
) {
  const start = new Date(assignment.startDate);
  start.setHours(0, 0, 0, 0);
  if (start > day) return false;
  if (assignment.endDate) {
    const end = new Date(assignment.endDate);
    end.setHours(23, 59, 59, 999);
    if (end < day) return false;
  }
  if (assignment.suspendedFrom) {
    const from = new Date(assignment.suspendedFrom);
    from.setHours(0, 0, 0, 0);
    const until = assignment.suspendedUntil ? new Date(assignment.suspendedUntil) : null;
    if (until) until.setHours(23, 59, 59, 999);
    if (day >= from && (!until || day <= until)) return false;
  }
  return true;
}

function todayPointageDate() {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  return day;
}

async function assignmentOnOtherChantier(workforceId: string, chantierId: string, exceptId?: string) {
  const today = todayPointageDate();
  return prisma.workforceAssignment.findFirst({
    where: {
      workforceId,
      chantierId: { not: chantierId },
      ...(exceptId ? { NOT: { id: exceptId } } : {}),
      OR: [{ endDate: null }, { endDate: { gte: today } }],
    },
    include: { chantier: { select: { name: true } } },
  });
}

function doubleAssignmentMessage(chantierName: string) {
  return `Cet ouvrier est déjà affecté au chantier « ${chantierName} ».`;
}

/** Un transfert ne laisse l'ouvrier que sur le chantier d'arrivée. */
async function releaseWorkerFromOtherSites(workforceId: string, keepChantierId: string, keepAssignmentId?: string) {
  const today = todayPointageDate();
  const others = await prisma.workforceAssignment.findMany({
    where: {
      workforceId,
      ...(keepAssignmentId ? { NOT: { id: keepAssignmentId } } : {}),
      OR: [{ endDate: null }, { endDate: { gte: today } }],
    },
  });
  const left = new Set<string>();
  for (const other of others) {
    if (other.chantierId === keepChantierId) continue;
    if (!left.has(other.chantierId)) {
      await leaveTodayPointage(other.chantierId, workforceId);
      left.add(other.chantierId);
    }
    await prisma.workforceAssignment.delete({ where: { id: other.id } });
  }
}

/** La personne affectée ou transférée aujourd'hui entre tout de suite dans le pointage du jour. */
async function enterTodayPointage(chantierId: string, workforceId: string, tranche: string | null) {
  const worker = await prisma.workforce.findUnique({
    where: { id: workforceId },
    select: { id: true, isActive: true, dailySalary: true, salaryPeriod: true, contractType: true },
  });
  if (!worker?.isActive || isMonthlyWorkforce(worker)) return;
  const today = todayPointageDate();
  const assignments = await prisma.workforceAssignment.findMany({ where: { chantierId, workforceId } });
  const assignment = assignments.find((row) => coversPointageDay(row, today));
  if (!assignment) return;

  const dayEnd = new Date(today);
  dayEnd.setHours(23, 59, 59, 999);
  const sessions = await prisma.pointageSession.findMany({
    where: { chantierId, date: { gte: today, lte: dayEnd } },
    orderBy: { createdAt: 'asc' },
  });
  const wanted = String(tranche ?? assignment.tranche ?? '').trim();
  let session = sessions.find((row) => row.tranche === wanted)
    || sessions.find((row) => !row.tranche)
    || sessions[0]
    || null;
  if (!session) {
    try {
      session = await prisma.pointageSession.create({ data: { chantierId, tranche: wanted, date: today } });
    } catch {
      const recovered = await prisma.pointageSession.findFirst({ where: { chantierId, date: { gte: today, lte: dayEnd } } });
      if (!recovered) return;
      session = recovered;
    }
  }
  if (!session) return;

  const excluded = parseExcludedWorkforceIds(session.excludedWorkforceIds).filter((id) => id !== workforceId);
  await prisma.pointageSession.update({
    where: { id: session.id },
    data: { excludedWorkforceIds: excluded },
  });

  const existing = await prisma.pointage.findFirst({
    where: { chantierId, workforceId, date: { gte: today, lte: dayEnd } },
  });
  const elsewhere = await pointageOnDay(workforceId, today, existing?.id);
  if (elsewhere && elsewhere.chantierId !== chantierId) return;
  if (existing) {
    if (!existing.validated && existing.sessionId !== session.id) {
      await prisma.pointage.update({
        where: { id: existing.id },
        data: { sessionId: session.id, tranche: session.tranche || null },
      });
    }
    return;
  }
  await prisma.pointage.create({
    data: {
      date: session.date,
      workforceId,
      chantierId,
      sessionId: session.id,
      tranche: session.tranche || null,
      dayValue: 1,
      hours: 8,
      totalDay: 1,
      dayRate: storedDayRate(worker.dailySalary),
    },
  });
}

function pointageDayWindow(date: Date) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setHours(23, 59, 59, 999);
  return { start, end };
}

function calendarDayKey(date: Date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Fenêtre élargie d'un jour : une date stockée à minuit UTC ne sort pas du jour local. */
function pointageLookupWindow(date: Date) {
  const { start, end } = pointageDayWindow(date);
  start.setDate(start.getDate() - 1);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

/** Un ouvrier n'a qu'un pointage par journée civile, quel que soit le chantier. */
async function pointageOnDay(workforceId: string, date: Date, exceptId?: string) {
  const key = calendarDayKey(date);
  const { start, end } = pointageLookupWindow(date);
  const rows = await prisma.pointage.findMany({
    where: {
      workforceId,
      date: { gte: start, lte: end },
      ...(exceptId ? { NOT: { id: exceptId } } : {}),
    },
    include: { chantier: { select: { id: true, name: true } } },
  });
  return rows.find((row) => calendarDayKey(row.date) === key) || null;
}

async function workforceIdsPointedOnDay(date: Date) {
  const key = calendarDayKey(date);
  const { start, end } = pointageLookupWindow(date);
  const rows = await prisma.pointage.findMany({
    where: { date: { gte: start, lte: end } },
    select: { workforceId: true, date: true },
  });
  return new Set(rows.filter((row) => calendarDayKey(row.date) === key).map((row) => row.workforceId));
}

function duplicateDayPointageMessage(name: string, chantierName?: string | null) {
  const place = chantierName ? ` (${chantierName})` : '';
  return `${name} est déjà pointé pour cette journée${place}. Un seul pointage par jour.`;
}

/** Retrait ou départ : la ligne non validée du jour quitte le pointage, et n'y revient pas toute seule. */
async function leaveTodayPointage(chantierId: string, workforceId: string) {
  const today = todayPointageDate();
  const dayEnd = new Date(today);
  dayEnd.setHours(23, 59, 59, 999);
  const lines = await prisma.pointage.findMany({
    where: { chantierId, workforceId, date: { gte: today, lte: dayEnd }, validated: false },
  });
  const sessionIds = [...new Set(lines.map((line) => line.sessionId).filter((id): id is string => !!id))];
  for (const sessionId of sessionIds) {
    const session = await prisma.pointageSession.findUnique({
      where: { id: sessionId },
      select: { excludedWorkforceIds: true },
    });
    if (!session) continue;
    const excluded = parseExcludedWorkforceIds(session.excludedWorkforceIds);
    if (!excluded.includes(workforceId)) excluded.push(workforceId);
    await prisma.pointageSession.update({
      where: { id: sessionId },
      data: { excludedWorkforceIds: excluded },
    });
  }
  if (lines.length) {
    for (const line of lines) await removeWorkforceAdvanceMovement('pointage', line.id);
    await prisma.pointage.deleteMany({ where: { id: { in: lines.map((line) => line.id) } } });
  }
}

/** Crée le pointage du jour, s'il manque, et y place les personnes affectées à cette date. */
router.post('/pointage/sessions/ensure', async (req, res) => {
  const chantierId = String(req.body.chantierId || '').trim();
  if (!chantierId || !req.body.date) return res.status(400).json({ message: 'Chantier et date requis' });
  let date: Date;
  try {
    date = parsePointageDate(String(req.body.date));
  } catch {
    return res.status(400).json({ message: 'Date invalide' });
  }
  const category = String(req.body.category || '').trim();
  const excludeCategory = String(req.body.excludeCategory || '').trim();
  const trancheSpecified = Object.prototype.hasOwnProperty.call(req.body, 'tranche');
  const onlyTranche = trancheSpecified ? normalizeTranche(req.body.tranche) : null;

  const assignments = await prisma.workforceAssignment.findMany({
    where: {
      chantierId,
      workforce: {
        isActive: true,
        ...(category ? { category } : {}),
        ...(excludeCategory
          ? { OR: [{ category: null }, { category: '' }, { category: { not: excludeCategory } }] }
          : {}),
      },
    },
    include: { workforce: { select: { id: true, dailySalary: true, salaryPeriod: true, contractType: true } } },
  });
  const active = assignments.filter((row) => coversPointageDay(row, date) && !isMonthlyWorkforce(row.workforce));
  if (onlyTranche != null) {
    const wanted = onlyTranche;
    for (let i = active.length - 1; i >= 0; i -= 1) {
      const place = String(active[i].tranche || '').trim();
      if (wanted && !place) continue;
      if (place !== wanted) active.splice(i, 1);
    }
  }

  const dayStart = new Date(date);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(date);
  dayEnd.setHours(23, 59, 59, 999);
  const dayWhere = { chantierId, date: { gte: dayStart, lte: dayEnd } };

  let session;
  try {
    session = onlyTranche != null
      ? await prisma.pointageSession.findFirst({ where: { ...dayWhere, tranche: onlyTranche } })
      : await prisma.pointageSession.findFirst({ where: dayWhere, orderBy: { createdAt: 'desc' } });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: err instanceof Error ? err.message : 'Erreur serveur' });
  }

  if (!session) {
    const names = [...new Set(active.map((row) => String(row.tranche || '').trim()))];
    const tranche = onlyTranche != null ? onlyTranche : (names.length === 1 ? names[0] : '');
    const conflict = await findSessionConflict(chantierId, tranche, date);
    if (conflict) {
      session = await prisma.pointageSession.findUnique({ where: { id: conflict.existingId } });
    } else {
      try {
        session = await prisma.pointageSession.create({ data: { chantierId, tranche, date } });
      } catch {
        session = await prisma.pointageSession.findFirst({ where: dayWhere, orderBy: { createdAt: 'desc' } });
      }
    }
  }
  if (!session) return res.json({ id: null });

  const previous = await prisma.pointageSession.findFirst({
    where: { chantierId, tranche: session.tranche, date: { lt: dayStart } },
    orderBy: { date: 'desc' },
    include: {
      lines: {
        include: {
          workforce: { select: { isActive: true, salaryPeriod: true, contractType: true, dailySalary: true, category: true } },
        },
      },
    },
  });
  const carriedExcluded = new Set(parseExcludedWorkforceIds(previous?.excludedWorkforceIds));
  const excluded = new Set([...parseExcludedWorkforceIds(session.excludedWorkforceIds), ...carriedExcluded]);
  const already = await workforceIdsPointedOnDay(date);
  const assignedToday = new Set(active.map((row) => row.workforceId));
  const lineCount = await prisma.pointage.count({ where: { sessionId: session.id } });
  const freshLines: Array<{
    date: Date;
    workforceId: string;
    chantierId: string;
    sessionId: string;
    tranche: string | null;
    dayValue: number;
    hours: number;
    totalDay: number;
    dayRate: number | null;
  }> = [];
  const pushLine = (workforceId: string, dayRate: number | null, tranche: string | null) => {
    if (already.has(workforceId) || excluded.has(workforceId)) return;
    already.add(workforceId);
    freshLines.push({
      date: session.date,
      workforceId,
      chantierId,
      sessionId: session.id,
      tranche,
      dayValue: 1,
      hours: 8,
      totalDay: 1,
      dayRate,
    });
  };
  if (lineCount === 0 && previous) {
    for (const line of previous.lines) {
      const workerCategory = String(line.workforce.category || '');
      if (category && workerCategory !== category) continue;
      if (excludeCategory && workerCategory === excludeCategory) continue;
      if (!line.workforce.isActive || isMonthlyWorkforce(line.workforce)) continue;
      if (!assignedToday.has(line.workforceId)) continue;
      pushLine(line.workforceId, storedDayRate(line.workforce.dailySalary), session.tranche || null);
    }
  }
  const previousStart = previous ? new Date(previous.date) : null;
  if (previousStart) previousStart.setHours(0, 0, 0, 0);
  const previousIds = new Set((previous?.lines || []).map((line) => line.workforceId));
  for (const row of active) {
    // Un ouvrier déjà présent au pointage précédent, puis retiré, ne revient pas tout seul.
    // Un ouvrier transféré garde souvent une ancienne date d'affectation : il n'était pas
    // sur la feuille précédente de ce chantier, donc il doit apparaître.
    if (!category && previousStart && row.startDate < previousStart && previousIds.has(row.workforceId)) continue;
    pushLine(
      row.workforceId,
      storedDayRate(row.workforce.dailySalary),
      String(row.tranche || session.tranche || '').trim() || null,
    );
  }
  if (freshLines.length) await prisma.pointage.createMany({ data: freshLines });

  res.json({ id: session.id });
});

router.get('/pointage/sessions/:id', async (req, res) => {
  const detail = await sessionDetail(String(req.params.id));
  if (!detail) return res.status(404).json({ message: 'Pointage introuvable' });
  res.json(detail);
});

router.post('/pointage/sessions', async (req, res) => {
  const chantierId = String(req.body.chantierId || '').trim();
  const tranche = normalizeTranche(req.body.tranche);
  if (!chantierId || !req.body.date) {
    return res.status(400).json({ message: 'Chantier et date requis' });
  }
  const chantier = await prisma.chantier.findUnique({ where: { id: chantierId }, select: { id: true, name: true } });
  if (!chantier) return res.status(404).json({ message: 'Chantier introuvable' });
  if (tranche) {
    const trancheExists = await prisma.chantierTranche.findFirst({ where: { chantierId, name: tranche } });
    if (!trancheExists) return res.status(404).json({ message: 'Tranche introuvable' });
  }
  let date: Date;
  try {
    date = parsePointageDate(String(req.body.date));
  } catch {
    return res.status(400).json({ message: 'Date invalide' });
  }
  const conflict = await findSessionConflict(chantierId, tranche, date);
  if (conflict) return res.status(409).json(conflict);

  const session = await prisma.pointageSession.create({
    data: {
      chantierId,
      tranche,
      date,
      remark: req.body.remark ? String(req.body.remark).trim() : null,
    },
  });

  if (req.body.copyPrevious) {
    const previous = await prisma.pointageSession.findFirst({
      where: { chantierId, tranche, date: { lt: date } },
      orderBy: { date: 'desc' },
      include: { lines: { include: { workforce: true } } },
    });
    const alreadyPointed = await workforceIdsPointedOnDay(date);
    const stillHere = new Set(
      (await prisma.workforceAssignment.findMany({
        where: { chantierId },
        select: { workforceId: true, startDate: true, endDate: true, suspendedFrom: true, suspendedUntil: true },
      }))
        .filter((row) => coversPointageDay(row, date))
        .map((row) => row.workforceId),
    );
    for (const line of previous?.lines || []) {
      if (!line.workforce.isActive || isMonthlyWorkforce(line.workforce)) continue;
      if (!stillHere.has(line.workforceId)) continue;
      if (alreadyPointed.has(line.workforceId)) continue;
      await prisma.pointage.create({
        data: {
          date,
          workforceId: line.workforceId,
          chantierId,
          sessionId: session.id,
          tranche: tranche || null,
          dayValue: 1,
          hours: 8,
          totalDay: 1,
          dayRate: storedDayRate(line.workforce.dailySalary),
        },
      });
    }
  }

  await audit(
    req,
    'création',
    'PointageSession',
    session.id,
    `${chantier.name}${tranche ? ` — ${tranche}` : ''} — ${String(req.body.date).slice(0, 10)}`,
  );
  res.status(201).json(await sessionDetail(session.id));
});

router.put('/pointage/sessions/:id', async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.pointageSession.findUnique({ where: { id } });
  if (!existing) return res.status(404).json({ message: 'Pointage introuvable' });
  await prisma.pointageSession.update({
    where: { id },
    data: { remark: req.body.remark != null ? String(req.body.remark).trim() || null : existing.remark },
  });
  res.json(await sessionDetail(id));
});

/** Enregistrement groupé (par lot) des lignes d'un pointage. */
router.post('/pointage/sessions/:id/lines', async (req, res) => {
  const id = String(req.params.id);
  const session = await prisma.pointageSession.findUnique({ where: { id } });
  if (!session) return res.status(404).json({ message: 'Pointage introuvable' });
  const lines = Array.isArray(req.body.lines) ? req.body.lines : [];
  if (!lines.length) return res.status(400).json({ message: 'Aucune ligne à enregistrer' });

  const errors: string[] = [];
  let saved = 0;
  for (const raw of lines) {
    const workforceId = String(raw?.workforceId || '').trim();
    if (!workforceId) continue;
    const worker = await prisma.workforce.findUnique({
      where: { id: workforceId },
      select: { id: true, salaryPeriod: true, dailySalary: true, firstName: true, lastName: true },
    });
    if (!worker) {
      errors.push(`Ouvrier introuvable (${workforceId})`);
      continue;
    }
    const name = `${worker.firstName} ${worker.lastName}`;
    if (isMonthlyWorkforce(worker)) {
      errors.push(`${name} est payé au mois — pas de pointage`);
      continue;
    }
    const other = await prisma.pointage.findUnique({
      where: {
        date_workforceId_chantierId: { date: session.date, workforceId, chantierId: session.chantierId },
      },
    });
    if (other && other.sessionId && other.sessionId !== id) {
      errors.push(`${name} est déjà pointé ce jour sur ce chantier${other.tranche ? ` (tranche ${other.tranche})` : ''}`);
      continue;
    }
    if (!other) {
      const elsewhere = await pointageOnDay(workforceId, session.date);
      if (elsewhere) {
        errors.push(duplicateDayPointageMessage(name, elsewhere.chantier?.name));
        continue;
      }
    }
    const dv = parseDayValue(raw.dayValue ?? 1);
    const rate = storedDayRate(worker.dailySalary);
    const validated = raw.validated != null ? !!raw.validated : other?.validated ?? false;
    const data = {
      sessionId: id,
      tranche: session.tranche || null,
      dayValue: dv,
      hours: dv * 8,
      totalDay: dv,
      dayRate: rate,
      advance: boundAdvance(Number(raw.advance) || 0),
      bonus: pointageBonus(raw, rate != null && rate > 0 ? rate : worker.dailySalary || 0, other?.bonus ?? 0),
      validated,
      validatedAt: validated ? other?.validatedAt || new Date() : null,
    };
    const savedLine = other
      ? await prisma.pointage.update({ where: { id: other.id }, data })
      : await prisma.pointage.create({
        data: { ...data, date: session.date, workforceId, chantierId: session.chantierId },
      });
    await saveOvertimeMarker(savedLine.id, raw);
    await syncSavedPointageAdvance(savedLine.id, req);
    saved++;
  }
  const remainingExcluded = parseExcludedWorkforceIds(session.excludedWorkforceIds)
    .filter((id) => !lines.some((raw: { workforceId?: string }) => String(raw?.workforceId || '').trim() === id));
  await prisma.pointageSession.update({
    where: { id },
    data: { updatedAt: new Date(), excludedWorkforceIds: remainingExcluded },
  });
  if (saved) {
    await audit(req, 'pointage', 'PointageSession', id, `${saved} ligne(s) enregistrée(s)`);
  }
  res.json({ saved, errors, session: await sessionDetail(id) });
});

router.put('/pointage/sessions/:id/validate', async (req, res) => {
  const id = String(req.params.id);
  const session = await prisma.pointageSession.findUnique({ where: { id } });
  if (!session) return res.status(404).json({ message: 'Pointage introuvable' });
  const validated = req.body.validated !== false;
  await prisma.pointage.updateMany({
    where: { sessionId: id },
    data: { validated, validatedAt: validated ? new Date() : null },
  });
  await audit(req, validated ? 'validation' : 'dévalidation', 'PointageSession', id, session.date.toISOString().slice(0, 10));
  res.json(await sessionDetail(id));
});

router.delete('/pointage/sessions/:id', async (req, res) => {
  const id = String(req.params.id);
  const session = await prisma.pointageSession.findUnique({
    where: { id },
    include: { chantier: { select: { name: true } }, _count: { select: { lines: true } } },
  });
  if (!session) return res.status(404).json({ message: 'Pointage introuvable' });
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de suppression obligatoire' });
  const sessionLines = await prisma.pointage.findMany({ where: { sessionId: id }, select: { id: true } });
  for (const line of sessionLines) await removeWorkforceAdvanceMovement('pointage', line.id);
  await prisma.$transaction([
    prisma.pointage.deleteMany({ where: { sessionId: id } }),
    prisma.pointageSession.delete({ where: { id } }),
  ]);
  await audit(
    req,
    'suppression',
    'PointageSession',
    id,
    `${session.chantier.name}${session.tranche ? ` — ${session.tranche}` : ''} — ${session.date
      .toISOString()
      .slice(0, 10)} — ${session._count.lines} ligne(s) — ${motif}`,
  );
  res.json({ ok: true, deletedLines: session._count.lines });
});

/** Synthèse par ouvrier (chantier / tranche / période). */
router.get('/pointage/by-worker', async (req, res) => {
  const where = await buildPointageWhere({
    dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : null,
    dateTo: req.query.dateTo ? String(req.query.dateTo) : null,
    chantierId: String(req.query.chantierId || ''),
    validated: String(req.query.validated || ''),
    tranche: String(req.query.tranche || ''),
    category: String(req.query.category || ''),
    excludeCategory: String(req.query.excludeCategory || ''),
  });
  const rows = (await attachOvertimeHours(await prisma.pointage.findMany({
    where,
    include: { workforce: true },
    orderBy: { date: 'asc' },
  }))).map((p) => ({
    ...p,
    bonus: resolvedOvertimeAmount(p, p.workforce.dailySalary || 0),
  }));
  const map = new Map<
    string,
    {
      workforce: (typeof rows)[number]['workforce'];
      lines: number;
      validatedLines: number;
      totalDays: number;
      brut: number;
      bonuses: number;
      advances: number;
      firstDate: Date;
      lastDate: Date;
    }
  >();
  for (const p of rows) {
    let entry = map.get(p.workforceId);
    if (!entry) {
      entry = {
        workforce: p.workforce,
        lines: 0,
        validatedLines: 0,
        totalDays: 0,
        brut: 0,
        bonuses: 0,
        advances: 0,
        firstDate: p.date,
        lastDate: p.date,
      };
      map.set(p.workforceId, entry);
    }
    entry.lines++;
    if (p.validated) entry.validatedLines++;
    entry.totalDays += p.totalDay;
    entry.brut += pointageBrut(p, p.workforce.dailySalary || 0);
    entry.bonuses += p.bonus;
    entry.advances += p.advance;
    if (p.date < entry.firstDate) entry.firstDate = p.date;
    if (p.date > entry.lastDate) entry.lastDate = p.date;
  }
  const chantierFilter = String(req.query.chantierId || '').trim();
  const trancheFilter = String(req.query.tranche || '').trim();
  const { from: paidFrom, to: paidTo } = parseDateRange(
    req.query.dateFrom ? String(req.query.dateFrom) : undefined,
    req.query.dateTo ? String(req.query.dateTo) : undefined,
  );
  const paidIds = [...map.keys()];
  const byWorkerExtras = paidIds.length
    ? await listPayrollExtras({
        workforceIds: paidIds,
        ...(chantierFilter ? { chantierId: chantierFilter } : {}),
        ...(trancheFilter ? { tranche: trancheFilter } : {}),
        from: paidFrom,
        to: paidTo,
      })
    : [];
  for (const row of byWorkerExtras) {
    const entry = map.get(row.workforceId);
    if (!entry) continue;
    if (row.kind === 'bonus') entry.bonuses += row.amount;
    else if (row.kind === 'advance') entry.advances += row.amount;
  }
  const paidRecords = paidIds.length
    ? await prisma.workforcePayrollRecord.findMany({
        where: {
          workforceId: { in: paidIds },
          AND: [
            chantierFilter ? { OR: [{ chantierId: chantierFilter }, { chantierId: '' }] } : {},
            trancheFilter ? { OR: [{ tranche: trancheFilter }, { tranche: '' }] } : {},
          ],
        },
        include: { payments: { orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }] } },
      })
    : [];
  const inPaidWindow = (year: number, month: number) => {
    if (!paidFrom && !paidTo) return true;
    const start = new Date(year, month - 1, 1);
    const end = new Date(year, month, 0, 23, 59, 59, 999);
    if (paidFrom && end < paidFrom) return false;
    if (paidTo && start > paidTo) return false;
    return true;
  };
  const byWorkerContext = paidIds.length
    ? await loadWorkerPayrollContext(paidIds, chantierFilter, paidFrom, paidTo)
    : null;
  const byWorkerPointages = byWorkerContext ? await attachOvertimeHours(byWorkerContext.rawPointages) : [];
  const items = [...map.values()]
    .map((e) => {
      const payments = paidRecords
        .filter((r) => r.workforceId === e.workforce.id && payrollRecordPaid(r) > 0 && inPaidWindow(r.periodYear, r.periodMonth))
        .flatMap((r) => {
          if (r.payments.length) {
            return r.payments.map((payment) => ({
              id: payment.id,
              recordId: r.id,
              amount: roundMoneyAmount(payment.amount),
              paidAt: payment.paidAt,
              paymentMode: payment.paymentMode,
              remark: payment.remark,
              tranche: r.tranche || '',
              legacy: false,
            }));
          }
          return [{
            id: null as string | null,
            recordId: r.id,
            amount: payrollRecordPaid(r),
            paidAt: r.paidAt,
            paymentMode: r.paymentMode,
            remark: r.remark,
            tranche: r.tranche || '',
            legacy: true,
          }];
        });
      const rate = roundSalaryAmount(e.workforce.dailySalary || 0);
      const settled = byWorkerContext
        ? settleDailyPayroll({
            days: byWorkerPointages.filter((p) => p.workforceId === e.workforce.id).map((p) => ({
              date: p.date,
              totalDay: p.totalDay,
              rate: rate > 0 ? rate : Number(p.dayRate) || 0,
              bonus: resolvedOvertimeAmount(p, rate),
              advance: p.advance,
              chantierId: p.chantierId,
            })),
            payments: byWorkerContext.paymentsByWorker.get(e.workforce.id) || [],
            extras: byWorkerExtras.filter((row) => row.workforceId === e.workforce.id).map((row) => ({
              date: new Date(row.occurredAt),
              kind: row.kind,
              amount: row.amount,
              chantierId: row.chantierId,
            })),
            viewFrom: paidFrom,
            viewTo: paidTo,
            chantierId: chantierFilter || undefined,
          })
        : null;
      const amountPaid = settled ? settled.amountPaid : roundMoneyAmount(payments.reduce((s, r) => s + r.amount, 0));
      const brut = settled ? settled.brut : roundMoneyAmount(e.brut);
      const bonuses = settled ? settled.bonuses : roundMoneyAmount(e.bonuses);
      const advances = settled ? settled.advances : roundMoneyAmount(e.advances);
      const due = settled ? settled.netDue : Math.max(0, roundMoneyAmount(brut + bonuses - advances));
      return {
        workforceId: e.workforce.id,
        workforce: {
          id: e.workforce.id,
          reference: e.workforce.reference,
          firstName: e.workforce.firstName,
          lastName: e.workforce.lastName,
          category: e.workforce.category,
          photo: e.workforce.photo,
          phone1: e.workforce.phone1,
          phone2: e.workforce.phone2,
          dailySalary: e.workforce.dailySalary,
        },
        lines: e.lines,
        validatedLines: e.validatedLines,
        totalDays: e.totalDays,
        brut,
        bonuses,
        advances,
        amountPaid,
        payments,
        remaining: settled ? settled.remaining : Math.max(0, roundMoneyAmount(due - amountPaid)),
        firstDate: e.firstDate,
        lastDate: e.lastDate,
      };
    })
    .sort((a, b) => a.workforce.lastName.localeCompare(b.workforce.lastName, 'fr'));
  const totals = items.reduce(
    (s, i) => ({
      workers: s.workers + 1,
      totalDays: s.totalDays + i.totalDays,
      brut: s.brut + i.brut,
      bonuses: s.bonuses + i.bonuses,
      advances: s.advances + i.advances,
      remaining: s.remaining + i.remaining,
    }),
    { workers: 0, totalDays: 0, brut: 0, bonuses: 0, advances: 0, remaining: 0 },
  );
  res.json({ items, totals });
});

router.get('/pointage/day', async (req, res) => {
  const date = req.query.date ? String(req.query.date) : new Date().toISOString().slice(0, 10);
  const chantierId = String(req.query.chantierId || '');
  const where = await buildPointageWhere({
    dateFrom: date,
    dateTo: date,
    chantierId,
    tranche: String(req.query.tranche || ''),
  });
  // Sans chantierId : tous les pointages du jour (tous chantiers) — matrice multi-projets
  const pointages = await prisma.pointage.findMany({
    where,
    include: { workforce: true, chantier: true },
    orderBy: [{ workforce: { lastName: 'asc' } }, { chantier: { name: 'asc' } }],
  });
  res.json(pointages);
});

router.get('/pointage', async (req, res) => {
  const sort = String(req.query.sort || 'date');
  const order = req.query.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;

  const where = await buildPointageWhere({
    dateFrom: req.query.dateFrom ? String(req.query.dateFrom) : null,
    dateTo: req.query.dateTo ? String(req.query.dateTo) : null,
    chantierId: String(req.query.chantierId || ''),
    workforceId: String(req.query.workforceId || ''),
    validated: String(req.query.validated || ''),
    tranche: String(req.query.tranche || ''),
    category: String(req.query.category || ''),
    excludeCategory: String(req.query.excludeCategory || ''),
  });

  const orderBy =
    sort === 'totalDay'
      ? { totalDay: order as 'asc' | 'desc' }
      : { date: order as 'asc' | 'desc' };

  const [items, total] = await Promise.all([
    prisma.pointage.findMany({
      where,
      include: { workforce: true, chantier: true },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.pointage.count({ where }),
  ]);

  res.json({ items: await attachOvertimeHours(items), total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

/** dayValue float libre (pas de round 0.5) — pas de 0.125 = 1 h (8 h / j). */
function parseDayValue(raw: unknown) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(1, n);
}

router.post('/pointage', async (req, res) => {
  const {
    date,
    workforceId,
    chantierId,
    dayValue = 0,
    advance = 0,
    bonus = 0,
    validated,
  } = req.body;
  if (!date || !workforceId) {
    return res.status(400).json({ message: 'date et workforceId requis' });
  }
  // Unique Prisma date_workforceId_chantierId exige un chantierId non null
  const cid = String(chantierId || '').trim();
  if (!cid) {
    return res.status(400).json({ message: 'chantierId requis (pointage par chantier)' });
  }
  const chantierExists = await prisma.chantier.findUnique({ where: { id: cid }, select: { id: true } });
  if (!chantierExists) return res.status(404).json({ message: 'Chantier introuvable' });

  const workerCheck = await prisma.workforce.findUnique({
    where: { id: String(workforceId) },
    select: { salaryPeriod: true, firstName: true, lastName: true, dailySalary: true },
  });
  if (!workerCheck) return res.status(404).json({ message: 'Ouvrier introuvable' });
  if (isMonthlyWorkforce(workerCheck)) {
    return res.status(400).json({
      message: `${workerCheck.firstName} ${workerCheck.lastName} est payé au mois — pas de pointage (géré dans Salaires)`,
    });
  }
  const pointageDate = parsePointageDate(String(date));
  const sameDay = await pointageOnDay(String(workforceId), pointageDate);
  if (sameDay && sameDay.chantierId !== cid) {
    return res.status(400).json({
      message: duplicateDayPointageMessage(
        `${workerCheck.firstName} ${workerCheck.lastName}`,
        sameDay.chantier?.name,
      ),
    });
  }
  const dv = parseDayValue(dayValue);
  const hours = dv * 8;
  const totalDay = dv;
  const rate = storedDayRate(workerCheck.dailySalary);
  const existingLine = await prisma.pointage.findUnique({
    where: {
      date_workforceId_chantierId: { date: pointageDate, workforceId: String(workforceId), chantierId: cid },
    },
    select: { sessionId: true },
  });
  const session = existingLine?.sessionId
    ? null
    : await resolveSessionForLine(cid, pointageDate, req.body.tranche);
  const pointage = await prisma.pointage.upsert({
    where: {
      date_workforceId_chantierId: {
        date: pointageDate,
        workforceId: String(workforceId),
        chantierId: cid,
      },
    },
    create: {
      date: pointageDate,
      workforceId: String(workforceId),
      chantierId: cid,
      sessionId: session?.id ?? null,
      tranche: session?.tranche || null,
      dayValue: dv,
      hours,
      totalDay,
      dayRate: rate,
      advance: boundAdvance(Number(advance) || 0),
      bonus: pointageBonus(req.body, rate || workerCheck.dailySalary || 0, 0),
      validated: !!validated,
      validatedAt: validated ? new Date() : null,
    },
    update: {
      ...(session ? { sessionId: session.id, tranche: session.tranche || null } : {}),
      dayValue: dv,
      hours,
      totalDay,
      dayRate: rate,
      advance: boundAdvance(Number(advance) || 0),
      bonus: pointageBonus(req.body, rate || workerCheck.dailySalary || 0, Number(bonus) || 0),
      validated: !!validated,
      validatedAt: validated ? new Date() : null,
    },
    include: { workforce: true, chantier: true },
  });
  await saveOvertimeMarker(pointage.id, req.body);
  await syncSavedPointageAdvance(pointage.id, req);
  const refreshed = await prisma.pointage.findUnique({
    where: { id: pointage.id },
    include: { workforce: true, chantier: true },
  });
  const [withHours] = await attachOvertimeHours([refreshed || pointage]);
  await audit(req, 'pointage', 'Pointage', pointage.id, `${workforceId} — ${date} — ${cid}`);
  res.status(201).json(withHours);
});

router.get('/pointage/:id', async (req, res) => {
  const pointage = await prisma.pointage.findUnique({
    where: { id: String(req.params.id) },
    include: { workforce: true, chantier: true },
  });
  if (!pointage) return res.status(404).json({ message: 'Pointage introuvable' });
  const [withHours] = await attachOvertimeHours([pointage]);
  res.json(withHours);
});

router.put('/pointage/:id', async (req, res) => {
  const id = String(req.params.id);
  const existing = await prisma.pointage.findUnique({ where: { id } });
  if (!existing) return res.status(404).json({ message: 'Pointage introuvable' });

  const dayValue = req.body.dayValue != null ? parseDayValue(req.body.dayValue) : existing.dayValue;
  const hours = dayValue * 8;
  const totalDay = dayValue;
  const validated = req.body.validated != null ? !!req.body.validated : existing.validated;

  const nextChantierId =
    req.body.chantierId !== undefined ? req.body.chantierId || null : existing.chantierId;
  let sessionPatch: { sessionId: string | null; tranche: string | null } | null = null;
  if (nextChantierId !== existing.chantierId) {
    if (nextChantierId) {
      const elsewhere = await pointageOnDay(existing.workforceId, existing.date, existing.id);
      if (elsewhere) {
        return res.status(400).json({
          message: duplicateDayPointageMessage('Cet ouvrier', elsewhere.chantier?.name),
        });
      }
      const s = await resolveSessionForLine(nextChantierId, existing.date);
      sessionPatch = { sessionId: s.id, tranche: s.tranche || null };
    } else {
      sessionPatch = { sessionId: null, tranche: null };
    }
  }
  const salary = await prisma.workforce.findUnique({
    where: { id: existing.workforceId },
    select: { dailySalary: true },
  });
  const dayRate = storedDayRate(salary?.dailySalary);
  const rateUsed = dayRate || 0;
  const pointage = await prisma.pointage.update({
    where: { id },
    data: {
      chantierId: nextChantierId,
      ...(sessionPatch || {}),
      dayValue,
      hours,
      totalDay,
      dayRate,
      advance: boundAdvance(req.body.advance != null ? Number(req.body.advance) : existing.advance),
      bonus: pointageBonus(req.body, rateUsed, existing.bonus),
      validated,
      validatedAt: validated ? (existing.validatedAt || new Date()) : null,
    },
    include: { workforce: true, chantier: true },
  });
  await saveOvertimeMarker(id, req.body);
  await syncSavedPointageAdvance(id, req);
  const refreshed = await prisma.pointage.findUnique({
    where: { id },
    include: { workforce: true, chantier: true },
  });
  await audit(req, 'modification', 'Pointage', id, pointage.workforce.firstName);
  res.json(refreshed || pointage);
});

router.delete('/pointage/:id', async (req, res) => {
  const id = String(req.params.id);
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de suppression obligatoire' });

  const existing = await prisma.pointage.findUnique({
    where: { id },
    select: { sessionId: true, workforceId: true },
  });
  if (!existing) return res.status(404).json({ message: 'Pointage introuvable' });
  if (existing.sessionId) {
    const session = await prisma.pointageSession.findUnique({
      where: { id: existing.sessionId },
      select: { excludedWorkforceIds: true },
    });
    if (session) {
      const excluded = parseExcludedWorkforceIds(session.excludedWorkforceIds);
      if (!excluded.includes(existing.workforceId)) excluded.push(existing.workforceId);
      await prisma.pointageSession.update({
        where: { id: existing.sessionId },
        data: { excludedWorkforceIds: excluded },
      });
    }
  }
  await removeWorkforceAdvanceMovement('pointage', id);
  await prisma.pointage.delete({ where: { id } });
  await audit(req, 'suppression', 'Pointage', id, motif);
  res.json({ ok: true });
});

router.put('/progress/:progressId', async (req, res) => {
  const existing = await prisma.workProgress.findUnique({ where: { id: req.params.progressId } });
  if (!existing) return res.status(404).json({ message: 'Tâche introuvable' });

  const data: { percent?: number; remark?: string | null; phases?: unknown } = {};
  if (req.body.percent != null) {
    data.percent = Math.min(100, Math.max(0, Number(req.body.percent)));
  }
  if (req.body.remark !== undefined) {
    data.remark = req.body.remark ? String(req.body.remark).trim() : null;
  }
  if (req.body.phases !== undefined) {
    const phases = validateWorkProgressPhases(req.body.phases);
    if ('message' in phases) return res.status(400).json({ message: phases.message });
    data.phases = phases;
  }

  const progress = await prisma.workProgress.update({
    where: { id: req.params.progressId },
    data: data as never,
  });
  const linkedSubs = await prisma.chantierSubcontractor.findMany({
    where: { workProgressId: progress.id },
    select: { id: true },
  });
  for (const row of linkedSubs) await refreshSubcontract(row.id);
  const all = await prisma.workProgress.findMany({ where: { chantierId: progress.chantierId } });
  const avg = all.length ? all.reduce((s, p) => s + p.percent, 0) / all.length : 0;
  await prisma.chantier.update({ where: { id: progress.chantierId }, data: { progressPct: avg } });
  res.json(progress);
});

router.delete('/progress/:progressId', async (req, res) => {
  const progress = await prisma.workProgress.findUnique({ where: { id: String(req.params.progressId) } });
  if (!progress) return res.status(404).json({ message: 'Tâche introuvable' });
  await prisma.workProgress.delete({ where: { id: progress.id } });
  const all = await prisma.workProgress.findMany({ where: { chantierId: progress.chantierId } });
  const avg = all.length ? all.reduce((s, p) => s + p.percent, 0) / all.length : 0;
  await prisma.chantier.update({ where: { id: progress.chantierId }, data: { progressPct: avg } });
  await audit(req, 'suppression', 'WorkProgress', progress.id, progress.taskName);
  res.json({ ok: true });
});

function subcontractDate(value: unknown) {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

function subcontractAmount(value: unknown) {
  if (value == null || value === '') return null;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return Number.NaN;
  return amount;
}

router.put('/progress/:progressId/subcontract', async (req, res) => {
  const task = await prisma.workProgress.findUnique({ where: { id: String(req.params.progressId) } });
  if (!task) return res.status(404).json({ message: 'Tâche introuvable' });
  const mode = req.body.mode === 'task' || req.body.mode === 'phases' ? req.body.mode : 'none';
  const existing = await prisma.chantierSubcontractor.findMany({
    where: { workProgressId: task.id },
    include: { payments: true, follows: true },
  });
  const stored = Array.isArray(task.phases) ? task.phases as Array<{ label?: string; percent?: number }> : [];
  const standardLot = STANDARD_TRANCHE_LOTS.find((lot) => lot.name === task.taskName);
  const phaseList = stored.length ? stored : (standardLot ? buildStandardLotPhases(standardLot) : [{ label: task.taskName, percent: 100 }]);

  async function removeIfSafe(rows: typeof existing) {
    const blocked = rows.filter((row) => row.payments.length > 0);
    if (blocked.length) return blocked.map((row) => row.phaseLabel || row.companyName).join(', ');
    if (rows.length) await prisma.chantierSubcontractor.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
    return null;
  }

  const paidOf = (row: { payments: Array<{ amount: number }> }) => row.payments.reduce((sum, pay) => sum + pay.amount, 0);

  if (mode === 'none') {
    const blocked = await removeIfSafe(existing);
    if (blocked) return res.status(400).json({ message: `Des paiements existent (${blocked}). La sous-traitance ne peut pas être retirée.` });
    return res.json([]);
  }

  if (mode === 'task') {
    const form = req.body.task || {};
    const companyName = String(form.companyName || '').trim();
    const amount = subcontractAmount(form.amount);
    if (!companyName) return res.status(400).json({ message: 'Entreprise requise' });
    if (Number.isNaN(amount)) return res.status(400).json({ message: 'Montant invalide' });
    const blocked = await removeIfSafe(existing.filter((row) => row.scope === 'phase'));
    if (blocked) return res.status(400).json({ message: `Des phases ont déjà des paiements (${blocked}).` });
    const current = existing.find((row) => row.scope !== 'phase');
    if (current && amount != null && paidOf(current) > amount + 0.01) {
      return res.status(400).json({ message: 'Le montant est inférieur aux paiements déjà enregistrés' });
    }
    const data = {
      companyName,
      phone: form.phone ? String(form.phone).trim() : null,
      amount,
      startDate: subcontractDate(form.startDate),
      endDate: subcontractDate(form.endDate),
      corpsEtat: task.taskName,
      tranche: task.tranche,
      scope: 'task',
      phaseLabel: null,
    };
    const id = current
      ? (await prisma.chantierSubcontractor.update({ where: { id: current.id }, data })).id
      : (await prisma.chantierSubcontractor.create({ data: { ...data, chantierId: task.chantierId, workProgressId: task.id, status: 'actif' } })).id;
    await createEntreprise({ companyName, phone: data.phone });
    const follows = current?.follows || [];
    const wanted = phaseList.map((phase, index) => ({
      label: String(phase.label || `Phase ${index + 1}`),
      percent: 0,
      sortOrder: index,
    }));
    const keep = new Set(wanted.map((phase) => phase.label));
    const stale = follows.filter((follow) => !keep.has(follow.label));
    if (stale.length) await prisma.subcontractFollow.deleteMany({ where: { id: { in: stale.map((follow) => follow.id) } } });
    for (const phase of wanted) {
      if (!follows.some((follow) => follow.label === phase.label)) {
        await prisma.subcontractFollow.create({ data: { subcontractorId: id, ...phase } });
      }
    }
    await refreshSubcontract(id);
  } else {
    const wanted = (Array.isArray(req.body.phases) ? req.body.phases : [])
      .map((row: { label?: string; companyName?: string; phone?: string; amount?: unknown; startDate?: unknown; endDate?: unknown }) => ({
        label: String(row.label || '').trim(),
        companyName: String(row.companyName || '').trim(),
        phone: row.phone ? String(row.phone).trim() : null,
        amount: subcontractAmount(row.amount),
        startDate: subcontractDate(row.startDate),
        endDate: subcontractDate(row.endDate),
      }))
      .filter((row: { label: string; companyName: string }) => row.label && row.companyName);
    const blockedTask = await removeIfSafe(existing.filter((row) => row.scope !== 'phase'));
    if (blockedTask) return res.status(400).json({ message: `La tâche entière a déjà des paiements (${blockedTask}).` });
    const labels = new Set(wanted.map((row: { label: string }) => row.label));
    const blocked = await removeIfSafe(existing.filter((row) => row.scope === 'phase' && !labels.has(row.phaseLabel || '')));
    if (blocked) return res.status(400).json({ message: `Des paiements existent (${blocked}).` });
    for (const row of wanted) {
      if (Number.isNaN(row.amount)) return res.status(400).json({ message: `Montant invalide pour ${row.label}` });
      const prev = existing.find((item) => item.scope === 'phase' && item.phaseLabel === row.label);
      if (prev && row.amount != null && paidOf(prev) > row.amount + 0.01) {
        return res.status(400).json({ message: `Le montant de « ${row.label} » est inférieur aux paiements déjà versés` });
      }
      const data = {
        companyName: row.companyName,
        phone: row.phone,
        amount: row.amount,
        startDate: row.startDate,
        endDate: row.endDate,
        corpsEtat: task.taskName,
        tranche: task.tranche,
        scope: 'phase',
        phaseLabel: row.label,
      };
      await createEntreprise({ companyName: row.companyName, phone: row.phone });
      if (prev) {
        await prisma.chantierSubcontractor.update({ where: { id: prev.id }, data });
        await refreshSubcontract(prev.id);
      } else {
        const created = await prisma.chantierSubcontractor.create({
          data: {
            ...data,
            chantierId: task.chantierId,
            workProgressId: task.id,
            status: 'actif',
            follows: { create: [{ label: row.label, percent: 0, sortOrder: 0 }] },
          },
        });
        await refreshSubcontract(created.id);
      }
    }
  }

  const items = await prisma.chantierSubcontractor.findMany({
    where: { workProgressId: task.id },
    include: subcontractorInclude(),
    orderBy: { phaseLabel: 'asc' },
  });
  res.json(items);
});

// Chantier routes
function normalizeProjectId(value: unknown) {
  if (value === '' || value == null) return null;
  return String(value);
}

function buildChantierWhere(q: string, status: string, projectId?: string) {
  return {
    AND: [
      q
        ? {
            OR: [
              { name: { contains: q } },
              { address: { contains: q } },
              { managerName: { contains: q } },
              { remark: { contains: q } },
              { status: { contains: q } },
              { project: { name: { contains: q } } },
              { project: { reference: { contains: q } } },
              { project: { city: { contains: q } } },
              { managerUser: { firstName: { contains: q } } },
              { managerUser: { lastName: { contains: q } } },
            ],
          }
        : {},
      status ? { status } : {},
      projectId ? { projectId } : {},
    ],
  };
}

function toValidDate(v: unknown): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Date de début strictement antérieure à la date de fin. */
function dateOrderError(start: unknown, end: unknown) {
  const s = toValidDate(start);
  const e = toValidDate(end);
  if (s && e && s.getTime() >= e.getTime()) {
    return 'La date de début doit être strictement antérieure à la date de fin.';
  }
  return null;
}

const managerStaffSelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  jobTitle: true,
  userId: true,
} as const;

/** Le chef choisi dans l'équipe interne. Le compte lié, s'il existe, garde l'accès chef. */
async function takeManagerStaff(data: Record<string, unknown>) {
  const hasStaff = Object.prototype.hasOwnProperty.call(data, 'managerStaffId');
  const staffId = hasStaff ? (data.managerStaffId ? String(data.managerStaffId) : null) : undefined;
  delete data.managerStaffId;
  delete data.managerStaff;
  if (!hasStaff) {
    if ('managerUserId' in data) {
      data.managerUserId = data.managerUserId ? String(data.managerUserId) : null;
      if (!data.managerUserId) data.managerName = null;
      else {
        const user = await prisma.user.findUnique({
          where: { id: String(data.managerUserId) },
          select: { firstName: true, lastName: true },
        });
        data.managerName = user ? `${user.firstName} ${user.lastName}`.trim() : null;
      }
    }
    return undefined;
  }
  if (!staffId) {
    data.managerUserId = null;
    data.managerName = null;
    return null;
  }
  const staff = await prisma.internalStaff.findUnique({
    where: { id: staffId },
    select: managerStaffSelect,
  });
  if (!staff) {
    const err = new Error('Ce membre ne figure pas dans l\'équipe interne');
    (err as Error & { status?: number }).status = 400;
    throw err;
  }
  data.managerName = `${staff.firstName} ${staff.lastName}`.trim();
  data.managerUserId = staff.userId;
  return staff.id;
}

async function writeManagerStaff(chantierId: string, staffId: string | null) {
  await prisma.$executeRawUnsafe(
    'UPDATE Chantier SET managerStaffId = ? WHERE id = ?',
    staffId,
    chantierId,
  );
}

async function attachManagerStaff<T extends { id: string; managerUserId?: string | null }>(chantier: T) {
  let managerStaffId: string | null = null;
  try {
    const rows = await prisma.$queryRawUnsafe<{ managerStaffId: string | null }[]>(
      'SELECT managerStaffId FROM Chantier WHERE id = ?',
      chantier.id,
    );
    managerStaffId = rows[0]?.managerStaffId || null;
  } catch {
    managerStaffId = null;
  }
  let managerStaff = managerStaffId
    ? await prisma.internalStaff.findUnique({ where: { id: managerStaffId }, select: managerStaffSelect })
    : null;
  if (!managerStaff && chantier.managerUserId) {
    managerStaff = await prisma.internalStaff.findFirst({
      where: { userId: chantier.managerUserId },
      select: managerStaffSelect,
    });
    if (managerStaff) managerStaffId = managerStaff.id;
  }
  return { ...chantier, managerStaffId, managerStaff };
}

router.get('/chefs', async (_req, res) => {
  const staff = await prisma.internalStaff.findMany({
    where: { isActive: true },
    select: { id: true, firstName: true, lastName: true, email: true, jobTitle: true },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  });
  res.json(staff);
});

/** Ajoute un chef directement dans l'équipe interne. */
router.post('/chefs', async (req, res) => {
  if (!['ADMIN', 'SUPER_ADMIN'].includes(String(req.user?.role))) {
    return res.status(403).json({ message: 'Seul un administrateur peut ajouter un chef de chantier' });
  }
  const firstName = String(req.body.firstName || '').trim();
  const lastName = String(req.body.lastName || '').trim();
  if (!firstName || !lastName) {
    return res.status(400).json({ message: 'Prénom et nom requis' });
  }
  const contactError = requiredCinPhoneError({
    cin: { value: req.body.cin, required: true },
    phone1: { value: req.body.phone1, required: true },
  });
  if (contactError) return res.status(400).json({ message: contactError });
  const cin = String(req.body.cin || '').replace(/\s+/g, '').toUpperCase();
  try {
    await assertUniqueCin('staff', cin);
  } catch (err) {
    if (replyIfCinDuplicate(res, err)) return;
    throw err;
  }
  const email = String(req.body.email || '').trim().toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ message: 'Email invalide' });
  }
  const staff = await prisma.internalStaff.create({
    data: {
      firstName,
      lastName,
      email: email || null,
      cin,
      phone1: String(req.body.phone1).trim(),
      jobTitle: 'Chef de chantier',
      reference: await nextReference('COL'),
    },
    select: { id: true, firstName: true, lastName: true, email: true, jobTitle: true },
  });
  await audit(req, 'création', 'InternalStaff', staff.id, `Chef de chantier ${staff.firstName} ${staff.lastName}`);
  res.status(201).json(staff);
});

router.get('/stats', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '');
  const projectId = String(req.query.projectId || '').trim();
  const chefClause =
    req.user?.role === 'CHEF_CHANTIER' && req.user.id
      ? { managerUserId: req.user.id }
      : {};
  const baseWhere = { AND: [...buildChantierWhere(q, '', projectId).AND, chefClause] };
  const where = { AND: [...buildChantierWhere(q, status, projectId).AND, chefClause] };

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const [total, actifs, termines, suspendus, avgProgress, workers, purchaseAgg] = await Promise.all([
    prisma.chantier.count({ where }),
    prisma.chantier.count({ where: { AND: [baseWhere, { status: 'actif' }] } }),
    prisma.chantier.count({ where: { AND: [baseWhere, { status: 'termine' }] } }),
    prisma.chantier.count({ where: { AND: [baseWhere, { status: 'suspendu' }] } }),
    prisma.chantier.aggregate({ where, _avg: { progressPct: true } }),
    prisma.workforceAssignment.count({
      where: {
        chantier: where,
        OR: [{ endDate: null }, { endDate: { gte: today } }],
      },
    }),
    prisma.purchase.aggregate({
      _sum: { totalPrice: true },
      where: {
        chantierId: { not: null },
        ...(q || status || projectId || chefClause.managerUserId
          ? { chantier: where }
          : {}),
      },
    }),
  ]);
  res.json({
    total,
    actifs,
    termines,
    suspendus,
    avgProgress: Math.round(avgProgress._avg.progressPct || 0),
    workers,
    purchaseTotal: purchaseAgg._sum.totalPrice || 0,
  });
});

router.get('/export/csv', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '');
  const projectId = String(req.query.projectId || '').trim();
  const where = buildChantierWhere(q, status, projectId);
  const chantiers = await prisma.chantier.findMany({
    where,
    orderBy: { name: 'asc' },
    include: { _count: { select: { assignments: true, purchases: true } } },
  });
  const header = 'Nom;Adresse;Chef;Ouvriers;Avancement %;Statut;Personnel;Achats;Date début';
  const rows = chantiers.map(
    (c) =>
      `${c.name};${(c.address || '').replace(/;/g, ',')};${c.managerName || ''};${c._count.assignments};${Math.round(c.progressPct)};${c.status};${c._count.assignments};${c._count.purchases};${c.startDate ? c.startDate.toISOString().slice(0, 10) : ''}`
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=chantiers-gic.csv');
  res.send('\uFEFF' + [header, ...rows].join('\n'));
});

router.get('/', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '');
  const projectId = String(req.query.projectId || '').trim();
  const sort = String(req.query.sort || 'createdAt');
  const order = req.query.order === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;
  const where = buildChantierWhere(q, status, projectId);
  if (req.user?.role === 'CHEF_CHANTIER') {
    (where.AND as object[]).push({ managerUserId: req.user.id });
  }
  const orderBy =
    sort === 'name'
      ? { name: order as 'asc' | 'desc' }
      : sort === 'progressPct'
        ? { progressPct: order as 'asc' | 'desc' }
        : sort === 'workerCount'
          ? { workerCount: order as 'asc' | 'desc' }
          : { createdAt: order as 'asc' | 'desc' };

  const [items, total] = await Promise.all([
    prisma.chantier.findMany({
      where,
      include: {
        project: { select: { id: true, name: true, city: true, status: true } },
        _count: { select: { assignments: true, purchases: true, missions: true } },
      },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.chantier.count({ where }),
  ]);
  res.json({ items, total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

router.post('/', async (req, res) => {
  const data = { ...req.body };
  if (data.startDate) data.startDate = new Date(data.startDate);
  if (data.endDate) data.endDate = data.endDate ? new Date(data.endDate) : null;
  const dateErr = dateOrderError(data.startDate, data.endDate);
  if (dateErr) return res.status(400).json({ message: dateErr });
  data.workerCount = Number(data.workerCount || 0);
  data.projectId = normalizeProjectId(data.projectId);
  let managerStaffId: string | null | undefined;
  try {
    managerStaffId = await takeManagerStaff(data);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status) return res.status(status).json({ message: err instanceof Error ? err.message : 'Chef invalide' });
    throw err;
  }
  if (data.budgetAchats != null) data.budgetAchats = data.budgetAchats ? Number(data.budgetAchats) : null;
  const coords = readCoordPair(data);
  if (coords.error) return res.status(400).json({ message: coords.error });
  delete data.coordX;
  delete data.coordY;
  const chantier = await prisma.chantier.create({ data });
  if (managerStaffId !== undefined) await writeManagerStaff(chantier.id, managerStaffId);
  await savePlaceCoords('Chantier', chantier.id, coords.coordX, coords.coordY);
  await audit(req, 'création', 'Chantier', chantier.id, chantier.name);
  const withChef = await attachManagerStaff(chantier);
  res.status(201).json({ ...withChef, coordX: coords.coordX, coordY: coords.coordY });
});

function buildAvancementWhere(q: string, chantierId: string, status?: string) {
  const statusWhere =
    status === 'completed'
      ? { percent: { gte: 100 } }
      : status === 'in_progress'
        ? { percent: { gt: 0, lt: 100 } }
        : status === 'not_started'
          ? { percent: { lte: 0 } }
          : {};
  return {
    AND: [
      chantierId ? { chantierId } : {},
      statusWhere,
      q
        ? {
            OR: [
              { taskName: { contains: q } },
              { tranche: { contains: q } },
              { groupe: { contains: q } },
              { etage: { contains: q } },
              { chantier: { name: { contains: q } } },
            ],
          }
        : {},
    ],
  };
}

router.get('/avancement/stats', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const chantierId = String(req.query.chantierId || '');
  const status = String(req.query.status || '');
  const where = buildAvancementWhere(q, chantierId, status);
  const baseWhere = buildAvancementWhere(q, chantierId, '');

  const [tasks, avgTask, chantiers] = await Promise.all([
    prisma.workProgress.count({ where }),
    prisma.workProgress.aggregate({ where, _avg: { percent: true } }),
    chantierId
      ? prisma.chantier.count({ where: { id: chantierId, status: 'actif' } })
      : prisma.chantier.count({ where: { status: 'actif' } }),
  ]);

  let completed = 0;
  let inProgress = 0;
  let notStarted = 0;
  if (status === 'completed') {
    completed = tasks;
  } else if (status === 'in_progress') {
    inProgress = tasks;
  } else if (status === 'not_started') {
    notStarted = tasks;
  } else {
    [completed, inProgress, notStarted] = await Promise.all([
      prisma.workProgress.count({ where: { ...baseWhere, percent: { gte: 100 } } }),
      prisma.workProgress.count({ where: { ...baseWhere, percent: { gt: 0, lt: 100 } } }),
      prisma.workProgress.count({ where: { ...baseWhere, percent: { lte: 0 } } }),
    ]);
  }

  const avgChantier = chantierId
    ? await prisma.chantier.aggregate({ where: { id: chantierId }, _avg: { progressPct: true } })
    : await prisma.chantier.aggregate({ _avg: { progressPct: true } });

  res.json({
    tasks,
    chantiersActifs: chantiers,
    avgProgress: Math.round(avgChantier._avg.progressPct || 0),
    avgTaskProgress: Math.round(avgTask._avg.percent || 0),
    completed,
    inProgress,
    notStarted,
  });
});

router.get('/avancement/export/csv', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const chantierId = String(req.query.chantierId || '');
  const status = String(req.query.status || '');
  const where = buildAvancementWhere(q, chantierId, status);
  const items = await prisma.workProgress.findMany({
    where,
    include: { chantier: { select: { name: true, progressPct: true } } },
    orderBy: [{ chantier: { name: 'asc' } }, { taskName: 'asc' }],
  });
  const header = 'Chantier;Tâche;Tranche;Groupe;Étage;Avancement %;Chantier %;Dernière MAJ';
  const rows = items.map(
    (p) =>
      `${p.chantier.name};${p.taskName};${p.tranche || ''};${p.groupe || ''};${p.etage || ''};${Math.round(p.percent)};${Math.round(p.chantier.progressPct || 0)};${p.updatedAt.toISOString().slice(0, 10)}`
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=avancement-gic.csv');
  res.send('\uFEFF' + [header, ...rows].join('\n'));
});

router.get('/avancement/export/xlsx', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const chantierId = String(req.query.chantierId || '');
  const status = String(req.query.status || '');
  const where = buildAvancementWhere(q, chantierId, status);

  const items = await prisma.workProgress.findMany({
    where,
    include: { chantier: { select: { name: true, progressPct: true, managerName: true } } },
    orderBy: [{ chantier: { name: 'asc' } }, { taskName: 'asc' }],
    take: 5000,
  });

  sendExcel(
    res,
    'avancement-gic.xlsx',
    'Avancement',
    items.map((p) => ({
      Chantier: p.chantier.name,
      Chef: p.chantier.managerName || '',
      Tâche: p.taskName,
      Tranche: p.tranche || '',
      Groupe: p.groupe || '',
      Étage: p.etage || '',
      'Avancement %': Math.round(p.percent),
      'Chantier %': Math.round(p.chantier.progressPct || 0),
      Statut: p.percent >= 100 ? 'Terminée' : p.percent > 0 ? 'En cours' : 'Non démarrée',
      'Dernière MAJ': p.updatedAt.toISOString().slice(0, 10),
      Remarque: p.remark || '',
    }))
  );
});

router.get('/avancement', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const chantierId = String(req.query.chantierId || '');
  const status = String(req.query.status || '');
  const sort = String(req.query.sort || 'taskName');
  const order = req.query.order === 'desc' ? 'desc' : 'asc';
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 20));
  const skip = (page - 1) * limit;

  const where = buildAvancementWhere(q, chantierId, status);

  const orderBy =
    sort === 'percent'
      ? { percent: order as 'asc' | 'desc' }
      : sort === 'updatedAt'
        ? { updatedAt: order as 'asc' | 'desc' }
        : sort === 'chantier'
          ? { chantier: { name: order as 'asc' | 'desc' } }
          : { taskName: order as 'asc' | 'desc' };

  const [items, total] = await Promise.all([
    prisma.workProgress.findMany({
      where,
      include: {
        chantier: { select: { id: true, name: true, progressPct: true, status: true, managerName: true } },
      },
      orderBy,
      skip,
      take: limit,
    }),
    prisma.workProgress.count({ where }),
  ]);
  res.json({ items, total, page, limit, pages: Math.ceil(total / limit) || 1 });
});

router.get('/:id/tranches', async (req, res) => {
  const chantierId = String(req.params.id);
  const chantier = await prisma.chantier.findUnique({ where: { id: chantierId }, select: { id: true } });
  if (!chantier) return res.status(404).json({ message: 'Chantier introuvable' });
  res.json(await listChantierTranches(chantierId));
});

router.post('/:id/tranches', async (req, res) => {
  const chantierId = String(req.params.id);
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ message: 'Nom de tranche requis' });
  const chantier = await prisma.chantier.findUnique({ where: { id: chantierId }, select: { id: true } });
  if (!chantier) return res.status(404).json({ message: 'Chantier introuvable' });
  const estimatedStartDate = toValidDate(req.body.estimatedStartDate);
  const estimatedEndDate = toValidDate(req.body.estimatedEndDate);
  const existingTranche = await prisma.chantierTranche.findUnique({
    where: { chantierId_name: { chantierId, name } },
  });
  const dateErr = dateOrderError(
    req.body.estimatedStartDate !== undefined ? estimatedStartDate : existingTranche?.estimatedStartDate,
    req.body.estimatedEndDate !== undefined ? estimatedEndDate : existingTranche?.estimatedEndDate,
  );
  if (dateErr) return res.status(400).json({ message: dateErr });
  if (existingTranche) {
    const updated = await prisma.chantierTranche.update({
      where: { id: existingTranche.id },
      data: {
        remark: req.body.remark !== undefined ? (req.body.remark ? String(req.body.remark).trim() : null) : undefined,
        estimatedStartDate: req.body.estimatedStartDate !== undefined ? estimatedStartDate : undefined,
        estimatedEndDate: req.body.estimatedEndDate !== undefined ? estimatedEndDate : undefined,
      },
    });
    await audit(req, 'modification', 'ChantierTranche', updated.id, updated.name);
    return res.status(200).json(updated);
  }
  const tranche = await prisma.chantierTranche.create({
    data: {
      chantierId,
      name,
      remark: req.body.remark ? String(req.body.remark).trim() : null,
      estimatedStartDate,
      estimatedEndDate,
    },
  });
  await seedStandardTrancheProgress(chantierId, tranche.name);
  await audit(req, 'création', 'ChantierTranche', tranche.id, tranche.name);
  res.status(201).json(tranche);
});

router.get('/:id/tranches/:trancheId', async (req, res) => {
  const chantierId = String(req.params.id);
  const trancheId = String(req.params.trancheId);
  const detail = await getChantierTrancheDetail(chantierId, trancheId);
  if (!detail) return res.status(404).json({ message: 'Tranche introuvable' });
  res.json(detail);
});

router.put('/:id/tranches/:trancheId', async (req, res) => {
  const chantierId = String(req.params.id);
  const trancheId = String(req.params.trancheId);
  const tranche = await prisma.chantierTranche.findFirst({ where: { id: trancheId, chantierId } });
  if (!tranche) return res.status(404).json({ message: 'Tranche introuvable' });
  const newName = req.body.name != null ? String(req.body.name).trim() : tranche.name;
  const remark = req.body.remark !== undefined ? (req.body.remark ? String(req.body.remark).trim() : null) : tranche.remark;
  if (!newName) return res.status(400).json({ message: 'Nom requis' });
  const oldName = tranche.name;
  const data: {
    name: string;
    remark: string | null;
    estimatedStartDate?: Date | null;
    estimatedEndDate?: Date | null;
  } = { name: newName, remark };
  if (req.body.estimatedStartDate !== undefined) {
    data.estimatedStartDate = toValidDate(req.body.estimatedStartDate);
  }
  if (req.body.estimatedEndDate !== undefined) {
    data.estimatedEndDate = toValidDate(req.body.estimatedEndDate);
  }
  const dateErr = dateOrderError(
    data.estimatedStartDate !== undefined ? data.estimatedStartDate : tranche.estimatedStartDate,
    data.estimatedEndDate !== undefined ? data.estimatedEndDate : tranche.estimatedEndDate,
  );
  if (dateErr) return res.status(400).json({ message: dateErr });
  if (newName !== oldName) {
    const clash = await prisma.chantierTranche.findUnique({
      where: { chantierId_name: { chantierId, name: newName } },
    });
    if (clash) return res.status(400).json({ message: `Une tranche « ${newName} » existe déjà sur ce chantier` });
  }
  const updated = await prisma.chantierTranche.update({ where: { id: trancheId }, data });
  if (newName !== oldName) {
    await Promise.all([
      prisma.workProgress.updateMany({ where: { chantierId, tranche: oldName }, data: { tranche: newName } }),
      prisma.workforceAssignment.updateMany({ where: { chantierId, tranche: oldName }, data: { tranche: newName } }),
      prisma.mission.updateMany({ where: { chantierId, tranche: oldName }, data: { tranche: newName } }),
      prisma.purchase.updateMany({ where: { chantierId, tranche: oldName }, data: { tranche: newName } }),
      prisma.pointage.updateMany({ where: { chantierId, tranche: oldName }, data: { tranche: newName } }),
      prisma.pointageSession.updateMany({ where: { chantierId, tranche: oldName }, data: { tranche: newName } }),
    ]);
  }
  await audit(req, 'modification', 'ChantierTranche', trancheId, updated.name);
  res.json(updated);
});

router.delete('/:id/tranches/:trancheId', async (req, res) => {
  const chantierId = String(req.params.id);
  const trancheId = String(req.params.trancheId);
  const tranche = await prisma.chantierTranche.findFirst({ where: { id: trancheId, chantierId } });
  if (!tranche) return res.status(404).json({ message: 'Tranche introuvable' });

  const [progress, pointages, missions, purchases] = await Promise.all([
    prisma.workProgress.count({
      where: {
        chantierId,
        tranche: tranche.name,
        OR: [{ percent: { gt: 0 } }, { remark: { not: null } }],
      },
    }),
    prisma.pointage.count({ where: { chantierId, tranche: tranche.name } }),
    prisma.mission.count({ where: { chantierId, tranche: tranche.name } }),
    prisma.purchase.count({ where: { chantierId, tranche: tranche.name } }),
  ]);
  if (progress + pointages + missions + purchases > 0) {
    return res.status(400).json({
      message: `Tranche liée à ${progress} tâche(s) commencée(s), ${pointages} pointage(s), ${missions} mission(s), ${purchases} achat(s) — suppression impossible`,
    });
  }

  await prisma.$transaction([
    prisma.workProgress.deleteMany({ where: { chantierId, tranche: tranche.name } }),
    prisma.workforceAssignment.updateMany({ where: { chantierId, tranche: tranche.name }, data: { tranche: null } }),
    prisma.pointageSession.deleteMany({ where: { chantierId, tranche: tranche.name } }),
    prisma.chantierTranche.delete({ where: { id: trancheId } }),
  ]);
  await audit(req, 'suppression', 'ChantierTranche', trancheId, tranche.name);
  res.json({ ok: true });
});

router.get('/:id/history', async (req, res) => {
  const chantierId = String(req.params.id);
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: 'Chantier', entityId: chantierId },
        { details: { contains: chantierId } },
      ],
    },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(logs);
});

/** Coût réel de la main-d'œuvre validée : journées × tarif + heures supplémentaires. */
async function chantierLaborCost(chantierId: string) {
  const rows = await prisma.pointage.findMany({
    where: { chantierId, validated: true },
    select: {
      id: true,
      totalDay: true,
      bonus: true,
      dayRate: true,
      workforce: { select: { dailySalary: true } },
    },
  });
  const withHours = await attachOvertimeHours(rows);
  const total = withHours.reduce((sum, row) => {
    const salary = Number(row.workforce?.dailySalary || 0);
    return sum + pointageBrut(row, salary) + resolvedOvertimeAmount(row, salary);
  }, 0);
  return roundMoneyAmount(total);
}

router.get('/:id', async (req, res) => {
  const id = String(req.params.id);
  const chantier = await prisma.chantier.findUnique({
    where: { id },
    include: {
      project: {
        select: {
          id: true,
          name: true,
          city: true,
          status: true,
          description: true,
          tranches: { select: { id: true, name: true }, orderBy: { name: 'asc' } },
        },
      },
      managerUser: { select: { id: true, firstName: true, lastName: true, email: true } },
      images: { orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }] },
      purchases: { include: { supplier: true }, orderBy: { date: 'desc' } },
      assignments: { include: { workforce: true } },
      progress: true,
      missions: { include: { engin: true } },
      subcontractors: {
        select: {
          id: true,
          status: true,
          progressPct: true,
          paidAmount: true,
          amount: true,
          companyName: true,
          corpsEtat: true,
          scope: true,
          phaseLabel: true,
          tranche: true,
        },
      },
      documents: true,
      cameras: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!chantier) return res.status(404).json({ message: 'Chantier introuvable' });

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const [history, pointageToday, pointageValidatedToday, costMO, cnssNonDeclare] = await Promise.all([
    prisma.auditLog.findMany({
      where: { entity: 'Chantier', entityId: id },
      include: { user: { select: { firstName: true, lastName: true } } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    }),
    prisma.pointage.count({
      where: { chantierId: id, date: { gte: today, lt: tomorrow } },
    }),
    prisma.pointage.count({
      where: { chantierId: id, date: { gte: today, lt: tomorrow }, validated: true },
    }),
    chantierLaborCost(id),
    prisma.pointage.findMany({
      where: { chantierId: id },
      distinct: ['workforceId'],
      select: { workforceId: true, workforce: { select: { declared: true, isActive: true } } },
    }),
  ]);
  const openAssignments = chantier.assignments.filter((row) => {
    if (!row.endDate) return true;
    const end = new Date(row.endDate);
    end.setHours(23, 59, 59, 999);
    return end >= today;
  });
  const personnelCount = new Set(openAssignments.map((row) => row.workforceId)).size;
  const pointedWorkersCount = cnssNonDeclare.length;
  const enginCosts = await chantierEnginCosts(id);

  const paymentSums = await prisma.subcontractorPayment.groupBy({
    by: ['subcontractorId'],
    where: { subcontractor: { chantierId: id } },
    _sum: { amount: true },
  });
  const paidBySub = new Map(paymentSums.map((row) => [row.subcontractorId, Number(row._sum.amount || 0)]));
  const subcontractors = chantier.subcontractors.map((row) => ({
    ...row,
    paidAmount: paidBySub.has(row.id) ? paidBySub.get(row.id)! : Number(row.paidAmount || 0),
  }));

  const overview = buildChantierOverview({
    id: chantier.id,
    budgetAchats: chantier.budgetAchats,
    workerCount: chantier.workerCount,
    progressPct: chantier.progressPct,
    purchases: chantier.purchases,
    progress: chantier.progress,
    assignments: chantier.assignments,
    documents: chantier.documents,
    history,
    pointageToday,
    pointageValidatedToday,
    costMO,
    cnssNonDeclare: cnssNonDeclare.filter((p) => !p.workforce.declared && p.workforce.isActive).length,
    personnelCount,
    costEngins: enginCosts.total,
    subcontractors,
  });

  await attachPlaceCoords('Chantier', [chantier]);
  const withChef = await attachManagerStaff(chantier);
  res.json({ ...withChef, subcontractors, overview, enginCosts, pointedWorkersCount });
});

router.put('/:id', async (req, res) => {
  const id = String(req.params.id);
  const data = { ...req.body };
  delete data.id;
  delete data._count;
  delete data.purchases;
  delete data.assignments;
  delete data.progress;
  delete data.missions;
  delete data.documents;
  delete data.cameras;
  delete data.overview;
  delete data.project;
  delete data.pointedWorkersCount;
  if (data.startDate != null) data.startDate = data.startDate ? new Date(data.startDate) : null;
  if (data.endDate != null) data.endDate = data.endDate ? new Date(data.endDate) : null;
  if (data.startDate !== undefined || data.endDate !== undefined) {
    const current = await prisma.chantier.findUnique({ where: { id }, select: { startDate: true, endDate: true } });
    if (!current) return res.status(404).json({ message: 'Chantier introuvable' });
    const err = dateOrderError(
      data.startDate !== undefined ? data.startDate : current.startDate,
      data.endDate !== undefined ? data.endDate : current.endDate,
    );
    if (err) return res.status(400).json({ message: err });
  }
  if (data.workerCount != null) data.workerCount = Number(data.workerCount);
  if (data.progressPct != null) data.progressPct = Number(data.progressPct);
  if (data.budgetAchats != null) data.budgetAchats = data.budgetAchats ? Number(data.budgetAchats) : null;
  if ('projectId' in data) data.projectId = normalizeProjectId(data.projectId);
  let managerStaffId: string | null | undefined;
  try {
    managerStaffId = await takeManagerStaff(data);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status) return res.status(status).json({ message: err instanceof Error ? err.message : 'Chef invalide' });
    throw err;
  }
  delete data.photo;
  const coords = ('coordX' in req.body || 'coordY' in req.body) ? readCoordPair(req.body) : null;
  if (coords?.error) return res.status(400).json({ message: coords.error });
  delete data.coordX;
  delete data.coordY;
  const chantier = await prisma.chantier.update({ where: { id }, data });
  if (managerStaffId !== undefined) await writeManagerStaff(chantier.id, managerStaffId);
  if (coords) await savePlaceCoords('Chantier', chantier.id, coords.coordX, coords.coordY);
  await audit(req, 'modification', 'Chantier', id, chantier.name);
  const withChef = await attachManagerStaff(chantier);
  res.json({ ...withChef, ...(coords ? { coordX: coords.coordX, coordY: coords.coordY } : {}) });
});

router.delete('/:id', async (req, res) => {
  const id = String(req.params.id);
  const motif = String(req.body?.motif || '').trim();
  if (!motif) return res.status(400).json({ message: 'Motif de suppression obligatoire' });

  const [purchases, missions, pointages, progress] = await Promise.all([
    prisma.purchase.count({ where: { chantierId: id } }),
    prisma.mission.count({ where: { chantierId: id } }),
    prisma.pointage.count({ where: { chantierId: id } }),
    prisma.workProgress.count({ where: { chantierId: id } }),
  ]);
  const linked = purchases + missions + pointages + progress;
  if (linked > 0) {
    return res.status(400).json({
      message: `Chantier lié à des données (${purchases} achats, ${pointages} pointages, ${missions} missions, ${progress} tâches) — suppression impossible`,
    });
  }

  await prisma.$transaction([
    prisma.workforceAssignment.deleteMany({ where: { chantierId: id } }),
    prisma.chantier.delete({ where: { id } }),
  ]);
  await audit(req, 'suppression', 'Chantier', id, motif);
  res.json({ ok: true });
});

router.get('/:id/assign', async (req, res) => {
  const items = await prisma.workforceAssignment.findMany({
    where: { chantierId: String(req.params.id) },
    include: {
      workforce: { select: { id: true, firstName: true, lastName: true, category: true, groupe: true, phone1: true, phone2: true } },
    },
    orderBy: [{ workforce: { lastName: 'asc' } }, { workforce: { firstName: 'asc' } }],
  });
  res.json(items);
});

function assignmentDates(body: Record<string, unknown>, partial = false) {
  const keys = ['startDate', 'endDate', 'suspendedFrom', 'suspendedUntil'] as const;
  const data: Partial<Record<(typeof keys)[number], Date | null>> = {};
  for (const key of keys) {
    if (partial && !(key in body)) continue;
    const raw = body[key];
    if (raw == null || raw === '') {
      if (key !== 'startDate' && (partial ? key in body : key === 'endDate' || key.startsWith('suspended'))) data[key] = null;
      continue;
    }
    try {
      data[key] = parsePointageDate(String(raw));
    } catch {
      return { error: 'Date invalide', data };
    }
  }
  return { error: '', data };
}

function assignmentSpanError(
  data: Partial<Record<'startDate' | 'endDate' | 'suspendedFrom' | 'suspendedUntil', Date | null>>,
  existing?: { startDate: Date; endDate: Date | null; suspendedFrom: Date | null; suspendedUntil: Date | null },
) {
  const start = data.startDate ?? existing?.startDate;
  const end = 'endDate' in data ? data.endDate : existing?.endDate;
  if (start && end && end < start) return 'La date de fin est avant la date d’affectation';
  const from = 'suspendedFrom' in data ? data.suspendedFrom : existing?.suspendedFrom;
  const until = 'suspendedUntil' in data ? data.suspendedUntil : existing?.suspendedUntil;
  if (until && !from) return 'Le début de la suspension est requis';
  if (from && until && until < from) return 'La fin de la suspension est avant le début';
  return '';
}

router.post('/:id/assign', async (req, res) => {
  const chantierId = String(req.params.id);
  const workforceId = String(req.body.workforceId || '').trim();
  if (!workforceId) return res.status(400).json({ message: 'Ouvrier requis' });

  const worker = await prisma.workforce.findUnique({ where: { id: workforceId } });
  if (!worker) return res.status(404).json({ message: 'Ouvrier introuvable' });

  const existing = await prisma.workforceAssignment.findFirst({ where: { workforceId, chantierId } });
  if (existing) return res.status(400).json({ message: 'Ouvrier déjà affecté à ce chantier' });
  const elsewhere = await assignmentOnOtherChantier(workforceId, chantierId);
  if (elsewhere) return res.status(400).json({ message: doubleAssignmentMessage(elsewhere.chantier.name) });

  const tranche = req.body.tranche ? String(req.body.tranche).trim() : null;
  const dates = assignmentDates(req.body);
  if (dates.error) return res.status(400).json({ message: dates.error });
  const spanError = assignmentSpanError(dates.data);
  if (spanError) return res.status(400).json({ message: spanError });
  const assignment = await prisma.workforceAssignment.create({
    data: {
      chantierId,
      workforceId,
      functionRole: req.body.functionRole ? String(req.body.functionRole).trim() : null,
      tranche,
      startDate: dates.data.startDate ?? undefined,
      endDate: dates.data.endDate ?? undefined,
      suspendedFrom: dates.data.suspendedFrom ?? undefined,
      suspendedUntil: dates.data.suspendedUntil ?? undefined,
    },
    include: { workforce: true },
  });
  await enterTodayPointage(chantierId, workforceId, tranche);
  await audit(req, 'affectation', 'Chantier', chantierId, `${worker.firstName} ${worker.lastName}`);
  res.status(201).json(assignment);
});

router.put('/:id/assign/:assignmentId', async (req, res) => {
  const chantierId = String(req.params.id);
  const assignmentId = String(req.params.assignmentId);
  const assignment = await prisma.workforceAssignment.findFirst({
    where: { id: assignmentId, chantierId },
    include: { workforce: { select: { firstName: true, lastName: true } } },
  });
  if (!assignment) return res.status(404).json({ message: 'Affectation introuvable' });

  const data: {
    tranche?: string | null;
    functionRole?: string | null;
    startDate?: Date;
    endDate?: Date | null;
    suspendedFrom?: Date | null;
    suspendedUntil?: Date | null;
  } = {};
  if ('tranche' in req.body) data.tranche = req.body.tranche ? String(req.body.tranche).trim() : null;
  if ('functionRole' in req.body) data.functionRole = req.body.functionRole ? String(req.body.functionRole).trim() : null;
  const dates = assignmentDates(req.body, true);
  if (dates.error) return res.status(400).json({ message: dates.error });
  const spanError = assignmentSpanError(dates.data, assignment);
  if (spanError) return res.status(400).json({ message: spanError });
  Object.assign(data, dates.data);
  const updated = await prisma.workforceAssignment.update({
    where: { id: assignmentId },
    data,
    include: { workforce: true },
  });
  if (coversPointageDay(updated, todayPointageDate())) {
    await enterTodayPointage(chantierId, updated.workforceId, updated.tranche);
  } else {
    await leaveTodayPointage(chantierId, updated.workforceId);
  }
  await audit(
    req,
    'affectation',
    'Chantier',
    chantierId,
    `${assignment.workforce.firstName} ${assignment.workforce.lastName}${data.tranche ? ` — ${data.tranche}` : ''}`
  );
  res.json(updated);
});

router.post('/:id/assign/:assignmentId/transfer', async (req, res) => {
  const chantierId = String(req.params.id);
  const assignmentId = String(req.params.assignmentId);
  const assignment = await prisma.workforceAssignment.findFirst({
    where: { id: assignmentId, chantierId },
    include: { workforce: { select: { id: true, firstName: true, lastName: true } } },
  });
  if (!assignment) return res.status(404).json({ message: 'Affectation introuvable' });

  const destId = String(req.body.chantierId || chantierId).trim();
  const dest = await prisma.chantier.findUnique({ where: { id: destId }, select: { id: true, name: true } });
  if (!dest) return res.status(404).json({ message: 'Chantier de destination introuvable' });
  const tranche = req.body.tranche ? String(req.body.tranche).trim() : null;

  const duplicate = destId === chantierId
    ? null
    : await prisma.workforceAssignment.findFirst({
      where: { workforceId: assignment.workforceId, chantierId: destId, NOT: { id: assignmentId } },
    });

  if (destId !== chantierId) await leaveTodayPointage(chantierId, assignment.workforceId);
  const arrival = destId !== chantierId
    ? { startDate: todayPointageDate(), endDate: null, suspendedFrom: null, suspendedUntil: null }
    : {};
  let updated;
  if (duplicate) {
    await releaseWorkerFromOtherSites(assignment.workforceId, destId);
    updated = await prisma.workforceAssignment.update({
      where: { id: duplicate.id },
      data: { tranche: tranche ?? duplicate.tranche, ...arrival },
      include: { workforce: true, chantier: { select: { id: true, name: true } } },
    });
  } else {
    updated = await prisma.workforceAssignment.update({
      where: { id: assignmentId },
      data: { chantierId: destId, tranche, ...arrival },
      include: { workforce: true, chantier: { select: { id: true, name: true } } },
    });
    if (destId !== chantierId) {
      await releaseWorkerFromOtherSites(assignment.workforceId, destId, assignmentId);
    }
  }
  await enterTodayPointage(destId, assignment.workforceId, tranche ?? updated.tranche);
  await audit(
    req,
    'affectation',
    'Chantier',
    destId,
    `${assignment.workforce.firstName} ${assignment.workforce.lastName} → ${dest.name}${tranche ? ` — ${tranche}` : ''}`,
  );
  res.json(updated);
});

router.delete('/:id/assign/:assignmentId', async (req, res) => {
  const chantierId = String(req.params.id);
  const assignmentId = String(req.params.assignmentId);
  const assignment = await prisma.workforceAssignment.findFirst({
    where: { id: assignmentId, chantierId },
    include: { workforce: { select: { firstName: true, lastName: true } } },
  });
  if (!assignment) return res.status(404).json({ message: 'Affectation introuvable' });
  await prisma.workforceAssignment.delete({ where: { id: assignmentId } });
  await leaveTodayPointage(chantierId, assignment.workforceId);
  await audit(
    req,
    'désaffectation',
    'Chantier',
    chantierId,
    `${assignment.workforce.firstName} ${assignment.workforce.lastName}`
  );
  res.json({ ok: true });
});

router.post('/:id/cameras', async (req, res) => {
  const chantierId = String(req.params.id);
  const { name, url, zone } = req.body;
  if (!name?.trim() || !url?.trim()) {
    return res.status(400).json({ message: 'Nom et URL de la caméra requis' });
  }
  const camera = await prisma.chantierCamera.create({
    data: {
      chantierId,
      name: String(name).trim(),
      url: String(url).trim(),
      zone: zone ? String(zone).trim() : null,
    },
  });
  await audit(req, 'création', 'ChantierCamera', camera.id, camera.name);
  res.status(201).json(camera);
});

router.put('/:id/cameras/:cameraId', async (req, res) => {
  const camera = await prisma.chantierCamera.findFirst({
    where: { id: String(req.params.cameraId), chantierId: String(req.params.id) },
  });
  if (!camera) return res.status(404).json({ message: 'Caméra introuvable' });
  const updated = await prisma.chantierCamera.update({
    where: { id: camera.id },
    data: {
      name: req.body.name != null ? String(req.body.name).trim() : undefined,
      url: req.body.url != null ? String(req.body.url).trim() : undefined,
      zone: req.body.zone !== undefined ? (req.body.zone ? String(req.body.zone).trim() : null) : undefined,
      isActive: req.body.isActive !== undefined ? Boolean(req.body.isActive) : undefined,
    },
  });
  await audit(req, 'modification', 'ChantierCamera', updated.id, updated.name);
  res.json(updated);
});

router.delete('/:id/cameras/:cameraId', async (req, res) => {
  const camera = await prisma.chantierCamera.findFirst({
    where: { id: String(req.params.cameraId), chantierId: String(req.params.id) },
  });
  if (!camera) return res.status(404).json({ message: 'Caméra introuvable' });
  await prisma.chantierCamera.delete({ where: { id: camera.id } });
  await audit(req, 'suppression', 'ChantierCamera', camera.id, camera.name);
  res.json({ ok: true });
});

router.put('/:id/progress/order', async (req, res) => {
  const chantierId = String(req.params.id);
  const tranche = String(req.body.tranche || '').trim();
  const ids: string[] = Array.isArray(req.body.ids) ? req.body.ids.map((id: unknown) => String(id)) : [];
  if (!tranche || !ids.length) return res.status(400).json({ message: 'Ordre invalide' });
  const rows = await prisma.workProgress.findMany({
    where: { chantierId, tranche },
    select: { id: true },
  });
  const allowed = new Set(rows.map((row) => row.id));
  const ordered = ids.filter((id) => allowed.has(id));
  for (const row of rows) {
    if (!ordered.includes(row.id)) ordered.push(row.id);
  }
  for (let i = 0; i < ordered.length; i++) {
    await prisma.$executeRawUnsafe(
      'UPDATE WorkProgress SET sortOrder = ? WHERE id = ? AND chantierId = ?',
      i + 1,
      ordered[i],
      chantierId,
    );
  }
  res.json({ ok: true });
});

router.get('/:id/progress', async (req, res) => {
  res.json(await prisma.workProgress.findMany({ where: { chantierId: req.params.id } }));
});

router.post('/:id/progress', async (req, res) => {
  const phases = validateWorkProgressPhases(req.body.phases);
  if ('message' in phases) return res.status(400).json({ message: phases.message });

  const percent = Math.min(100, Math.max(0, Number(req.body.percent || 0)));
  const progress = await prisma.workProgress.create({
    data: {
      chantierId: req.params.id,
      tranche: req.body.tranche,
      groupe: req.body.groupe,
      etage: req.body.etage,
      taskName: req.body.taskName,
      percent,
      remark: req.body.remark,
      phases,
    },
  });
  const all = await prisma.workProgress.findMany({ where: { chantierId: req.params.id } });
  const avg = all.length ? all.reduce((s, p) => s + p.percent, 0) / all.length : 0;
  await prisma.chantier.update({ where: { id: req.params.id }, data: { progressPct: avg } });
  res.status(201).json(progress);
});

router.post('/:id/progress/init', async (req, res) => {
  const { tranche, trancheId } = req.body;
  let trancheName = tranche ? String(tranche).trim() : '';
  if (trancheId) {
    const t = await prisma.chantierTranche.findFirst({
      where: { id: String(trancheId), chantierId: req.params.id },
    });
    if (t) trancheName = t.name;
  }
  if (!trancheName) return res.status(400).json({ message: 'Tranche requise' });
  const created = await seedStandardTrancheProgress(String(req.params.id), trancheName);
  res.status(201).json({ created: created.length, tasks: created });
});

router.post('/:id/photo', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'Fichier requis' });
  const ext = path.extname(req.file.originalname).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
    return res.status(400).json({ message: 'Format : JPG, PNG ou WebP' });
  }
  const photo = `/uploads/${req.file.filename}`;
  const chantier = await prisma.chantier.update({
    where: { id: String(req.params.id) },
    data: { photo },
  });
  await audit(req, 'photo', 'Chantier', chantier.id, chantier.name);
  res.json(chantier);
});

router.get('/:id/images', async (req, res) => {
  const chantierId = String(req.params.id);
  const images = await prisma.chantierImage.findMany({
    where: { chantierId },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  });
  res.json(images);
});

router.post('/:id/images', upload.array('files', 30), async (req, res) => {
  const files = req.files as Express.Multer.File[] | undefined;
  if (!files?.length) return res.status(400).json({ message: 'Fichier(s) requis' });
  const chantierId = String(req.params.id);
  const chantier = await prisma.chantier.findUnique({ where: { id: chantierId }, select: { id: true, photo: true } });
  if (!chantier) return res.status(404).json({ message: 'Chantier introuvable' });

  const count = await prisma.chantierImage.count({ where: { chantierId } });
  const created: { id: string; path: string }[] = [];
  let order = count;

  for (const file of files) {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!IMAGE_EXT.includes(ext)) continue;
    const imagePath = `/uploads/${file.filename}`;
    const img = await prisma.chantierImage.create({
      data: { chantierId, path: imagePath, sortOrder: order },
    });
    created.push({ id: img.id, path: img.path });
    order++;
  }

  if (!created.length) {
    return res.status(400).json({ message: 'Format image : JPG, PNG ou WebP' });
  }

  if (!chantier.photo) {
    await prisma.chantier.update({ where: { id: chantierId }, data: { photo: created[0].path } });
  }

  await audit(req, 'images', 'Chantier', chantierId, `${created.length} image(s)`);
  res.status(201).json({ created });
});

router.post('/:id/images/:imageId/cover', async (req, res) => {
  const chantierId = String(req.params.id);
  const imageId = String(req.params.imageId);
  const img = await prisma.chantierImage.findFirst({ where: { id: imageId, chantierId } });
  if (!img) return res.status(404).json({ message: 'Image introuvable' });
  const chantier = await prisma.chantier.update({
    where: { id: chantierId },
    data: { photo: img.path },
  });
  res.json(chantier);
});

router.delete('/:id/images/:imageId', async (req, res) => {
  const chantierId = String(req.params.id);
  const imageId = String(req.params.imageId);
  const img = await prisma.chantierImage.findFirst({ where: { id: imageId, chantierId } });
  if (!img) return res.status(404).json({ message: 'Image introuvable' });

  const chantier = await prisma.chantier.findUnique({ where: { id: chantierId }, select: { photo: true } });
  await prisma.chantierImage.delete({ where: { id: imageId } });

  if (chantier?.photo === img.path) {
    const next = await prisma.chantierImage.findFirst({
      where: { chantierId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    await prisma.chantier.update({
      where: { id: chantierId },
      data: { photo: next?.path ?? null },
    });
  }

  await audit(req, 'suppression', 'ChantierImage', imageId, img.path);
  res.json({ ok: true });
});

router.delete('/:id/photo', async (req, res) => {
  const chantierId = String(req.params.id);
  const chantier = await prisma.chantier.update({
    where: { id: chantierId },
    data: { photo: null },
  });
  await audit(req, 'photo', 'Chantier', chantier.id, 'suppression couverture');
  res.json(chantier);
});

function subcontractorInclude() {
  return {
    workProgress: { select: { id: true, taskName: true, tranche: true, percent: true, phases: true } },
    follows: { orderBy: { sortOrder: 'asc' as const } },
    payments: { orderBy: { date: 'desc' as const } },
  };
}

function phaseAnchor(phases: unknown, label: string | null) {
  if (!Array.isArray(phases) || !label) return null;
  const found = phases.find((phase) => String((phase as { label?: string }).label || '') === label) as { percent?: number } | undefined;
  const anchor = Number(found?.percent);
  return Number.isFinite(anchor) ? anchor : null;
}

async function refreshSubcontract(id: string) {
  const sub = await prisma.chantierSubcontractor.findUnique({
    where: { id },
    include: { follows: true, payments: true, workProgress: { select: { percent: true, phases: true } } },
  });
  if (!sub) return null;
  const paidAmount = sub.payments.reduce((s, p) => s + p.amount, 0);
  const followAvg = sub.follows.length
    ? Math.round(sub.follows.reduce((sum, f) => sum + Number(f.percent || 0), 0) / sub.follows.length)
    : Number(sub.progressPct || 0);
  const taskPercent = sub.workProgress ? Math.round(Number(sub.workProgress.percent) || 0) : null;
  let progressPct = followAvg;
  if (taskPercent != null) {
    if (sub.scope === 'phase') {
      const anchor = phaseAnchor(sub.workProgress?.phases, sub.phaseLabel);
      progressPct = taskPercent >= 100 || (anchor != null && taskPercent >= anchor) ? 100 : followAvg;
    } else {
      progressPct = Math.max(followAvg, taskPercent);
    }
  }
  if (progressPct >= 100) {
    const pending = sub.follows.filter((follow) => Number(follow.percent) < 100);
    if (pending.length) {
      await prisma.subcontractFollow.updateMany({
        where: { id: { in: pending.map((follow) => follow.id) } },
        data: { percent: 100, validated: true, validatedAt: new Date() },
      });
    }
  }
  const done = progressPct >= 100;
  const updated = await prisma.chantierSubcontractor.update({
    where: { id },
    data: {
      paidAmount,
      progressPct,
      status: done ? 'termine' : 'actif',
    },
    include: subcontractorInclude(),
  });
  const [withRefs] = await attachSubcontractPaymentRefs([updated]);
  return withRefs;
}

router.get('/:id/subcontractors', async (req, res) => {
  const found = await prisma.chantierSubcontractor.findMany({
    where: { chantierId: String(req.params.id) },
    include: subcontractorInclude(),
    orderBy: { companyName: 'asc' },
  });
  const items = [];
  for (const item of found) {
    const taskPercent = item.workProgress ? Math.round(Number(item.workProgress.percent) || 0) : null;
    const behindLot = taskPercent != null && taskPercent > Number(item.progressPct || 0);
    const next = behindLot ? await refreshSubcontract(item.id) : item;
    if (next) items.push(next);
  }
  const map = await entrepriseMapByName();
  const withRefs = await attachSubcontractPaymentRefs(items);
  res.json(withRefs.map((item) => ({
    ...item,
    entrepriseId: map.get(String(item.companyName || '').trim().toLowerCase())?.id || null,
  })));
});

router.post('/:id/subcontractors', async (req, res) => {
  const chantierId = String(req.params.id);
  const companyName = String(req.body.companyName || '').trim();
  if (!companyName) return res.status(400).json({ message: 'Entreprise requise' });
  const amount = req.body.amount != null && req.body.amount !== '' ? Number(req.body.amount) : null;
  if (amount != null && (!Number.isFinite(amount) || amount < 0)) {
    return res.status(400).json({ message: 'Montant invalide' });
  }
  const workProgressId = req.body.workProgressId ? String(req.body.workProgressId) : null;
  const scope = req.body.scope === 'phase' ? 'phase' : 'task';
  let corpsEtat = req.body.corpsEtat ? String(req.body.corpsEtat).trim() : null;
  let tranche = req.body.tranche ? String(req.body.tranche).trim() : null;
  let phaseLabel = req.body.phaseLabel ? String(req.body.phaseLabel).trim() : null;
  const follows: Array<{ label: string; percent: number; sortOrder: number }> = [];

  if (workProgressId) {
    const task = await prisma.workProgress.findFirst({ where: { id: workProgressId, chantierId } });
    if (!task) return res.status(404).json({ message: 'Tâche introuvable sur ce chantier' });
    corpsEtat = task.taskName;
    tranche = task.tranche;
    const stored = Array.isArray(task.phases) ? task.phases as Array<{ label?: string; percent?: number }> : [];
    const standardLot = STANDARD_TRANCHE_LOTS.find((lot) => lot.name === task.taskName);
    const phases = stored.length ? stored : (standardLot ? buildStandardLotPhases(standardLot) : []);
    if (scope === 'phase') {
      const phase = phases.find((p) => String(p.label || '') === phaseLabel) || (phaseLabel ? { label: phaseLabel, percent: 100 } : null);
      if (!phase) return res.status(400).json({ message: 'Choisissez une phase' });
      follows.push({ label: String(phase.label), percent: 0, sortOrder: 0 });
      phaseLabel = String(phase.label);
    } else if (phases.length) {
      phases.forEach((p, i) => follows.push({ label: String(p.label || `Phase ${i + 1}`), percent: 0, sortOrder: i }));
      phaseLabel = null;
    } else {
      follows.push({ label: task.taskName, percent: 0, sortOrder: 0 });
      phaseLabel = null;
    }
  }

  const sub = await prisma.chantierSubcontractor.create({
    data: {
      chantierId,
      companyName,
      corpsEtat,
      phone: req.body.phone ? String(req.body.phone).trim() : null,
      amount,
      status: 'actif',
      remark: req.body.remark ? String(req.body.remark).trim() : null,
      workProgressId,
      scope,
      phaseLabel,
      tranche,
      follows: follows.length ? { create: follows } : undefined,
    },
    include: subcontractorInclude(),
  });
  await createEntreprise({ companyName, phone: req.body.phone ? String(req.body.phone).trim() : null });
  res.status(201).json(sub);
});

router.put('/:id/subcontractors/:subId/follows/:followId', async (req, res) => {
  const follow = await prisma.subcontractFollow.findFirst({
    where: {
      id: String(req.params.followId),
      subcontractor: { id: String(req.params.subId), chantierId: String(req.params.id) },
    },
  });
  if (!follow) return res.status(404).json({ message: 'Phase introuvable' });
  const data: { percent?: number; validated: boolean; validatedAt: Date | null } = {
    validated: follow.validated,
    validatedAt: follow.validatedAt,
  };
  if (req.body.percent !== undefined) {
    const percent = Math.max(0, Math.min(100, Number(req.body.percent)));
    if (!Number.isFinite(percent)) return res.status(400).json({ message: 'Avancement invalide' });
    data.percent = percent;
    data.validated = percent >= 100;
    data.validatedAt = percent >= 100 ? new Date() : null;
  } else if (req.body.validated !== undefined) {
    data.validated = !!req.body.validated;
    data.validatedAt = data.validated ? new Date() : null;
    if (data.validated) data.percent = 100;
  }
  await prisma.subcontractFollow.update({
    where: { id: follow.id },
    data,
  });
  if ((data.percent || 0) >= 100 && String(follow.label || '').trim().toLowerCase() === 'validation') {
    await prisma.subcontractFollow.updateMany({
      where: { subcontractorId: follow.subcontractorId },
      data: { percent: 100, validated: true, validatedAt: new Date() },
    });
  }
  res.json(await refreshSubcontract(String(req.params.subId)));
});

function phaseRemark(body: { phaseLabel?: unknown; remark?: unknown }, previous?: string | null) {
  const phaseLabel = body.phaseLabel != null
    ? String(body.phaseLabel).trim()
    : String(previous || '').match(/^\[phase:(.*?)\]/)?.[1] || '';
  const note = body.remark != null
    ? String(body.remark).trim()
    : String(previous || '').replace(/^\[phase:.*?\]\s*/, '').trim();
  if (phaseLabel && note) return `[phase:${phaseLabel}] ${note}`;
  if (phaseLabel) return `[phase:${phaseLabel}]`;
  return note || null;
}

router.post('/:id/subcontractors/:subId/payments', async (req, res) => {
  const sub = await prisma.chantierSubcontractor.findFirst({
    where: { id: String(req.params.subId), chantierId: String(req.params.id) },
    include: { payments: true },
  });
  if (!sub) return res.status(404).json({ message: 'Sous-traitance introuvable' });
  const amount = Number(req.body.amount);
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ message: 'Montant invalide' });
  const bankAccount = await assertBankAccount(req.body.cashAccountId);
  if ('error' in bankAccount && bankAccount.error) return res.status(400).json({ message: bankAccount.error });
  const already = sub.payments.reduce((s, p) => s + p.amount, 0);
  const cap = sub.amount ?? 0;
  if (cap > 0 && already + amount > cap + 0.01) {
    return res.status(400).json({ message: `Le paiement dépasse le montant de sous-traitance (reste ${(cap - already).toLocaleString('fr-MA')} MAD)` });
  }
  const created = await prisma.subcontractorPayment.create({
    data: {
      subcontractorId: sub.id,
      amount,
      kind: req.body.kind === 'solde' || req.body.kind === 'situation' ? String(req.body.kind) : 'avance',
      paymentMode: req.body.paymentMode ? String(req.body.paymentMode) : null,
      date: req.body.date ? new Date(String(req.body.date)) : new Date(),
      remark: phaseRemark(req.body),
    },
  });
  const reference = String(req.body.operationNo || req.body.reference || '').trim();
  await saveSubcontractPaymentReference(created.id, reference || null);
  await prisma.$executeRawUnsafe(
    `UPDATE SubcontractorPayment SET cashAccountId = ? WHERE id = ?`,
    bankAccount.accountId,
    created.id,
  );
  await syncSubcontractPaymentMovement({ ...created, reference }, sub, req);
  res.status(201).json(await refreshSubcontract(sub.id));
});

router.put('/:id/subcontractors/:subId/payments/:payId', async (req, res) => {
  const sub = await prisma.chantierSubcontractor.findFirst({
    where: { id: String(req.params.subId), chantierId: String(req.params.id) },
    include: { payments: true },
  });
  if (!sub) return res.status(404).json({ message: 'Sous-traitance introuvable' });
  const pay = sub.payments.find((row) => row.id === String(req.params.payId));
  if (!pay) return res.status(404).json({ message: 'Avance introuvable' });
  const amount = req.body.amount != null ? Number(req.body.amount) : pay.amount;
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ message: 'Montant invalide' });
  const bankAccount = await assertBankAccount(req.body.cashAccountId);
  if ('error' in bankAccount && bankAccount.error) return res.status(400).json({ message: bankAccount.error });
  const others = sub.payments.filter((row) => row.id !== pay.id).reduce((sum, row) => sum + row.amount, 0);
  const cap = sub.amount ?? 0;
  if (cap > 0 && others + amount > cap + 0.01) {
    return res.status(400).json({ message: `Le paiement dépasse le montant de sous-traitance (reste ${(cap - others).toLocaleString('fr-MA')} MAD)` });
  }
  const updated = await prisma.subcontractorPayment.update({
    where: { id: pay.id },
    data: {
      amount,
      kind: req.body.kind === 'solde' || req.body.kind === 'situation' || req.body.kind === 'avance'
        ? String(req.body.kind)
        : pay.kind,
      paymentMode: req.body.paymentMode !== undefined
        ? (req.body.paymentMode ? String(req.body.paymentMode) : null)
        : pay.paymentMode,
      date: req.body.date ? new Date(String(req.body.date)) : pay.date,
      remark: phaseRemark(req.body, pay.remark),
    },
  });
  let reference = '';
  if (req.body.operationNo !== undefined || req.body.reference !== undefined) {
    reference = String(req.body.operationNo ?? req.body.reference ?? '').trim();
    await saveSubcontractPaymentReference(updated.id, reference || null);
  } else {
    try {
      const rows = await prisma.$queryRawUnsafe<Array<{ reference: string | null }>>(
        'SELECT reference FROM "SubcontractorPayment" WHERE id = ? LIMIT 1',
        updated.id,
      );
      reference = String(rows[0]?.reference || '').trim();
    } catch {
      reference = '';
    }
  }
  await prisma.$executeRawUnsafe(
    `UPDATE SubcontractorPayment SET cashAccountId = ? WHERE id = ?`,
    bankAccount.accountId,
    updated.id,
  );
  await syncSubcontractPaymentMovement({ ...updated, reference }, sub, req);
  res.json(await refreshSubcontract(sub.id));
});

router.delete('/:id/subcontractors/:subId/payments/:payId', async (req, res) => {
  const sub = await prisma.chantierSubcontractor.findFirst({
    where: { id: String(req.params.subId), chantierId: String(req.params.id) },
    include: { payments: true },
  });
  if (!sub) return res.status(404).json({ message: 'Sous-traitance introuvable' });
  const pay = sub.payments.find((row) => row.id === String(req.params.payId));
  if (!pay) return res.status(404).json({ message: 'Avance introuvable' });
  await prisma.subcontractorPayment.delete({ where: { id: pay.id } });
  await removeAutomaticMovement('sous_traitance', pay.id);
  res.json(await refreshSubcontract(sub.id));
});

router.put('/:id/subcontractors/:subId', async (req, res) => {
  const sub = await prisma.chantierSubcontractor.findFirst({
    where: { id: String(req.params.subId), chantierId: String(req.params.id) },
  });
  if (!sub) return res.status(404).json({ message: 'Sous-traitant introuvable' });
  await prisma.chantierSubcontractor.update({
    where: { id: sub.id },
    data: {
      companyName: req.body.companyName != null ? String(req.body.companyName).trim() : undefined,
      corpsEtat: req.body.corpsEtat !== undefined ? (req.body.corpsEtat ? String(req.body.corpsEtat).trim() : null) : undefined,
      phone: req.body.phone !== undefined ? (req.body.phone ? String(req.body.phone).trim() : null) : undefined,
      amount: req.body.amount !== undefined ? (req.body.amount ? Number(req.body.amount) : null) : undefined,
      progressPct: req.body.progressPct !== undefined ? Number(req.body.progressPct) : undefined,
      paidAmount: req.body.paidAmount !== undefined ? Number(req.body.paidAmount) : undefined,
      status: req.body.status != null ? String(req.body.status) : undefined,
      remark: req.body.remark !== undefined ? (req.body.remark ? String(req.body.remark).trim() : null) : undefined,
    },
  });
  if (req.body.progressPct !== undefined && Number(req.body.progressPct) >= 100) {
    await prisma.subcontractFollow.updateMany({
      where: { subcontractorId: sub.id },
      data: { percent: 100, validated: true, validatedAt: new Date() },
    });
  }
  res.json(await refreshSubcontract(sub.id));
});

router.delete('/:id/subcontractors/:subId', async (req, res) => {
  const sub = await prisma.chantierSubcontractor.findFirst({
    where: { id: String(req.params.subId), chantierId: String(req.params.id) },
  });
  if (!sub) return res.status(404).json({ message: 'Sous-traitant introuvable' });
  await prisma.chantierSubcontractor.delete({ where: { id: sub.id } });
  res.json({ ok: true });
});

export default router;
