import { prisma } from './prisma.js';

export const PURCHASE_STEP_IDS = ['elabore', 'soumis', 'livre', 'valide', 'paye', 'facture', 'archive'] as const;

export function purchaseStepPath(step: string) {
  return `/achats/etape/${step}`;
}

export const ACCESS_ACTIONS = ['read', 'create', 'update', 'delete'] as const;
export type AccessAction = (typeof ACCESS_ACTIONS)[number];
export type AccessGrants = Record<string, AccessAction[]>;

const ALL_ACTIONS: AccessAction[] = ['read', 'create', 'update', 'delete'];

export function normalizeActions(level: unknown): AccessAction[] {
  if (level === 'write') return [...ALL_ACTIONS];
  if (level === 'read') return ['read'];
  if (!Array.isArray(level)) return [];
  const list = level.filter((item): item is AccessAction => ACCESS_ACTIONS.includes(item as AccessAction));
  if (list.some((item) => item !== 'read')) list.unshift('read');
  return [...new Set(list)];
}

export const ACCESS_PATHS = [
  '/',
  '/clients',
  '/mandants',
  '/agents',
  '/reconnus',
  '/entreprises',
  '/fournisseurs',
  '/equipe-interne',
  '/main-oeuvre',
  '/chauffeurs',
  '/projets',
  '/chantiers',
  '/avancement',
  '/biens',
  '/ventes',
  '/locations',
  '/balance',
  '/caisse',
  '/encaissements',
  '/decaissements',
  '/comptabilite',
  '/salaires',
  '/cnss',
  '/achats',
  '/pointage',
  '/operations/paiements',
  '/operations/affectation',
  '/operations/transfert',
  '/operations/desaffectation',
  '/engins',
  '/documents',
  '/rendez-vous',
  '/archives',
  '/notifications',
] as const;

const PATH_SET = new Set<string>([...ACCESS_PATHS, ...PURCHASE_STEP_IDS.map(purchaseStepPath)]);

/** Une consultation de cette rubrique peut lire ces autres listes (listes déroulantes). */
const READ_ALSO: Record<string, string[]> = {
  '/clients': ['/ventes', '/locations', '/chantiers', '/rendez-vous', '/encaissements'],
  '/biens': ['/ventes', '/locations'],
  '/projets': ['/chantiers', '/biens'],
  '/chantiers': ['/achats', '/pointage', '/salaires', '/main-oeuvre', '/avancement'],
  '/fournisseurs': ['/achats'],
  '/main-oeuvre': ['/pointage', '/salaires', '/chauffeurs'],
  '/entreprises': ['/chantiers'],
};

export function parseAccessGrants(raw: unknown): AccessGrants | null {
  if (raw == null || raw === '') return null;
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const grants: AccessGrants = {};
    for (const [path, level] of Object.entries(value as Record<string, unknown>)) {
      if (!PATH_SET.has(path)) continue;
      const actions = normalizeActions(level);
      if (actions.length) grants[path] = actions;
    }
    return grants;
  } catch {
    return null;
  }
}

export async function readAccessGrants(userId: string): Promise<AccessGrants | null> {
  try {
    const rows = await prisma.$queryRawUnsafe<{ accessGrants: string | null }[]>(
      'SELECT accessGrants FROM User WHERE id = ? LIMIT 1',
      userId,
    );
    return parseAccessGrants(rows[0]?.accessGrants);
  } catch {
    return null;
  }
}

export async function writeAccessGrants(userId: string, grants: AccessGrants | null) {
  const payload = grants ? JSON.stringify(grants) : null;
  await prisma.$executeRawUnsafe('UPDATE User SET accessGrants = ? WHERE id = ?', payload, userId);
}

function actionsOf(grants: AccessGrants, section: string) {
  return grants[section] || [];
}

function hasAction(actions: AccessAction[], action: AccessAction) {
  return actions.includes(action) || (action === 'read' && actions.length > 0);
}

function canReadSection(grants: AccessGrants, section: string) {
  if (hasAction(actionsOf(grants, section), 'read')) return true;
  const holders = READ_ALSO[section] || [];
  return holders.some((path) => hasAction(actionsOf(grants, path), 'read'));
}

export function grantedPurchaseSteps(grants: AccessGrants) {
  return PURCHASE_STEP_IDS.filter((step) => (grants[purchaseStepPath(step)] || []).length > 0);
}

export function canValidatePurchaseStep(grants: AccessGrants | null | undefined, step: string) {
  if (!grants) return true;
  const explicit = grantedPurchaseSteps(grants);
  if (explicit.length) return explicit.includes(step as (typeof PURCHASE_STEP_IDS)[number]);
  return (grants['/achats'] || []).includes('update');
}

function isPurchaseStepRequest(method: string, path: string) {
  const bare = path.split('?')[0];
  if (!bare.includes('/achats')) return false;
  if (method === 'PATCH' && /\/status$/.test(bare)) return true;
  if (method === 'POST' && /\/(steps|deliveries)$/.test(bare)) return true;
  return false;
}

