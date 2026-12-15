import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requirePermission } from '../middleware/permissions.js';
import { audit } from '../lib/audit.js';
import { prisma } from '../lib/prisma.js';
import { sendExcel } from '../lib/exportExcel.js';
import { parseRib } from '../lib/rib.js';
import { parseIce } from '../lib/supplierIds.js';
import { uploadExcel } from '../lib/upload.js';
import {
  backfillEntreprisesFromSubcontracts,
  createEntreprise,
  deleteEntreprise,
  engagementCountsByCompany,
  getEntreprise,
  listEntreprises,
  listSubcontractsForCompany,
  updateEntreprise,
} from '../lib/entreprises.js';
import { importEntrepriseRows, parseCsvEntrepriseRows, parseExcelEntrepriseRows } from '../lib/importEntreprises.js';

const router = Router();
router.use(requireAuth);
router.use(requirePermission);

backfillEntreprisesFromSubcontracts().catch(() => {});

type ListedEntreprise = Awaited<ReturnType<typeof listEntreprises>>[number] & { engagements: number; finished: number };

async function listedEntreprises(query: Record<string, unknown>) {
  const q = String(query.q || '').trim();
  const active = String(query.active || '');
  const engaged = String(query.engaged || '');
  const sort = String(query.sort || 'companyName');
  const order = query.order === 'desc' ? -1 : 1;
  const [rows, counts] = await Promise.all([listEntreprises(q, active), engagementCountsByCompany()]);
  let items: ListedEntreprise[] = rows.map((item) => {
    const bucket = counts.get(item.companyName.trim().toLowerCase());
    return { ...item, engagements: bucket?.engagements || 0, finished: bucket?.finished || 0 };
  });
  if (engaged === 'true') items = items.filter((item) => item.engagements > 0);
  else if (engaged === 'false') items = items.filter((item) => item.engagements === 0);
  else if (engaged === 'finished') items = items.filter((item) => item.finished > 0);
  else if (engaged === 'open') items = items.filter((item) => item.engagements > item.finished);
  items.sort((a, b) => {
    if (sort === 'reference') return a.reference.localeCompare(b.reference, 'fr') * order;
    if (sort === 'engagements') return (a.engagements - b.engagements) * order;
    if (sort === 'finished') return (a.finished - b.finished) * order;
    return a.companyName.localeCompare(b.companyName, 'fr', { sensitivity: 'base' }) * order;
  });
  return items;
}

function statsOf(items: ListedEntreprise[]) {
  let engaged = 0;
  let finished = 0;
  let open = 0;
  for (const item of items) {
    if (!item.engagements) continue;
    engaged += 1;
    finished += item.finished;
    open += item.engagements - item.finished;
  }
  return {
    total: items.length,
    active: items.filter((item) => item.isActive).length,
    engaged,
    finished,
    open,
  };
}

router.get('/', async (req, res) => {
  const items = await listedEntreprises(req.query);
  res.json({ items, total: items.length, page: 1, pages: 1 });
});

router.get('/stats', async (req, res) => {
  res.json(statsOf(await listedEntreprises(req.query)));
});

function exportRows(items: ListedEntreprise[]) {
  return items.map((item) => ({
    Référence: item.reference,
    Entreprise: item.companyName,
    Téléphone: item.phone || '',
    Email: item.email || '',
    Adresse: item.address || '',
    ICE: item.ice || '',
    Banque: item.bankName || '',
    RIB: item.rib || '',
    Remarque: item.remark || '',
    Engagements: item.engagements,
    Terminés: item.finished,
    Actif: item.isActive ? 'Oui' : 'Non',
  }));
}

router.get('/export/csv', async (req, res) => {
  const rows = exportRows(await listedEntreprises(req.query));
  const header = Object.keys(rows[0] || {
    Référence: '', Entreprise: '', Téléphone: '', Email: '', Adresse: '', ICE: '', Banque: '', RIB: '', Remarque: '', Engagements: '', Terminés: '', Actif: '',
  }).join(';');
  const body = rows.map((row) => Object.values(row).map((value) => String(value).replace(/;/g, ',')).join(';'));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename=entreprises-gic.csv');
  res.send(`\uFEFF${[header, ...body].join('\n')}`);
});

router.get('/export/xlsx', async (req, res) => {
  sendExcel(res, 'entreprises-gic.xlsx', 'Entreprises', exportRows(await listedEntreprises(req.query)));
});

router.post('/import/csv', async (req, res) => {
  const csv = req.body?.csv;
  if (!csv || typeof csv !== 'string') return res.status(400).json({ message: 'Contenu CSV requis' });
  const result = await importEntrepriseRows(parseCsvEntrepriseRows(csv));
  await audit(req, 'import_csv', 'Entreprise', undefined, `${result.created} créés`);
  res.json(result);
});

