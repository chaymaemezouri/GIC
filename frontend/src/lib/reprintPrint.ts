import { api, getToken } from './api';
import { buildPrintDocumentHtml, escHtml, fetchCompanySettings, openStoredPrint, printWithCompany } from './companyPrint';
import { fileUrl, printDocumentFiche, type DocEntity } from './documentDisplay';
import { printMovementReceipt } from './printMovement';
import { printPaymentReceipt } from './printPayment';
import { printRentalReceipt } from './printRental';
import { printSaleReceipt } from './printSale';
import { recordPrint } from './printLog';
import { printOriginalFile, requestPdfPreview } from '../components/PdfPreview';
import { tStatic } from '../i18n/I18nContext';

type PrintMode = 'view' | 'print';

type StoredPrint = {
  title?: string;
  html?: string;
  sourcePath?: string;
  entity?: string;
  entityId?: string | null;
};

const ENTITY_API: Record<string, (id: string) => string> = {
  Client: (id) => `/clients/${id}`,
  Agent: (id) => `/agents/${id}`,
  Mandant: (id) => `/mandants/${id}`,
  Property: (id) => `/immobilier/properties/${id}`,
  Project: (id) => `/immobilier/projects/${id}`,
  Sale: (id) => `/transactions/sales/${id}`,
  Rental: (id) => `/transactions/rentals/${id}`,
  Payment: (id) => `/transactions/payments/${id}`,
  Supplier: (id) => `/achats/suppliers/${id}`,
  Purchase: (id) => `/achats/purchases/${id}`,
  CashMovement: (id) => `/finance/movements/${id}`,
  Chantier: (id) => `/chantiers/${id}`,
  Workforce: (id) => `/chantiers/workforce/${id}`,
  Engin: (id) => `/engins/${id}`,
  InternalStaff: (id) => `/equipe-interne/${id}`,
  Document: (id) => `/documents/${id}`,
  ArchiveEntry: (id) => `/documents/archives/${id}`,
};

function isSlug(value: string) {
  return /^[a-z0-9_]+$/i.test(value.trim());
}

function purchaseKind(title: string) {
  return /réception|bon_reception/i.test(title) ? 'bon_reception' : 'bon_commande';
}

function staffKind(title: string) {
  if (/attestation/i.test(title)) return 'attestation';
  if (/fiche_paie|fiche de paie|paie/i.test(title)) return 'fiche_paie';
  return title.trim();
}

function showHtml(target: Window | null, html: string, mode: PrintMode) {
  if (target && !target.closed) {
    target.document.open();
    target.document.write(html);
    target.document.close();
    if (mode === 'print') {
      target.addEventListener('load', () => {
        target.focus();
        target.print();
      }, { once: true });
    }
    return;
  }
  openStoredPrint(html, mode === 'print');
}

