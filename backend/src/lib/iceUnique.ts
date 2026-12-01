import type { PrismaClient } from '@prisma/client';
import { iceDigits, parseIce } from './supplierIds.js';

export class IceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IceError';
  }
}

const ICE_MODELS: Record<string, { kind: string; table: string; label: string; tenant: boolean }> = {
  Supplier: { kind: 'supplier', table: 'Supplier', label: 'Fournisseur', tenant: true },
  Entreprise: { kind: 'entreprise', table: 'Entreprise', label: 'Entreprise', tenant: true },
  CompanySettings: { kind: 'company', table: 'CompanySettings', label: 'Société', tenant: false },
};

type Hit = { kind: string; id: string; name: string | null; ref: string | null; ice: string | null };

function whereId(where: unknown) {
  if (!where || typeof where !== 'object' || !('id' in where)) return '';
  return String((where as { id?: unknown }).id || '');
}

async function loadHits(client: PrismaClient, workspaceId: string, settingsId: string) {
  const parts: string[] = [];
  const params: string[] = [];
  for (const model of Object.values(ICE_MODELS)) {
    if (model.tenant) {
      parts.push(
        `SELECT '${model.kind}' AS kind, id, TRIM(COALESCE(companyName, '')) AS name, reference AS ref, ice
         FROM "${model.table}"
         WHERE ice IS NOT NULL AND TRIM(ice) != '' AND IFNULL(workspaceId, 'demo') = ?`,
      );
      params.push(workspaceId);
    } else {
      parts.push(
        `SELECT '${model.kind}' AS kind, id, TRIM(COALESCE(companyName, '')) AS name, NULL AS ref, ice
         FROM "${model.table}"
         WHERE id = ? AND ice IS NOT NULL AND TRIM(ice) != ''`,
      );
      params.push(settingsId);
    }
  }
  return client.$queryRawUnsafe<Hit[]>(parts.join(' UNION ALL '), ...params);
}

/** Un ICE de 15 chiffres est unique. « 0 » veut dire sans ICE et peut se répéter. */
export async function assertIceWrite(
  client: PrismaClient,
  input: {
    workspaceId: string;
    settingsId: string;
    model: string;
    data: Record<string, unknown>;
    where?: unknown;
  },
) {
  const spec = ICE_MODELS[input.model];
  if (!spec || !Object.prototype.hasOwnProperty.call(input.data, 'ice')) return;
  const parsed = parseIce(input.data.ice, false);
  if (parsed.error) throw new IceError(parsed.error);
  input.data.ice = parsed.ice;
  const key = parsed.ice && parsed.ice !== '0' ? parsed.ice : '';
  if (!key) return;

  const selfId = whereId(input.where);
  const hits = await loadHits(client, input.workspaceId, input.settingsId);
  const hit = hits.find((row) => iceDigits(row.ice) === key && !(row.kind === spec.kind && row.id === selfId));
  if (!hit) return;
  const owner = Object.values(ICE_MODELS).find((item) => item.kind === hit.kind);
  const who = [owner?.label || spec.label, hit.name?.trim(), hit.ref?.trim() ? `(${hit.ref.trim()})` : '']
    .filter(Boolean)
    .join(' ');
  throw new IceError(who ? `ICE en double, il existe déjà.\n${who}` : 'ICE en double, il existe déjà.');
}

export function iceModelNames() {
  return Object.keys(ICE_MODELS);
}