router.post('/import/xlsx', uploadExcel.single('file'), async (req, res) => {
  if (!req.file?.buffer) return res.status(400).json({ message: 'Fichier Excel (.xlsx) requis' });
  const rows = parseExcelEntrepriseRows(req.file.buffer);
  if (!rows.length) return res.status(400).json({ message: 'Fichier vide ou format non reconnu' });
  const result = await importEntrepriseRows(rows);
  await audit(req, 'import_xlsx', 'Entreprise', undefined, `${result.created} créés`);
  res.json(result);
});

router.post('/', async (req, res, next) => {
  const companyName = String(req.body.companyName || '').trim();
  const phone = String(req.body.phone || '').trim();
  if (!companyName) return res.status(400).json({ message: 'Entreprise requise' });
  if (!phone) return res.status(400).json({ message: 'Le téléphone est obligatoire' });
  const parsedIce = parseIce(req.body.ice, true);
  if (parsedIce.error) return res.status(400).json({ message: parsedIce.error });
  const rib = parseRib(req.body.rib);
  if (rib.error) return res.status(400).json({ message: rib.error });
  try {
    const created = await createEntreprise({
      companyName,
      phone,
      email: req.body.email ? String(req.body.email).trim() : null,
      address: req.body.address ? String(req.body.address).trim() : null,
      ice: parsedIce.ice,
      bankName: req.body.bankName ? String(req.body.bankName).trim() : null,
      rib: rib.rib,
      remark: req.body.remark ? String(req.body.remark).trim() : null,
    });
    await audit(req, 'création', 'Entreprise', created.id, created.companyName);
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

router.get('/:id/history', async (req, res) => {
  const entrepriseId = String(req.params.id);
  const item = await getEntreprise(entrepriseId);
  if (!item) return res.status(404).json({ message: 'Entreprise introuvable' });
  const logs = await prisma.auditLog.findMany({
    where: {
      OR: [
        { entity: 'Entreprise', entityId: entrepriseId },
        { details: { contains: entrepriseId } },
      ],
    },
    include: { user: { select: { firstName: true, lastName: true, email: true } } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json(logs);
});

router.get('/:id', async (req, res) => {
  try {
    const item = await getEntreprise(String(req.params.id));
    if (!item) return res.status(404).json({ message: 'Entreprise introuvable' });
    let subcontractors: Awaited<ReturnType<typeof listSubcontractsForCompany>> = [];
    try {
      subcontractors = await listSubcontractsForCompany(item.companyName);
    } catch (err) {
      console.error('[entreprises] sous-traitances', err);
    }
    const amount = subcontractors.reduce((s, row) => s + Number(row.amount || 0), 0);
    const paid = subcontractors.reduce((s, row) => s + Number(row.paidAmount || 0), 0);
    res.json({
      ...item,
      subcontractors,
      totals: {
        count: subcontractors.length,
        amount,
        paid,
        remaining: Math.max(0, amount - paid),
        sites: new Set(subcontractors.map((row) => row.chantierId)).size,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Erreur serveur';
    res.status(500).json({ message });
  }
});

router.put('/:id', async (req, res, next) => {
  if (req.body.companyName !== undefined && !String(req.body.companyName || '').trim()) {
    return res.status(400).json({ message: 'Entreprise requise' });
  }
  if (req.body.phone !== undefined && !String(req.body.phone || '').trim()) {
    return res.status(400).json({ message: 'Le téléphone est obligatoire' });
  }
  const rib = req.body.rib !== undefined ? parseRib(req.body.rib) : null;
  if (rib?.error) return res.status(400).json({ message: rib.error });
  let item;
  try {
    item = await updateEntreprise(String(req.params.id), {
    companyName: req.body.companyName != null ? String(req.body.companyName).trim() : undefined,
    phone: req.body.phone !== undefined ? String(req.body.phone).trim() : undefined,
    email: req.body.email !== undefined ? (req.body.email ? String(req.body.email).trim() : null) : undefined,
    address: req.body.address !== undefined ? (req.body.address ? String(req.body.address).trim() : null) : undefined,
    ice: req.body.ice !== undefined ? (req.body.ice ? String(req.body.ice).trim() : null) : undefined,
    bankName: req.body.bankName !== undefined ? (req.body.bankName ? String(req.body.bankName).trim() : null) : undefined,
    rib: rib ? rib.rib : undefined,
    remark: req.body.remark !== undefined ? (req.body.remark ? String(req.body.remark).trim() : null) : undefined,
    isActive: req.body.isActive !== undefined ? Boolean(req.body.isActive) : undefined,
    });
  } catch (err) {
    return next(err);
  }
  if (!item) return res.status(404).json({ message: 'Entreprise introuvable' });
  await audit(req, 'modification', 'Entreprise', item.id, item.companyName);
  res.json(item);
});

router.delete('/:id', async (req, res) => {
  const item = await getEntreprise(String(req.params.id));
  if (!item) return res.status(404).json({ message: 'Entreprise introuvable' });
  await deleteEntreprise(item.id);
  await audit(req, 'suppression', 'Entreprise', item.id, item.companyName);
  res.json({ ok: true });
});

export default router;
