import { AsyncLocalStorage } from 'node:async_hooks';
import type { PrismaClient } from '@prisma/client';
import { assertPhoneWrite, currentPhoneRow, phoneModelNames, plainRecord } from './phoneUnique.js';
import { assertIceWrite, iceModelNames } from './iceUnique.js';

export const DEMO_WORKSPACE = 'demo';
export const OMAR_WORKSPACE = 'omar';

const SHARED_MODELS = new Set([
  'User',
  'PasswordResetToken',
  'DropdownOption',
  'PurchaseFamily',
  'PurchaseDesignation',
  'Counter',
  'CompanySettings',
]);

type WorkspaceStore = { workspaceId: string; role: string; account: string };

const storage = new AsyncLocalStorage<WorkspaceStore>();

export function getWorkspaceId() {
  return storage.getStore()?.workspaceId || DEMO_WORKSPACE;
}

export function getWorkspaceRole() {
  return storage.getStore()?.role || '';
}

export function getPrintAccount() {
  return storage.getStore()?.account || '';
}

export function companySettingsId() {
  const ws = getWorkspaceId();
  return !ws || ws === DEMO_WORKSPACE ? 'default' : ws;
}

export function runWithWorkspace(workspaceId: string, role: string, next: () => void, account = '') {
  storage.run({ workspaceId: workspaceId || DEMO_WORKSPACE, role, account }, next);
}

/** Garde l'espace courant pendant un callback Prisma ($transaction le perd sinon). */
export function bindCurrentWorkspace<T extends (...args: never[]) => unknown>(fn: T): T {
  const store = storage.getStore();
  if (!store) return fn;
  return ((...args: Parameters<T>) => storage.run(store, () => fn(...args))) as T;
}

function isTenanted(model: string) {
  return !SHARED_MODELS.has(model);
}

function delegateName(model: string) {
  return model.charAt(0).toLowerCase() + model.slice(1);
}

async function assertWorkspaceRecord(client: PrismaClient, model: string, where: unknown) {
  if (!isTenanted(model) || !where) return;
  const row = await (client as unknown as Record<string, { findUnique: (args: unknown) => Promise<{ workspaceId?: string } | null> }>)[delegateName(model)].findUnique({
    where,
    select: { workspaceId: true },
  });
  if (row?.workspaceId && row.workspaceId !== getWorkspaceId()) {
    throw new Error('Opération non autorisée sur cet espace');
  }
}

const FORM_ONLY = new Set(['photoFile', 'photoUrl']);
const STRING_DATE_FIELDS = new Set([
  'sellerSignatureDate',
  'buyerSignatureDate',
  'landlordSignatureDate',
  'tenantSignatureDate',
]);

function isDateField(key: string) {
  if (STRING_DATE_FIELDS.has(key)) return false;
  return key === 'date' || key.endsWith('Date') || key.endsWith('At');
}

/** Une date vide ou invalide devient null. Les champs photo du formulaire ne vont pas en base. */
function sanitizeWriteData(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(sanitizeWriteData);
  if (!data || typeof data !== 'object' || data instanceof Date) return data;
  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(data as Record<string, unknown>)) {
    if (FORM_ONLY.has(key)) continue;
    if (isDateField(key)) {
      const normalized = normalizeDateField(key, raw);
      if (normalized !== undefined) out[key] = normalized;
      continue;
    }
    if (key !== 'id' && key.endsWith('Id') && raw === '') {
      out[key] = null;
      continue;
    }
    if (STRING_DATE_FIELDS.has(key) && raw === '') {
      out[key] = null;
      continue;
    }
    out[key] = raw;
  }
  return out;
}

function normalizeDateField(key: string, raw: unknown): Date | null | undefined {
  const optionalStamp = key === 'createdAt' || key === 'updatedAt';
  // Absent : ne pas écrire null, sinon un champ obligatoire avec défaut (ex. début d'affectation) est rejeté.
  if (raw === undefined) return undefined;
  if (raw == null || raw === '') return optionalStamp ? undefined : null;
  const parsed = raw instanceof Date ? raw : new Date(String(raw));
  if (Number.isNaN(parsed.getTime())) return optionalStamp ? undefined : null;
  return parsed;
}