async function fetchPrintHtml(path: string) {
  const token = getToken();
  const res = await fetch(`/api${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const html = await res.text();
  if (!res.ok || !html.includes('<')) throw new Error(tStatic('msg.printCopyMissing'));
  return html;
}

const FIELD_LABELS: Record<string, string> = {
  reference: 'Référence',
  name: 'Désignation',
  titleNumber: 'N° de titre',
  city: 'Ville',
  address: 'Adresse',
  description: 'Description',
  surface: 'Surface',
  rooms: 'Pièces',
  status: 'Statut',
  type: 'Type',
  price: 'Prix',
  firstName: 'Prénom',
  lastName: 'Nom',
  phone: 'Téléphone',
  email: 'E-mail',
  companyName: 'Raison sociale',
  ice: 'ICE',
};

const HIDDEN_FIELDS = new Set(['id', 'workspaceId', 'createdAt', 'updatedAt', 'password', 'photo']);

function primitiveRows(data: Record<string, unknown>) {
  return Object.entries(data)
    .filter(([key, value]) => !HIDDEN_FIELDS.has(key) && (value == null || ['string', 'number', 'boolean'].includes(typeof value)))
    .slice(0, 24)
    .map(([key, value]) => `<tr><td>${escHtml(FIELD_LABELS[key] || key)}</td><td>${escHtml(value == null || value === '' ? '—' : value)}</td></tr>`)
    .join('');
}

async function openSource(path: string, title: string, entity: string, entityId: string, mode: PrintMode, preview: Window | null) {
  preview?.close();
  if (mode === 'view') {
    requestPdfPreview(fileUrl(path) || path, false, title, { entity, id: entityId });
    return;
  }
  printOriginalFile(fileUrl(path) || path, { entity, id: entityId }, title);
}

async function regenerate(entity: string, entityId: string, title: string, mode: PrintMode, preview: Window | null) {
  const label = title.trim();
  if (entity === 'Sale' || entity === 'Rental' || entity === 'Payment' || entity === 'CashMovement') {
    preview?.close();
  }
  if (entity === 'Sale') {
    const sale = await api<Record<string, unknown>>(`/transactions/sales/${entityId}`);
    await printSaleReceipt(sale);
    return;
  }
  if (entity === 'Rental') {
    const rental = await api<Record<string, unknown>>(`/transactions/rentals/${entityId}`);
    await printRentalReceipt(rental);
    return;
  }
  if (entity === 'Payment') {
    const payment = await api<Record<string, unknown>>(`/transactions/payments/${entityId}`);
    await printPaymentReceipt(payment);
    return;
  }
  if (entity === 'CashMovement') {
    const movement = await api<Record<string, unknown>>(`/finance/movements/${entityId}`);
    await printMovementReceipt(movement);
    return;
  }
  if (entity === 'Document') {
    const doc = await api<DocEntity>(`/documents/${entityId}`);
    if (doc.path) {
      await openSource(doc.path, doc.name || label || 'Document', 'Document', entityId, mode, preview);
      return;
    }
    preview?.close();
    await printDocumentFiche(doc);
    return;
  }
  if (entity === 'Fichier') {
    const query = encodeURIComponent(label || entityId);
    const found = await api<{ items?: { id: string; path?: string | null; name?: string | null }[] }>(
      `/documents?q=${query}&limit=10`,
    ).catch(() => ({ items: [] }));
    const doc = (found.items || []).find((item) => {
      const path = String(item.path || '');
      const name = String(item.name || '');
      return path.includes(entityId) || name === label || name.includes(entityId);
    });
    if (doc?.path) {
      await openSource(doc.path, doc.name || label || entityId, 'Document', doc.id, mode, preview);
      return;
    }
    await openSource(`/uploads/${entityId}`, label || entityId, 'Fichier', entityId, mode, preview);
    return;
  }

  let path = '';
  if (entity === 'Purchase') path = `/achats/purchases/${entityId}/print/${purchaseKind(label)}`;
  else if (entity === 'Workforce' && (isSlug(label) || /attestation|paie/i.test(label))) {
    path = `/chantiers/workforce/${entityId}/print/${encodeURIComponent(staffKind(label) || 'attestation')}`;
  } else if (entity === 'InternalStaff' && (isSlug(label) || /attestation|paie/i.test(label))) {
    path = `/equipe-interne/${entityId}/print/${encodeURIComponent(staffKind(label) || 'attestation')}`;
  } else if (entity === 'Supplier' && isSlug(label)) {
    path = `/achats/suppliers/${entityId}/print/${encodeURIComponent(label)}`;
  }
  if (path) {
    const html = await fetchPrintHtml(path);
    showHtml(preview, html, mode);
    if (mode === 'print') recordPrint(label || path, [{ entity, id: entityId }], { html, sourcePath: path });
    return;
  }

  const apiPath = ENTITY_API[entity];
  if (!apiPath) throw new Error(tStatic('msg.printCopyMissing'));
  const data = await api<Record<string, unknown>>(apiPath(entityId));
  const bodyHtml = `<table><tbody>${primitiveRows(data) || `<tr><td>${escHtml(label || entity)}</td></tr>`}</tbody></table>`;
  if (mode === 'view') {
    const settings = await fetchCompanySettings();
    showHtml(preview, buildPrintDocumentHtml({ title: label || entity, bodyHtml, settings }), 'view');
    return;
  }
  preview?.close();
  await printWithCompany({
    title: label || entity,
    bodyHtml,
    targets: [{ entity, id: entityId }],
  });
}

/** Ouvre la copie imprimée, ou régénère le document s’il n’a pas été conservé. */
export async function openRecordedPrint(
  logId: string,
  entity: string,
  entityId: string | null | undefined,
  title: string | null | undefined,
  mode: PrintMode,
  preview: Window | null,
) {
  try {
    const stored = await api<StoredPrint>(`/prints/${logId}/document`);
    if (stored.html) {
      showHtml(preview, stored.html, mode);
      if (mode === 'print') {
        recordPrint(stored.title || title || 'Impression', [{ entity, id: entityId || logId }], {
          html: stored.html,
          sourcePath: stored.sourcePath,
        });
      }
      return;
    }
    if (stored.sourcePath) {
      await openSource(stored.sourcePath, stored.title || title || 'Document', entity, entityId || logId, mode, preview);
      return;
    }
  } catch {
    /* ancienne impression sans copie conservée */
  }
  if (!entityId) {
    preview?.close();
    throw new Error(tStatic('msg.printCopyMissing'));
  }
  await regenerate(entity, entityId, String(title || ''), mode, preview);
}
