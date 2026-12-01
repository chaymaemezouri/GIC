import type { PrismaClient } from '@prisma/client';
import { phoneKey } from './phone.js';

export class PhoneDuplicateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PhoneDuplicateError';
  }
}

type PhoneModel = {
  kind: string;
  table: string;
  fields: string[];
  companyField?: string;
  nameSql: string;
  refSql: string;
  categorySql: string;
  label: (category: string | null) => string;
};

const personName = `TRIM(COALESCE(firstName, '') || ' ' || COALESCE(lastName, ''))`;
const personLabel = (label: string) => () => label;

const PHONE_MODELS: Record<string, PhoneModel> = {
  Client: {
    kind: 'client', table: 'Client', fields: ['phone1', 'phone2'],
    nameSql: personName, refSql: 'reference', categorySql: 'NULL', label: personLabel('Client'),
  },
  Mandant: {
    kind: 'mandant', table: 'Mandant', fields: ['phone1', 'phone2'],
    nameSql: personName, refSql: 'reference', categorySql: 'NULL', label: personLabel('Mandant'),
  },
  Agent: {
    kind: 'agent', table: 'Agent', fields: ['phone1', 'phone2'],
    nameSql: personName, refSql: 'reference', categorySql: 'NULL', label: personLabel('Agent'),
  },
  Reconnu: {
    kind: 'reconnu', table: 'Reconnu', fields: ['phone1', 'phone2'],
    nameSql: personName, refSql: 'reference', categorySql: 'NULL', label: personLabel('Reconnu'),
  },
  Supplier: {
    kind: 'supplier', table: 'Supplier', fields: ['phone1', 'phone2'],
    nameSql: `TRIM(COALESCE(companyName, ''))`, refSql: 'reference', categorySql: 'NULL', label: personLabel('Fournisseur'),
  },
  Workforce: {
    kind: 'workforce', table: 'Workforce', fields: ['phone1', 'phone2'],
    nameSql: personName, refSql: 'reference', categorySql: 'category',
    label: (category) => String(category || '').trim().toLowerCase() === 'chauffeur' ? 'Chauffeur' : 'Ouvrier',
  },
  InternalStaff: {
    kind: 'staff', table: 'InternalStaff', fields: ['phone1', 'phone2'],
    nameSql: personName, refSql: 'reference', categorySql: 'NULL', label: personLabel('Équipe interne'),
  },
  Entreprise: {
    kind: 'entreprise', table: 'Entreprise', fields: ['phone'], companyField: 'companyName',
    nameSql: `TRIM(COALESCE(companyName, ''))`, refSql: 'reference', categorySql: 'NULL', label: personLabel('Entreprise'),
  },
  CompanySettings: {
    kind: 'company', table: 'CompanySettings', fields: ['phone'],
    nameSql: `TRIM(COALESCE(companyName, ''))`, refSql: 'NULL', categorySql: 'NULL', label: personLabel('Société'),
  },
  ChantierSubcontractor: {
    kind: 'subcontract', table: 'ChantierSubcontractor', fields: ['phone'], companyField: 'companyName',
    nameSql: `TRIM(COALESCE(companyName, ''))`, refSql: 'NULL', categorySql: 'NULL', label: personLabel('Entreprise'),
  },
};

type Hit = {
  kind: string;
  id: string;
  name: string | null;
  ref: string | null;
  category: string | null;
  companyName: string | null;
  phone: string | null;
};

function companyKey(value: unknown) {
  const name = String(value ?? '').trim().toLowerCase();
  return name ? `company:${name}` : '';
}

function ownerKey(kind: string, id: string, companyName: unknown) {
  if (kind === 'entreprise' || kind === 'subcontract') return companyKey(companyName);
  return `${kind}:${id}`;
}

function duplicateMessage(model: PhoneModel, hit: Hit) {
  const who = [model.label(hit.category), hit.name?.trim(), hit.ref?.trim() ? `(${hit.ref.trim()})` : '']
    .filter(Boolean)
    .join(' ');
  return who ? `Téléphone en double, il existe déjà.\n${who}` : 'Téléphone en double, il existe déjà.';
}

