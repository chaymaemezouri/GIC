import { prisma } from './prisma.js';
import { nextReference } from './references.js';
import { phoneKey } from './phone.js';
import { assertPhoneWrite } from './phoneUnique.js';
import { assertIceWrite, IceError } from './iceUnique.js';
import { attachSubcontractPaymentRefs } from './subcontractPaymentRef.js';
import { parseIce } from './supplierIds.js';
import { companySettingsId, getWorkspaceId } from './workspace.js';

export type EntrepriseRow = {
  id: string;
  reference: string;
  companyName: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  ice: string | null;
  bankName: string | null;
  rib: string | null;
  remark: string | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};

function mapRow(row: Record<string, unknown>): EntrepriseRow {
  return {
    id: String(row.id),
    reference: String(row.reference || ''),
    companyName: String(row.companyName || ''),
    phone: row.phone != null ? String(row.phone) : null,
    email: row.email != null ? String(row.email) : null,
    address: row.address != null ? String(row.address) : null,
    ice: row.ice != null ? String(row.ice) : null,
    bankName: row.bankName != null ? String(row.bankName) : null,
    rib: row.rib != null ? String(row.rib) : null,
    remark: row.remark != null ? String(row.remark) : null,
    isActive: Boolean(row.isActive),
    createdAt: new Date(String(row.createdAt)),
    updatedAt: new Date(String(row.updatedAt)),
  };
}

function workspaceClause() {
  return `IFNULL(workspaceId, 'demo') = ?`;
}

export async function listEntreprises(q = '', active = '') {
  const rows = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(
    `SELECT * FROM Entreprise
     WHERE ${workspaceClause()}
       AND (? = '' OR companyName LIKE '%' || ? || '%' OR reference LIKE '%' || ? || '%' OR IFNULL(phone,'') LIKE '%' || ? || '%'
            OR IFNULL(email,'') LIKE '%' || ? || '%' OR IFNULL(ice,'') LIKE '%' || ? || '%'
            OR IFNULL(address,'') LIKE '%' || ? || '%' OR IFNULL(bankName,'') LIKE '%' || ? || '%')
       AND (? = '' OR isActive = CASE WHEN ? = 'false' THEN 0 ELSE 1 END)
     ORDER BY companyName COLLATE NOCASE ASC`,
    getWorkspaceId(), q, q, q, q, q, q, q, q, active, active,
  );
  return rows.map(mapRow);
}

