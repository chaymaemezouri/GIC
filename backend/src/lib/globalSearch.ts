import { prisma } from './prisma.js';
import { phoneNeedles } from './searchText.js';

export type SearchHit = { type: string; id: string; label: string; path: string };

const TAKE = 20;

function needles(q: string) {
  return [...new Set([q, ...phoneNeedles(q)].map((n) => n.trim()).filter(Boolean))];
}

function orFields(q: string, fields: string[]) {
  return {
    OR: fields.flatMap((field) => needles(q).map((needle) => ({ [field]: { contains: needle } }))),
  };
}

function person(row: { firstName?: string | null; lastName?: string | null; reference?: string | null }) {
  const name = `${row.firstName || ''} ${row.lastName || ''}`.trim();
  return row.reference ? `${name} · ${row.reference}` : name || row.reference || '';
}

async function safe<T>(run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run();
  } catch (err) {
    console.error('global search', err);
    return fallback;
  }
}

export async function globalSearch(raw: string): Promise<SearchHit[]> {
  const q = raw.trim();
  if (q.length < 2) return [];

  const [
    clients, agents, reconnus, entreprises, mandants, projects, properties,
    sales, rentals, payments, schedules, cash, officeCash, suppliers, purchases, lines,
    chantiers, tasks, stocks, subs, siteTranches, workers, staff, users, engins,
    maintenances, missions, documents, archives, notifications, tranches, blocs, lots, floors,
    fuels, expenses,
  ] = await Promise.all([
    safe(() => prisma.client.findMany({ where: orFields(q, ['firstName', 'lastName', 'reference', 'email', 'phone1', 'phone2', 'identityNumber', 'address', 'remark']), take: TAKE }), []),
    safe(() => prisma.agent.findMany({ where: orFields(q, ['firstName', 'lastName', 'reference', 'email', 'phone1', 'phone2', 'address', 'remark']), take: TAKE }), []),
    safe(() => prisma.reconnu.findMany({ where: orFields(q, ['firstName', 'lastName', 'reference', 'phone1', 'phone2', 'address', 'relation', 'remark']), take: TAKE }), []),
    safe(() => prisma.entreprise.findMany({ where: orFields(q, ['companyName', 'reference', 'phone', 'email', 'address', 'ice', 'remark']), take: TAKE }), []),
    safe(() => prisma.mandant.findMany({ where: orFields(q, ['firstName', 'lastName', 'reference', 'email', 'phone1', 'phone2', 'identityNumber', 'address', 'remark']), take: TAKE }), []),
    safe(() => prisma.project.findMany({ where: orFields(q, ['name', 'reference', 'city', 'address', 'description', 'remark']), take: TAKE }), []),
    safe(() => prisma.property.findMany({ where: orFields(q, ['name', 'reference', 'titleNumber', 'city', 'description', 'contractualDesc']), take: TAKE }), []),
    safe(() => prisma.sale.findMany({
      where: {
        OR: [
          ...orFields(q, ['reference', 'description', 'contractType', 'status']).OR,
          { client: orFields(q, ['firstName', 'lastName', 'reference']) },
          { property: orFields(q, ['name', 'reference']) },
        ],
      },
      include: { client: { select: { firstName: true, lastName: true } }, property: { select: { name: true } } },
      take: TAKE,
    }), []),
    safe(() => prisma.rental.findMany({
      where: {
        OR: [
          ...orFields(q, ['reference', 'description', 'status']).OR,
          { client: orFields(q, ['firstName', 'lastName', 'reference']) },
          { property: orFields(q, ['name', 'reference']) },
        ],
      },
      include: { client: { select: { firstName: true, lastName: true } }, property: { select: { name: true } } },
      take: TAKE,
    }), []),
    safe(() => prisma.payment.findMany({ where: orFields(q, ['receiptNo', 'internalRef', 'operationNo', 'payerName', 'nature', 'bank']), take: TAKE }), []),
    safe(() => prisma.paymentSchedule.findMany({ where: orFields(q, ['label', 'remark', 'kind']), take: TAKE }), []),
    safe(() => prisma.cashMovement.findMany({ where: orFields(q, ['designation', 'remark', 'notation']), take: TAKE }), []),
    safe(() => prisma.officeCashMovement.findMany({ where: orFields(q, ['designation', 'workLabel', 'reconnuName', 'remark', 'purpose']), take: TAKE }), []),
    safe(() => prisma.supplier.findMany({ where: orFields(q, ['companyName', 'contactName', 'reference', 'phone1', 'phone2', 'email', 'ice', 'cin', 'address']), take: TAKE }), []),
    safe(() => prisma.purchase.findMany({
      where: {
        OR: [
          ...orFields(q, ['reference', 'designation', 'family', 'remark', 'requester', 'author']).OR,
          { supplier: orFields(q, ['companyName', 'reference']) },
        ],
      },
      take: TAKE,
    }), []),
    safe(() => prisma.purchaseLine.findMany({ where: orFields(q, ['product', 'reference', 'family']), take: TAKE }), []),
    safe(() => prisma.chantier.findMany({ where: orFields(q, ['name', 'address', 'managerName', 'remark', 'status']), take: TAKE }), []),
    safe(() => prisma.workProgress.findMany({ where: orFields(q, ['taskName', 'groupe', 'tranche', 'etage', 'remark']), take: TAKE }), []),
    safe(() => prisma.chantierStockItem.findMany({ where: orFields(q, ['name', 'remark', 'tranche']), take: TAKE }), []),
    safe(() => prisma.chantierSubcontractor.findMany({ where: orFields(q, ['companyName', 'corpsEtat', 'phone', 'phaseLabel', 'tranche', 'remark']), take: TAKE }), []),
    safe(() => prisma.chantierTranche.findMany({ where: orFields(q, ['name', 'remark']), take: TAKE }), []),
    safe(() => prisma.workforce.findMany({ where: orFields(q, ['firstName', 'lastName', 'reference', 'cin', 'phone1', 'phone2', 'email', 'category', 'cnssNumber']), take: TAKE }), []),
    safe(() => prisma.internalStaff.findMany({ where: orFields(q, ['firstName', 'lastName', 'reference', 'email', 'cin', 'phone1', 'phone2', 'jobTitle', 'department', 'cnssNumber']), take: TAKE }), []),
    safe(() => prisma.user.findMany({
      where: orFields(q, ['firstName', 'lastName', 'email', 'username']),
      select: { id: true, firstName: true, lastName: true, email: true },
      take: TAKE,
    }), []),
    safe(() => prisma.engin.findMany({ where: orFields(q, ['code', 'designation', 'brand', 'model', 'matricule', 'genre', 'chassisNo', 'gsmNumber', 'location']), take: TAKE }), []),
    safe(() => prisma.maintenance.findMany({ where: orFields(q, ['designation', 'description', 'repairer', 'maintenanceType', 'breakdownNature', 'invoiceRef', 'remark']), take: TAKE }), []),
    safe(() => prisma.mission.findMany({ where: orFields(q, ['mission', 'driverName', 'usage', 'requestedBy', 'remark']), take: TAKE }), []),
    safe(() => prisma.document.findMany({ where: orFields(q, ['name', 'category', 'entityType']), take: TAKE }), []),
    safe(() => prisma.archiveEntry.findMany({ where: orFields(q, ['subject', 'sender', 'recipient', 'registerNo', 'category', 'remark', 'emailTo']), take: TAKE }), []),
    safe(() => prisma.notification.findMany({ where: orFields(q, ['title', 'message', 'type']), take: TAKE }), []),
    safe(() => prisma.tranche.findMany({ where: orFields(q, ['name', 'remark']), include: { project: { select: { id: true, name: true } } }, take: TAKE }), []),
    safe(() => prisma.bloc.findMany({ where: orFields(q, ['name']), include: { tranche: { select: { name: true, project: { select: { id: true, name: true } } } } }, take: TAKE }), []),
    safe(() => prisma.lot.findMany({ where: orFields(q, ['name']), include: { bloc: { select: { name: true, tranche: { select: { project: { select: { id: true, name: true } } } } } } }, take: TAKE }), []),
    safe(() => prisma.floor.findMany({
      where: orFields(q, ['name']),
      include: {
        lot: {
          select: {
            name: true,
            bloc: { select: { tranche: { select: { project: { select: { id: true, name: true } } } } } },
          },
        },
      },
      take: TAKE,
    }), []),
    safe(() => prisma.fuelLog.findMany({ where: orFields(q, ['station', 'remark']), take: TAKE }), []),
    safe(() => prisma.enginExpense.findMany({ where: orFields(q, ['designation', 'supplier', 'invoiceRef', 'remark', 'category']), take: TAKE }), []),
  ]);

  const hits: SearchHit[] = [
    ...clients.map((c) => ({ type: 'client', id: c.id, label: person(c), path: `/clients/${c.id}` })),
    ...agents.map((c) => ({ type: 'agent', id: c.id, label: person(c), path: `/agents/${c.id}` })),
    ...reconnus.map((c) => ({ type: 'reconnu', id: c.id, label: person(c), path: `/reconnus/${c.id}` })),
    ...entreprises.map((c) => ({ type: 'entreprise', id: c.id, label: `${c.companyName} · ${c.reference}`, path: `/entreprises/${c.id}` })),
    ...mandants.map((c) => ({ type: 'mandant', id: c.id, label: person(c), path: `/mandants/${c.id}` })),
    ...projects.map((c) => ({ type: 'projet', id: c.id, label: c.reference ? `${c.name} · ${c.reference}` : c.name, path: `/projets/${c.id}` })),
    ...properties.map((c) => ({ type: 'bien', id: c.id, label: `${c.name} · ${c.reference}`, path: `/biens/${c.id}` })),
    ...sales.map((c) => ({ type: 'vente', id: c.id, label: `${c.reference} · ${c.client.firstName} ${c.client.lastName} · ${c.property.name}`, path: `/ventes/${c.id}` })),
    ...rentals.map((c) => ({ type: 'location', id: c.id, label: `${c.reference} · ${c.client.firstName} ${c.client.lastName} · ${c.property.name}`, path: `/locations/${c.id}` })),
    ...payments.map((c) => ({ type: 'paiement', id: c.id, label: [c.receiptNo, c.payerName, c.nature].filter(Boolean).join(' · '), path: `/encaissements/${c.id}` })),
    ...schedules.flatMap((c) => {
      const path = c.saleId ? `/ventes/${c.saleId}` : c.rentalId ? `/locations/${c.rentalId}` : '';
      if (!path) return [];
      return [{ type: 'echeance', id: c.id, label: c.label || c.kind || 'Échéance', path }];
    }),
    ...cash.map((c) => ({ type: 'balance', id: c.id, label: c.designation, path: `/balance/${c.id}` })),
    ...officeCash.map((c) => ({ type: 'caisse', id: c.id, label: [c.designation, c.reconnuName, c.workLabel].filter(Boolean).join(' · '), path: '/caisse' })),
    ...suppliers.map((c) => ({ type: 'fournisseur', id: c.id, label: `${c.companyName} · ${c.reference}`, path: `/fournisseurs/${c.id}` })),
    ...purchases.map((c) => ({ type: 'achat', id: c.id, label: `${c.designation} · ${c.reference}`, path: `/achats/${c.id}` })),
    ...lines.map((c) => ({ type: 'achat', id: c.purchaseId, label: c.product, path: `/achats/${c.purchaseId}` })),
    ...chantiers.map((c) => ({ type: 'chantier', id: c.id, label: c.name, path: `/chantiers/${c.id}` })),
    ...siteTranches.map((c) => ({ type: 'tranche', id: c.id, label: c.name, path: `/chantiers/${c.chantierId}/tranches/${c.id}` })),
    ...tasks.map((c) => ({ type: 'tache', id: c.id, label: [c.taskName, c.tranche].filter(Boolean).join(' · '), path: `/chantiers/${c.chantierId}` })),
    ...stocks.map((c) => ({ type: 'stock', id: c.id, label: c.name, path: `/chantiers/${c.chantierId}` })),
    ...subs.map((c) => ({ type: 'soustraitance', id: c.id, label: [c.companyName, c.phaseLabel || c.corpsEtat].filter(Boolean).join(' · '), path: `/chantiers/${c.chantierId}` })),
    ...workers.map((c) => ({
      type: c.category === 'Chauffeur' ? 'chauffeur' : 'ouvrier',
      id: c.id,
      label: person(c),
      path: c.category === 'Chauffeur' ? `/chauffeurs/${c.id}` : `/main-oeuvre/${c.id}`,
    })),
    ...staff.map((c) => ({ type: 'equipe', id: c.id, label: person(c), path: `/equipe-interne/${c.id}` })),
    ...users.map((c) => ({ type: 'utilisateur', id: c.id, label: `${c.firstName} ${c.lastName} · ${c.email}`, path: `/utilisateurs/${c.id}` })),
    ...engins.map((c) => ({ type: 'engin', id: c.id, label: [c.designation || c.brand, c.matricule || c.code].filter(Boolean).join(' · ') || 'Engin', path: `/engins/${c.id}` })),
    ...maintenances.map((c) => ({ type: 'maintenance', id: c.id, label: c.designation, path: `/maintenance/${c.id}` })),
    ...missions.map((c) => ({ type: 'mission', id: c.id, label: [c.mission, c.driverName].filter(Boolean).join(' · '), path: `/missions/${c.id}` })),
    ...documents.map((c) => ({ type: 'document', id: c.id, label: c.name, path: `/documents/${c.id}` })),
    ...archives.map((c) => ({ type: 'archive', id: c.id, label: [c.subject, c.registerNo].filter(Boolean).join(' · '), path: `/archives/${c.id}` })),
    ...notifications.map((c) => ({ type: 'notification', id: c.id, label: c.title, path: c.link && c.link.startsWith('/') ? c.link : '/notifications' })),
    ...tranches.map((c) => ({ type: 'tranche', id: c.id, label: `${c.name} · ${c.project.name}`, path: `/projets/${c.project.id}` })),
    ...blocs.map((c) => ({ type: 'bloc', id: c.id, label: `${c.name} · ${c.tranche.project.name}`, path: `/projets/${c.tranche.project.id}` })),
    ...lots.map((c) => ({ type: 'lot', id: c.id, label: `${c.name} · ${c.bloc.tranche.project.name}`, path: `/projets/${c.bloc.tranche.project.id}` })),
    ...floors.map((c) => ({ type: 'etage', id: c.id, label: `${c.name} · ${c.lot.bloc.tranche.project.name}`, path: `/projets/${c.lot.bloc.tranche.project.id}` })),
    ...fuels.map((c) => ({ type: 'carburant', id: c.id, label: c.station || c.remark || 'Carburant', path: `/engins/${c.enginId}` })),
    ...expenses.map((c) => ({ type: 'depense', id: c.id, label: c.designation, path: `/engins/${c.enginId}` })),
  ];

  const seen = new Set<string>();
  return hits.filter((hit) => {
    const key = `${hit.type}:${hit.id}:${hit.path}`;
    if (!hit.label.trim() || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