function neededAction(method: string, path: string): AccessAction {
  if (method === 'DELETE') return 'delete';
  if (method === 'PUT' || method === 'PATCH') return 'update';
  if (method === 'POST') {
    const bare = path.split('?')[0];
    const onRecord = !/\/(import|export)\//.test(bare) && /\/(?:cm[a-z0-9]{8,}|[a-z]{2,}-[a-z0-9-]+)(?:\/|$)/i.test(bare);
    return onRecord ? 'update' : 'create';
  }
  return 'read';
}

export function apiPathToSection(path: string): string | 'shared' {
  const p = path.split('?')[0];
  if (p.startsWith('/api/auth') || p.startsWith('/api/portal') || p.startsWith('/api/search')) return 'shared';
  if (p.startsWith('/api/notifications') || p.startsWith('/api/prints') || p.startsWith('/api/dropdowns')) return 'shared';
  if (p.startsWith('/api/settings')) return 'shared';
  if (p.startsWith('/api/dashboard')) return '/';
  if (p.startsWith('/api/clients')) return '/clients';
  if (p.startsWith('/api/agents')) return '/agents';
  if (p.startsWith('/api/mandants')) return '/mandants';
  if (p.startsWith('/api/reconnus')) return '/reconnus';
  if (p.startsWith('/api/entreprises')) return '/entreprises';
  if (p.startsWith('/api/equipe-interne')) return '/equipe-interne';
  if (p.startsWith('/api/documents/appointments')) return '/rendez-vous';
  if (p.startsWith('/api/documents/archives') || p.startsWith('/api/documents') && p.includes('/archives')) return '/archives';
  if (p.startsWith('/api/documents')) return '/documents';
  if (p.startsWith('/api/engins')) return '/engins';
  if (p.startsWith('/api/caisse-bureau')) return '/caisse';
  if (p.startsWith('/api/immobilier/projects')) return '/projets';
  if (p.startsWith('/api/immobilier/properties')) return '/biens';
  if (p.startsWith('/api/immobilier')) return '/biens';
  if (p.startsWith('/api/transactions/sales')) return '/ventes';
  if (p.startsWith('/api/transactions/rentals')) return '/locations';
  if (p.startsWith('/api/transactions/payments')) return '/encaissements';
  if (p.startsWith('/api/transactions')) return '/ventes';
  if (p.startsWith('/api/finance/comptabilite')) return '/comptabilite';
  if (p.startsWith('/api/finance/decaissements')) return '/decaissements';
  if (p.startsWith('/api/finance/cnss')) return '/cnss';
  if (p.startsWith('/api/finance')) return '/balance';
  if (p.startsWith('/api/achats/suppliers')) return '/fournisseurs';
  if (p.startsWith('/api/achats')) return '/achats';
  if (p.startsWith('/api/chantiers/workforce')) return '/main-oeuvre';
  if (p.startsWith('/api/chantiers/salaries')) return '/salaires';
  if (p.startsWith('/api/chantiers/pointage')) return '/pointage';
  if (p.startsWith('/api/chantiers')) return '/chantiers';
  if (p.startsWith('/api/audit')) return 'shared';
  return 'shared';
}

function sharedAllows(path: string, method: string) {
  const p = path.split('?')[0];
  const read = method === 'GET' || method === 'HEAD';
  if (p.startsWith('/api/settings') || p.startsWith('/api/dropdowns') || p.startsWith('/api/audit')) return read;
  if (p.startsWith('/api/notifications') || p.startsWith('/api/prints')) return true;
  return true;
}

function mergedActions(grants: AccessGrants, paths: string[]) {
  const set = new Set<AccessAction>();
  for (const path of paths) for (const action of actionsOf(grants, path)) set.add(action);
  return [...set];
}

export function grantsAllowApi(grants: AccessGrants, method: string, path: string) {
  const section = apiPathToSection(path);
  const read = method === 'GET' || method === 'HEAD';
  if (section === 'shared') return sharedAllows(path, method);
  if (section === '/' && read && Object.keys(grants).length > 0) return true;
  const actions = section === '/balance' || section === '/caisse'
    ? mergedActions(grants, ['/balance', '/caisse'])
    : section === '/main-oeuvre'
      ? mergedActions(grants, ['/main-oeuvre', '/chauffeurs'])
      : section === '/salaires'
        ? mergedActions(grants, ['/salaires', '/main-oeuvre', '/chauffeurs'])
        : actionsOf(grants, section);
  if (read) return hasAction(actions, 'read') || canReadSection(grants, section);
  if (section === '/achats' && isPurchaseStepRequest(method, path)) {
    const steps = grantedPurchaseSteps(grants);
    const bare = path.split('?')[0];
    if (bare.endsWith('/deliveries')) return hasAction(actions, 'update') || steps.includes('livre');
    return hasAction(actions, 'update') || steps.length > 0;
  }
  return hasAction(actions, neededAction(method, path));
}