function stampCreateData(data: unknown, ws: string): unknown {
  if (data == null) return data;
  if (Array.isArray(data)) return data.map((item) => stampCreateData(item, ws));
  if (typeof data !== 'object') return data;
  const next: Record<string, unknown> = { ...(data as Record<string, unknown>), workspaceId: ws };
  for (const [key, value] of Object.entries(next)) {
    if (!value || typeof value !== 'object') continue;
    const rel = value as Record<string, unknown>;
    if (rel.create !== undefined) rel.create = stampCreateData(rel.create, ws);
    if (rel.createMany && typeof rel.createMany === 'object') {
      const payload = rel.createMany as { data?: unknown };
      if (payload.data !== undefined) payload.data = stampCreateData(payload.data, ws);
    }
    if (rel.connectOrCreate !== undefined) {
      const items = Array.isArray(rel.connectOrCreate) ? rel.connectOrCreate : [rel.connectOrCreate];
      for (const item of items) {
        if (item && typeof item === 'object' && 'create' in item) {
          (item as { create: unknown }).create = stampCreateData((item as { create: unknown }).create, ws);
        }
      }
    }
  }
  return next;
}

function withWorkspaceWhere(where: unknown, ws: string) {
  if (!where || typeof where !== 'object') return { workspaceId: ws };
  return { AND: [where, { workspaceId: ws }] };
}

function isScalarUniqueValue(value: unknown) {
  return value == null || value instanceof Date || ['string', 'number', 'boolean', 'bigint'].includes(typeof value);
}

/**
 * findUnique accepte une clé composée (entityType_entityId).
 * findFirst non : on l'aplatit en champs simples, puis on filtre l'espace.
 */
function whereForFindFirst(where: unknown, workspaceId: string): Record<string, unknown> {
  const flat: Record<string, unknown> = {};
  if (where && typeof where === 'object') {
    for (const [key, value] of Object.entries(where as Record<string, unknown>)) {
      if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date) && key.includes('_')) {
        const inner = value as Record<string, unknown>;
        const fields = Object.keys(inner);
        const parts = key.split('_');
        if (
          fields.length > 1
          && parts.length === fields.length
          && fields.every((field) => isScalarUniqueValue(inner[field]))
          && parts.every((part) => fields.includes(part))
        ) {
          Object.assign(flat, inner);
          continue;
        }
      }
      flat[key] = value;
    }
  }
  flat.workspaceId = workspaceId;
  return flat;
}