async function loadHits(client: PrismaClient, workspaceId: string, settingsId: string) {
  const parts: string[] = [];
  const params: string[] = [];
  for (const model of Object.values(PHONE_MODELS)) {
    const companySql = model.companyField ? `"${model.companyField}"` : 'NULL';
    for (const field of model.fields) {
      if (model.table === 'CompanySettings') {
        parts.push(
          `SELECT '${model.kind}' AS kind, id, ${model.nameSql} AS name, ${model.refSql} AS ref, ${model.categorySql} AS category, ${companySql} AS companyName, "${field}" AS phone
           FROM "${model.table}"
           WHERE id = ? AND "${field}" IS NOT NULL AND TRIM("${field}") != ''`,
        );
        params.push(settingsId);
      } else {
        parts.push(
          `SELECT '${model.kind}' AS kind, id, ${model.nameSql} AS name, ${model.refSql} AS ref, ${model.categorySql} AS category, ${companySql} AS companyName, "${field}" AS phone
           FROM "${model.table}"
           WHERE "${field}" IS NOT NULL AND TRIM("${field}") != '' AND IFNULL(workspaceId, 'demo') = ?`,
        );
        params.push(workspaceId);
      }
    }
  }
  return client.$queryRawUnsafe<Hit[]>(parts.join(' UNION ALL '), ...params);
}

export async function assertPhoneWrite(
  client: PrismaClient,
  input: {
    workspaceId: string;
    settingsId: string;
    model: string;
    data: Record<string, unknown>;
    where?: unknown;
    current?: Record<string, unknown> | null;
    taken?: Set<string>;
  },
) {
  const spec = PHONE_MODELS[input.model];
  if (!spec) return;
  const touched = spec.fields.filter((field) => Object.prototype.hasOwnProperty.call(input.data, field));
  if (!touched.length) return;

  const final: Record<string, unknown> = { ...(input.current || {}) };
  for (const field of spec.fields) {
    if (Object.prototype.hasOwnProperty.call(input.data, field)) final[field] = input.data[field];
  }
  const companyName = spec.companyField
    ? (Object.prototype.hasOwnProperty.call(input.data, spec.companyField) ? input.data[spec.companyField] : input.current?.[spec.companyField])
    : input.current?.companyName;
  const whereId = input.where && typeof input.where === 'object' && input.where && 'id' in input.where
    ? String((input.where as { id?: unknown }).id || '')
    : '';
  const self = ownerKey(spec.kind, whereId, companyName || final.companyName);

  const touchedKeys = touched.map((field) => phoneKey(final[field])).filter((key): key is string => Boolean(key));
  const keptKeys = spec.fields
    .filter((field) => !touched.includes(field))
    .map((field) => phoneKey(final[field]))
    .filter((key): key is string => Boolean(key));
  const allKeys = [...touchedKeys, ...keptKeys];
  if (new Set(allKeys).size !== allKeys.length) {
    throw new PhoneDuplicateError('Téléphone en double, le numéro est saisi deux fois.');
  }
  if (!touchedKeys.length) return;
  if (input.taken && touchedKeys.some((key) => input.taken?.has(key))) {
    throw new PhoneDuplicateError('Téléphone en double, il existe déjà.');
  }

  const hits = await loadHits(client, input.workspaceId, input.settingsId);
  for (const key of touchedKeys) {
    const hit = hits.find((row) => {
      if (phoneKey(row.phone) !== key) return false;
      const owner = ownerKey(row.kind, row.id, row.companyName);
      return !self || owner !== self;
    });
    if (!hit) continue;
    const model = Object.values(PHONE_MODELS).find((item) => item.kind === hit.kind) || spec;
    throw new PhoneDuplicateError(duplicateMessage(model, hit));
  }
  for (const key of touchedKeys) input.taken?.add(key);
}

export async function currentPhoneRow(client: PrismaClient, model: string, where: unknown) {
  const spec = PHONE_MODELS[model];
  if (!spec || !where || typeof where !== 'object' || !('id' in where)) return null;
  const id = String((where as { id?: unknown }).id || '');
  if (!id) return null;
  const columns = [...spec.fields, ...(spec.companyField ? [spec.companyField] : [])];
  const rows = await client.$queryRawUnsafe<Record<string, unknown>[]>(
    `SELECT ${columns.map((column) => `"${column}"`).join(', ')} FROM "${spec.table}" WHERE id = ? LIMIT 1`,
    id,
  );
  return rows[0] || null;
}

export function phoneModelNames() {
  return Object.keys(PHONE_MODELS);
}

export function plainRecord(data: unknown): Record<string, unknown> | null {
  if (!data || typeof data !== 'object' || Array.isArray(data) || data instanceof Date) return null;
  return data as Record<string, unknown>;
}