export async function getEntreprise(id: string) {
  const rows = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(
    `SELECT * FROM Entreprise WHERE id = ? AND ${workspaceClause()} LIMIT 1`,
    id,
    getWorkspaceId(),
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function createEntreprise(data: {
  companyName: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  ice?: string | null;
  bankName?: string | null;
  rib?: string | null;
  remark?: string | null;
}) {
  const parsedIce = parseIce(data.ice, false);
  if (parsedIce.error) throw new IceError(parsedIce.error);
  const existing = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(
    `SELECT * FROM Entreprise WHERE lower(companyName) = lower(?) AND ${workspaceClause()} LIMIT 1`,
    data.companyName,
    getWorkspaceId(),
  );
  if (existing[0]) return mapRow(existing[0]);
  await assertPhoneWrite(prisma, {
    workspaceId: getWorkspaceId(),
    settingsId: companySettingsId(),
    model: 'Entreprise',
    data: { phone: data.phone, companyName: data.companyName },
  });
  await assertIceWrite(prisma, {
    workspaceId: getWorkspaceId(),
    settingsId: companySettingsId(),
    model: 'Entreprise',
    data: { ice: parsedIce.ice },
  });
  const id = `ent_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const reference = await nextReference('ENT');
  const now = new Date().toISOString();
  await prisma.$executeRawUnsafe(
    `INSERT INTO Entreprise (id, workspaceId, reference, companyName, phone, email, address, ice, bankName, rib, remark, isActive, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    id,
    getWorkspaceId(),
    reference,
    data.companyName,
    data.phone || null,
    data.email || null,
    data.address || null,
    parsedIce.ice,
    data.bankName || null,
    data.rib || null,
    data.remark || null,
    now,
    now,
  );
  return (await getEntreprise(id))!;
}

export async function updateEntreprise(id: string, data: Partial<{
  companyName: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  ice: string | null;
  bankName: string | null;
  rib: string | null;
  remark: string | null;
  isActive: boolean;
}>) {
  const current = await getEntreprise(id);
  if (!current) return null;
  if (data.ice !== undefined) {
    const parsedIce = parseIce(data.ice, false);
    if (parsedIce.error) throw new IceError(parsedIce.error);
    data.ice = parsedIce.ice;
    await assertIceWrite(prisma, {
      workspaceId: getWorkspaceId(),
      settingsId: companySettingsId(),
      model: 'Entreprise',
      data: { ice: parsedIce.ice },
      where: { id },
    });
  }
  if (data.phone !== undefined && phoneKey(data.phone) !== phoneKey(current.phone)) {
    await assertPhoneWrite(prisma, {
      workspaceId: getWorkspaceId(),
      settingsId: companySettingsId(),
      model: 'Entreprise',
      data: { phone: data.phone, companyName: data.companyName ?? current.companyName },
      where: { id },
      current,
    });
  }
  const patch = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
  const next = { ...current, ...patch, updatedAt: new Date() };
  await prisma.$executeRawUnsafe(
    `UPDATE Entreprise SET companyName = ?, phone = ?, email = ?, address = ?, ice = ?, bankName = ?, rib = ?, remark = ?, isActive = ?, updatedAt = ? WHERE id = ? AND ${workspaceClause()}`,
    next.companyName,
    next.phone,
    next.email,
    next.address,
    next.ice,
    next.bankName,
    next.rib,
    next.remark,
    next.isActive ? 1 : 0,
    next.updatedAt.toISOString(),
    id,
    getWorkspaceId(),
  );
  return getEntreprise(id);
}

export async function deleteEntreprise(id: string) {
  await prisma.$executeRawUnsafe(`DELETE FROM Entreprise WHERE id = ? AND ${workspaceClause()}`, id, getWorkspaceId());
}

export function engagementIsFinished(status: string | null | undefined, progressPct: number | null | undefined) {
  return status === 'termine' || Number(progressPct || 0) >= 100;
}

export async function engagementCountsByCompany(chantierId = '') {
  const rows = await prisma.chantierSubcontractor.findMany({
    where: chantierId ? { chantierId } : undefined,
    select: { companyName: true, status: true, progressPct: true },
  });
  const map = new Map<string, { engagements: number; finished: number }>();
  for (const row of rows) {
    const key = String(row.companyName || '').trim().toLowerCase();
    if (!key) continue;
    const bucket = map.get(key) || { engagements: 0, finished: 0 };
    bucket.engagements += 1;
    if (engagementIsFinished(row.status, row.progressPct)) bucket.finished += 1;
    map.set(key, bucket);
  }
  return map;
}

export async function entrepriseEngagementSummary(chantierId = '') {
  const [companies, counts] = await Promise.all([
    listEntreprises(),
    engagementCountsByCompany(chantierId),
  ]);
  let engaged = 0;
  let finished = 0;
  let open = 0;
  for (const company of companies) {
    const bucket = counts.get(company.companyName.trim().toLowerCase());
    if (!bucket?.engagements) continue;
    engaged += 1;
    finished += bucket.finished;
    open += bucket.engagements - bucket.finished;
  }
  return {
    total: companies.length,
    active: companies.filter((company) => company.isActive).length,
    engaged,
    finished,
    open,
  };
}

export async function listSubcontractsForCompany(companyName: string) {
  const needle = companyName.trim().toLowerCase();
  if (!needle) return [];
  const rows = await prisma.chantierSubcontractor.findMany({
    include: {
      chantier: { select: { id: true, name: true } },
      follows: { orderBy: { sortOrder: 'asc' } },
      payments: { orderBy: { date: 'desc' } },
    },
    orderBy: { createdAt: 'desc' },
  });
  const matched = rows.filter((row) => String(row.companyName || '').trim().toLowerCase() === needle);
  return attachSubcontractPaymentRefs(matched);
}

export async function entrepriseMapByName() {
  const list = await listEntreprises();
  return new Map(list.map((row) => [row.companyName.trim().toLowerCase(), row]));
}

export async function backfillEntreprisesFromSubcontracts() {
  const names = await prisma.chantierSubcontractor.findMany({
    select: { companyName: true, phone: true },
    distinct: ['companyName'],
  });
  for (const row of names) {
    const name = String(row.companyName || '').trim();
    if (!name) continue;
    await createEntreprise({ companyName: name, phone: row.phone });
  }
}