export function extendWithWorkspace(client: PrismaClient): PrismaClient {
  async function guardPhones(model: string, data: unknown, where?: unknown, taken?: Set<string>) {
    if (!phoneModelNames().includes(model)) return;
    const rows = Array.isArray(data) ? data : [data];
    for (const row of rows) {
      const record = plainRecord(row);
      if (!record) continue;
      const current = where ? await currentPhoneRow(client, model, where) : null;
      await assertPhoneWrite(client, {
        workspaceId: getWorkspaceId(),
        settingsId: companySettingsId(),
        model,
        data: record,
        where,
        current,
        taken,
      });
    }
  }

  async function guardIces(model: string, data: unknown, where?: unknown) {
    if (!iceModelNames().includes(model)) return;
    const rows = Array.isArray(data) ? data : [data];
    for (const row of rows) {
      const record = plainRecord(row);
      if (!record) continue;
      await assertIceWrite(client, {
        workspaceId: getWorkspaceId(),
        settingsId: companySettingsId(),
        model,
        data: record,
        where,
      });
    }
  }

  return client.$extends({
    query: {
      $allModels: {
        async findMany({ model, args, query }) {
          if (!isTenanted(model)) {
            if (model === 'User' && getWorkspaceRole() && getWorkspaceRole() !== 'SUPER_ADMIN') {
              args.where = withWorkspaceWhere(args.where, getWorkspaceId()) as typeof args.where;
            }
            return query(args);
          }
          args.where = withWorkspaceWhere(args.where, getWorkspaceId()) as typeof args.where;
          return query(args);
        },
        async findFirst({ model, args, query }) {
          if (!isTenanted(model)) return query(args);
          args.where = withWorkspaceWhere(args.where, getWorkspaceId()) as typeof args.where;
          return query(args);
        },
        async findUnique({ model, args, query }) {
          if (!isTenanted(model)) return query(args);
          const delegate = (client as unknown as Record<string, { findFirst: (a: unknown) => Promise<unknown> }>)[delegateName(model)];
          return delegate.findFirst({
            ...args,
            where: whereForFindFirst(args.where, getWorkspaceId()),
          });
        },
        async count({ model, args, query }) {
          if (!isTenanted(model)) return query(args);
          args.where = withWorkspaceWhere(args.where, getWorkspaceId()) as typeof args.where;
          return query(args);
        },
        async aggregate({ model, args, query }) {
          if (!isTenanted(model)) return query(args);
          args.where = withWorkspaceWhere(args.where, getWorkspaceId()) as typeof args.where;
          return query(args);
        },
        async groupBy({ model, args, query }) {
          if (!isTenanted(model)) return query(args);
          args.where = withWorkspaceWhere(args.where, getWorkspaceId()) as typeof args.where;
          return query(args);
        },
        async create({ model, args, query }) {
          args.data = sanitizeWriteData(args.data) as typeof args.data;
          await guardPhones(model, args.data);
          await guardIces(model, args.data);
          if (model === 'User') {
            args.data = { ...(args.data as object), workspaceId: getWorkspaceId() } as typeof args.data;
            return query(args);
          }
          if (!isTenanted(model)) return query(args);
          args.data = stampCreateData(args.data, getWorkspaceId()) as typeof args.data;
          return query(args);
        },
        async createMany({ model, args, query }) {
          args.data = sanitizeWriteData(args.data) as typeof args.data;
          await guardPhones(model, args.data, undefined, new Set());
          await guardIces(model, args.data);
          if (!isTenanted(model)) return query(args);
          args.data = stampCreateData(args.data, getWorkspaceId()) as typeof args.data;
          return query(args);
        },
        async update({ model, args, query }) {
          args.data = sanitizeWriteData(args.data) as typeof args.data;
          await guardPhones(model, args.data, args.where);
          await guardIces(model, args.data, args.where);
          if (!isTenanted(model)) return query(args);
          await assertWorkspaceRecord(client, model, args.where);
          return query(args);
        },
        async updateMany({ model, args, query }) {
          args.data = sanitizeWriteData(args.data) as typeof args.data;
          if (!isTenanted(model)) return query(args);
          args.where = withWorkspaceWhere(args.where, getWorkspaceId()) as typeof args.where;
          return query(args);
        },
        async delete({ model, args, query }) {
          if (!isTenanted(model)) return query(args);
          await assertWorkspaceRecord(client, model, args.where);
          return query(args);
        },
        async deleteMany({ model, args, query }) {
          if (!isTenanted(model)) return query(args);
          args.where = withWorkspaceWhere(args.where, getWorkspaceId()) as typeof args.where;
          return query(args);
        },
        async upsert({ model, args, query }) {
          args.create = sanitizeWriteData(args.create) as typeof args.create;
          args.update = sanitizeWriteData(args.update) as typeof args.update;
          const existing = await currentPhoneRow(client, model, args.where);
          if (existing) {
            await guardPhones(model, args.update, args.where);
            await guardIces(model, args.update, args.where);
          } else {
            await guardPhones(model, args.create);
            await guardIces(model, args.create);
          }
          if (!isTenanted(model)) return query(args);
          args.create = stampCreateData(args.create, getWorkspaceId()) as typeof args.create;
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;
}

const SKIP_ALTER = new Set([
  '_prisma_migrations',
  'sqlite_sequence',
  'PasswordResetToken',
  'DropdownOption',
  'PurchaseFamily',
  'PurchaseDesignation',
  'Counter',
  'CompanySettings',
]);

export async function ensureWorkspaceColumns(client: PrismaClient) {
  const tables = await client.$queryRawUnsafe<{ name: string }[]>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
  );
  for (const { name } of tables) {
    if (SKIP_ALTER.has(name)) continue;
    try {
      await client.$executeRawUnsafe(
        `ALTER TABLE "${name}" ADD COLUMN workspaceId TEXT NOT NULL DEFAULT 'demo'`,
      );
    } catch {
      /* already exists */
    }
  }
}
