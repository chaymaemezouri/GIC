export const PURCHASE_STEP_IDS = ['elabore', 'soumis', 'livre', 'valide', 'paye', 'facture', 'archive'] as const;
export type PurchaseStepId = (typeof PURCHASE_STEP_IDS)[number];

export function purchaseStepPath(step: string) {
  return `/achats/etape/${step}`;
}

export function grantedPurchaseSteps(grants: AccessGrants) {
  return PURCHASE_STEP_IDS.filter((step) => normalizeActions(grants[purchaseStepPath(step)]).length > 0);
}

/** Aucune étape cochée + droit Modifier = toutes les étapes. Une liste cochée limite à ces étapes. */
export function canValidatePurchaseStep(grants: AccessGrants | null | undefined, step: string) {
  if (!grants) return true;
  const explicit = grantedPurchaseSteps(grants);
  if (explicit.length) return explicit.includes(step as PurchaseStepId);
  return normalizeActions(grants['/achats']).includes('update');
}

export const ACCESS_ACTIONS = ['read', 'create', 'update', 'delete'] as const;
export type AccessAction = (typeof ACCESS_ACTIONS)[number];
export type AccessGrants = Record<string, AccessAction[]>;

export function normalizeActions(level: unknown): AccessAction[] {
  if (level === 'write') return ['read', 'create', 'update', 'delete'];
  if (level === 'read') return ['read'];
  if (!Array.isArray(level)) return [];
  const list = level.filter((item): item is AccessAction => ACCESS_ACTIONS.includes(item as AccessAction));
  if (list.some((item) => item !== 'read') && !list.includes('read')) list.unshift('read');
  return [...new Set(list)];
}

export const ACCESS_GROUPS: { id: string; items: { path: string; label: string }[] }[] = [
  { id: 'home', items: [{ path: '/', label: 'nav.home' }] },
  {
    id: 'people',
    items: [
      { path: '/clients', label: 'nav.clients' },
      { path: '/mandants', label: 'nav.mandants' },
      { path: '/agents', label: 'nav.agents' },
      { path: '/reconnus', label: 'nav.reconnus' },
      { path: '/entreprises', label: 'nav.companies' },
      { path: '/fournisseurs', label: 'nav.suppliers' },
      { path: '/equipe-interne', label: 'nav.internalTeam' },
      { path: '/main-oeuvre', label: 'nav.workforce' },
      { path: '/chauffeurs', label: 'nav.drivers' },
    ],
  },
  {
    id: 'immo',
    items: [
      { path: '/projets', label: 'nav.projects' },
      { path: '/chantiers', label: 'nav.sites' },
      { path: '/avancement', label: 'nav.progress' },
      { path: '/biens', label: 'nav.properties' },
      { path: '/ventes', label: 'nav.sales' },
      { path: '/locations', label: 'nav.rentals' },
    ],
  },
  {
    id: 'finance',
    items: [
      { path: '/balance', label: 'nav.balance' },
      { path: '/caisse', label: 'nav.cash' },
      { path: '/encaissements', label: 'nav.receipts' },
      { path: '/decaissements', label: 'nav.disbursements' },
      { path: '/comptabilite', label: 'nav.accounting' },
      { path: '/salaires', label: 'nav.salaries' },
      { path: '/cnss', label: 'nav.cnss' },
    ],
  },
  {
    id: 'ops',
    items: [
      { path: '/achats', label: 'nav.purchases' },
      { path: '/pointage', label: 'nav.attendance' },
      { path: '/operations/paiements', label: 'nav.opsPayments' },
      { path: '/operations/affectation', label: 'nav.opsAssign' },
      { path: '/operations/transfert', label: 'nav.opsTransfer' },
      { path: '/operations/desaffectation', label: 'nav.opsUnassign' },
    ],
  },
  { id: 'fleet', items: [{ path: '/engins', label: 'nav.equipment' }] },
  {
    id: 'docs',
    items: [
      { path: '/documents', label: 'nav.documents' },
      { path: '/rendez-vous', label: 'nav.appointments' },
      { path: '/archives', label: 'nav.group.archive' },
      { path: '/notifications', label: 'nav.notifications' },
    ],
  },
];

const PATHS = ACCESS_GROUPS.flatMap((group) => group.items.map((item) => item.path))
  .sort((a, b) => b.length - a.length);

export function matchAccessPath(pathname: string) {
  const path = pathname.split('?')[0] || '/';
  if (path === '/') return '/';
  return PATHS.find((item) => item !== '/' && (path === item || path.startsWith(`${item}/`))) || '';
}

export function grantsAllowRoute(grants: AccessGrants, pathname: string) {
  const section = matchAccessPath(pathname);
  if (!section) return false;
  if (section === '/' && Object.keys(grants).length > 0) return true;
  return normalizeActions(grants[section]).length > 0;
}

export function grantsAllowAction(grants: AccessGrants, pathname: string, action: AccessAction) {
  const section = matchAccessPath(pathname);
  if (!section || section === '/') return false;
  const actions = normalizeActions(grants[section]);
  if (action === 'read') return actions.length > 0;
  return actions.includes(action);
}

const PATH_MODULE: Record<string, string> = {
  '/': 'dashboard',
  '/clients': 'crm',
  '/mandants': 'crm',
  '/agents': 'crm',
  '/reconnus': 'crm',
  '/entreprises': 'ops',
  '/fournisseurs': 'achats',
  '/equipe-interne': 'rh_interne',
  '/main-oeuvre': 'ops',
  '/chauffeurs': 'ops',
  '/projets': 'immo',
  '/chantiers': 'ops',
  '/avancement': 'ops',
  '/biens': 'immo',
  '/ventes': 'transactions',
  '/locations': 'transactions',
  '/balance': 'finance',
  '/caisse': 'finance',
  '/encaissements': 'finance',
  '/decaissements': 'finance',
  '/comptabilite': 'finance',
  '/salaires': 'finance',
  '/cnss': 'finance',
  '/achats': 'achats',
  '/pointage': 'ops',
  '/operations/paiements': 'ops',
  '/operations/affectation': 'ops',
  '/operations/transfert': 'ops',
  '/operations/desaffectation': 'ops',
  '/engins': 'logistique',
  '/documents': 'documents',
  '/rendez-vous': 'documents',
  '/archives': 'documents',
  '/notifications': 'notifications',
};

export function grantsForModules(modules: string[] | '*'): AccessGrants {
  if (modules === '*') return {};
  const grants: AccessGrants = {};
  for (const group of ACCESS_GROUPS) {
    for (const item of group.items) {
      const module = PATH_MODULE[item.path];
      if (module && modules.includes(module)) grants[item.path] = ['read', 'create', 'update', 'delete'];
    }
  }
  return grants;
}

export function grantsAllowWrite(grants: AccessGrants, pathname: string) {
  return (['create', 'update', 'delete'] as const).some((action) => grantsAllowAction(grants, pathname, action));
}
