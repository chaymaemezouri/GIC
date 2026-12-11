import { api, openPrintUrl } from './api';
import { fileUrl, printDocumentFiche, type DocEntity } from './documentDisplay';
import { printMovementReceipt } from './printMovement';
import { printPaymentReceipt } from './printPayment';
import { printRentalReceipt } from './printRental';
import { printSaleReceipt } from './printSale';
import { recordPrint } from './printLog';
import { printOriginalFile } from '../components/PdfPreview';

function isSlug(value: string) {
  return /^[a-z0-9_]+$/i.test(value.trim());
}

export function canReprintPrint(entity: string, entityId?: string | null, title?: string | null) {
  if (!entityId) return false;
  const label = String(title || '');
  if (entity === 'Purchase') return /bon de commande|bon de réception|bon_commande|bon_reception/i.test(label);
  if (entity === 'Workforce' || entity === 'InternalStaff') return /attestation|fiche de paie|fiche_paie/i.test(label) || isSlug(label);
  if (entity === 'Supplier') return isSlug(label);
  return ['Sale', 'Rental', 'Payment', 'CashMovement', 'Document'].includes(entity);
}

function purchaseKind(title: string) {
  return /réception|bon_reception/i.test(title) ? 'bon_reception' : 'bon_commande';
}

function staffKind(title: string) {
  if (/attestation/i.test(title)) return 'attestation';
  if (/fiche_paie|fiche de paie|paie/i.test(title)) return 'fiche_paie';
  return title.trim();
}

/** Réimprime un document déjà enregistré dans l’historique. */
export async function reprintRecorded(entity: string, entityId: string, title?: string | null) {
  const label = String(title || '').trim();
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
      printOriginalFile(fileUrl(doc.path));
      recordPrint(doc.name || label || 'Document', [{ entity: 'Document', id: entityId }]);
      return;
    }
    await printDocumentFiche(doc);
    return;
  }
  if (entity === 'Purchase') {
    const kind = purchaseKind(label);
    openPrintUrl(`/achats/purchases/${entityId}/print/${kind}`);
    recordPrint(label || kind, [{ entity: 'Purchase', id: entityId }]);
    return;
  }
  if (entity === 'Workforce') {
    const kind = staffKind(label);
    openPrintUrl(`/chantiers/workforce/${entityId}/print/${encodeURIComponent(kind)}`);
    recordPrint(label || kind, [{ entity: 'Workforce', id: entityId }]);
    return;
  }
  if (entity === 'InternalStaff') {
    const kind = staffKind(label);
    openPrintUrl(`/equipe-interne/${entityId}/print/${encodeURIComponent(kind)}`);
    recordPrint(label || kind, [{ entity: 'InternalStaff', id: entityId }]);
    return;
  }
  if (entity === 'Supplier') {
    openPrintUrl(`/achats/suppliers/${entityId}/print/${encodeURIComponent(label)}`);
    recordPrint(label, [{ entity: 'Supplier', id: entityId }]);
  }
}
