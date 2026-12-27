import { ENGAGED_STATUSES, OPEN_STATUSES } from './purchaseWorkflow.js';

type PurchaseRow = { id: string; reference: string; designation: string; totalPrice: number; paidAmount?: number | null; status: string; date: Date; updatedAt: Date };
type ProgressRow = { id: string; tranche: string | null; groupe: string | null; etage: string | null; taskName: string; percent: number; updatedAt: Date };
type AssignmentRow = { id: string; workforce: { firstName: string; lastName: string } };
type DocumentRow = {
  id: string;
  name: string;
  expiresAt?: Date | null;
  feeAmount?: number | null;
  estimatedEndDate?: Date | null;
  status?: string | null;
};
type HistoryRow = { id: string; action: string; details: string | null; createdAt: Date; user?: { firstName: string; lastName: string } | null };

const FINISHING_TASKS = ['Carrelage', 'Peinture', 'Finitions', 'Ménage', 'Enduit intérieur', 'Enduit extérieur'];

export function buildChantierOverview(chantier: {
  id: string;
  budgetAchats?: number | null;
  workerCount: number;
  progressPct: number;
  purchases?: PurchaseRow[];
  progress?: ProgressRow[];
  assignments?: AssignmentRow[];
  documents?: DocumentRow[];
  history?: HistoryRow[];
  pointageToday?: number;
  pointageValidatedToday?: number;
  costMO?: number;
  cnssNonDeclare?: number;
  /** Personnes distinctes encore affectées au chantier */
  personnelCount?: number;
  /** Coût réel Engins & Matériels imputé au chantier */
  costEngins?: number;
  subcontractors?: { amount?: number | null; paidAmount?: number | null }[];
}) {
  const purchases = chantier.purchases || [];
  const progress = chantier.progress || [];
  const assignments = chantier.assignments || [];
  const documents = chantier.documents || [];

  const depenseAchats = purchases.reduce((s, p) => {
    const engaged = (ENGAGED_STATUSES as string[]).includes(p.status);
    // Un achat encore « élaboré » peut déjà être payé : le paiement sort du budget même si l’étape n’a pas avancé.
    const amount = engaged ? Number(p.totalPrice || 0) : Number(p.paidAmount || 0);
    return s + amount;
  }, 0);
  const docsFees = documents.reduce((s, d) => s + Number(d.feeAmount || 0), 0);
  const depenseEngins = Math.round(Number(chantier.costEngins || 0) * 100) / 100;
  const subcontractors = chantier.subcontractors || [];
  const subcontractCommitted = subcontractors.reduce((s, row) => s + Number(row.amount || 0), 0);
  const subcontractPaid = subcontractors.reduce((s, row) => s + Number(row.paidAmount || 0), 0);
  const costMO = Math.round(Number(chantier.costMO || 0) * 100) / 100;
  const depense = Math.round((depenseAchats + docsFees + depenseEngins + subcontractPaid + costMO) * 100) / 100;
  const budgetAchats = chantier.budgetAchats != null ? Number(chantier.budgetAchats) : 0;
  const achatsOuverts = purchases.filter((p) => (OPEN_STATUSES as string[]).includes(p.status)).length;

  // Structure Tranche → Groupe → étages
  const trancheMap = new Map<string, Map<string, { percents: number[]; etages: Set<string> }>>();
  for (const p of progress) {
    const tranche = p.tranche || 'Tranche 1';
    const groupe = p.groupe || 'Ensemble';
    if (!trancheMap.has(tranche)) trancheMap.set(tranche, new Map());
    const gMap = trancheMap.get(tranche)!;
    if (!gMap.has(groupe)) gMap.set(groupe, { percents: [], etages: new Set() });
    const g = gMap.get(groupe)!;
    g.percents.push(p.percent);
    if (p.etage) g.etages.add(p.etage);
  }

  const structure = [...trancheMap.entries()].map(([tranche, groupes]) => {
    const groupList = [...groupes.entries()].map(([name, data]) => ({
      name,
      percent: Math.round(data.percents.reduce((a, b) => a + b, 0) / Math.max(1, data.percents.length)),
      etages: [...data.etages].sort(),
    }));
    const allP = groupList.flatMap((g) => [g.percent]);
    return {
      tranche,
      percent: allP.length ? Math.round(allP.reduce((a, b) => a + b, 0) / allP.length) : 0,
      groupes: groupList,
    };
  });

  // Barres par lot (moyenne par nom de tâche)
  const taskMap = new Map<string, number[]>();
  for (const p of progress) {
    if (!taskMap.has(p.taskName)) taskMap.set(p.taskName, []);
    taskMap.get(p.taskName)!.push(p.percent);
  }
  const taskBars = [...taskMap.entries()]
    .map(([taskName, percents]) => {
      const percent = Math.round(percents.reduce((a, b) => a + b, 0) / percents.length);
      let tone: 'done' | 'progress' | 'late' = 'progress';
      if (percent >= 90) tone = 'done';
      else if (percent < 40) tone = 'late';
      return { taskName, percent, tone };
    })
    .sort((a, b) => b.percent - a.percent);

  const done = taskBars.filter((t) => t.percent >= 90).length;
  const inProgress = taskBars.filter((t) => t.percent >= 40 && t.percent < 90).length;
  const late = taskBars.filter((t) => t.percent < 40).length;

  // Alertes
  const alerts: { tone: 'coral' | 'amber' | 'violet'; title: string; detail: string }[] = [];

  for (const t of taskBars.filter((x) => x.percent < 40).slice(0, 2)) {
    alerts.push({
      tone: 'coral',
      title: `Retard sur ${t.taskName}`,
      detail: `Avancement à ${t.percent}% — action requise`,
    });
  }
  for (const t of taskBars.filter((x) => FINISHING_TASKS.includes(x.taskName) && x.percent >= 20 && x.percent < 55).slice(0, 1)) {
    alerts.push({
      tone: 'amber',
      title: `${t.taskName} — approvisionnement`,
      detail: `Lot à ${t.percent}% — vérifier les achats de matériaux`,
    });
  }
  if (achatsOuverts > 0) {
    alerts.push({
      tone: 'amber',
      title: `${achatsOuverts} achat(s) à traiter`,
      detail: 'Commandes en brouillon ou retournées',
    });
  }
  const expiring = documents.filter((d) => {
    const exp = d.expiresAt ?? null;
    if (!exp) return false;
    const days = (new Date(exp).getTime() - Date.now()) / 86400000;
    return days >= 0 && days <= 30;
  });
  if (expiring.length) {
    alerts.push({
      tone: 'violet',
      title: `${expiring.length} document(s) à échéance`,
      detail: 'Expiration dans les 30 prochains jours',
    });
  }
  const lateCutoff = new Date();
  lateCutoff.setHours(0, 0, 0, 0);
  const lateDocs = documents.filter((d) => {
    if (!d.estimatedEndDate || d.status === 'valid') return false;
    const end = new Date(d.estimatedEndDate);
    end.setHours(0, 0, 0, 0);
    return end.getTime() < lateCutoff.getTime();
  });
  if (lateDocs.length) {
    alerts.push({
      tone: 'coral',
      title: `${lateDocs.length} dossier(s) en retard`,
      detail: 'Date estimée dépassée — voir Documents',
    });
  }
  if (docsFees > 0) {
    alerts.push({
      tone: 'amber',
      title: `Frais dossiers : ${Math.round(docsFees).toLocaleString('fr-MA')} MAD`,
      detail: 'Déduits du budget chantier',
    });
  }

  // Activité récente
  const activity: { date: Date; label: string; detail: string; tone?: string }[] = [];

  if (chantier.pointageValidatedToday != null && chantier.pointageValidatedToday > 0) {
    activity.push({
      date: new Date(),
      label: 'Pointage validé',
      detail: `${chantier.pointageValidatedToday} ouvrier(s) aujourd'hui`,
      tone: 'emerald',
    });
  }

  const recentProgress = [...progress].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()).slice(0, 2);
  for (const p of recentProgress) {
    activity.push({
      date: p.updatedAt,
      label: 'Avancement mis à jour',
      detail: `${p.taskName} — ${Math.round(p.percent)}%`,
      tone: 'violet',
    });
  }

  const recentPurchases = [...purchases]
    .filter((p) => (ENGAGED_STATUSES as string[]).includes(p.status))
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 2);
  for (const p of recentPurchases) {
    activity.push({
      date: p.updatedAt,
      label: 'Achat engagé',
      detail: `${p.reference} — ${Math.round(p.totalPrice).toLocaleString('fr-MA')} MAD`,
      tone: 'coral',
    });
  }

  for (const h of (chantier.history || []).slice(0, 3)) {
    activity.push({
      date: h.createdAt,
      label: h.action,
      detail: h.details || (h.user ? `${h.user.firstName} ${h.user.lastName}` : '—'),
    });
  }

  activity.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  return {
    synthèse: {
      personnel: chantier.personnelCount ?? assignments.length,
      personnelDeclare: chantier.workerCount,
      budgetAchats,
      depense,
      depenseAchats,
      depenseEngins,
      docsFees,
      achatsOuverts,
      alertes: alerts.length,
      costMO,
      cnssNonDeclare: Number(chantier.cnssNonDeclare || 0),
      subcontractPaid: Math.round(subcontractPaid * 100) / 100,
      subcontractDue: Math.round(Math.max(0, subcontractCommitted - subcontractPaid) * 100) / 100,
      budgetTotal: budgetAchats,
    },
    structure,
    taskBars,
    taskSummary: { done, inProgress, late, total: taskBars.length },
    alerts: alerts.slice(0, 4),
    activity: activity.slice(0, 6),
  };
}
