/** Libellés modes de paiement (encaissements / ventes / locations). */
export const PAYMENT_MODE_LABELS: Record<string, string> = {
  especes: 'Espèces',
  virement: 'Virement national',
  virement_national: 'Virement national',
  virement_international: 'Virement international',
  cheque: 'Chèque',
  carte: 'Carte bancaire',
  mandat: 'Mandat',
  versement: 'Versement',
};

export const PAYMENT_MODE_OPTIONS = [
  { value: 'especes', labelKey: 'fields.modeCash' },
  { value: 'virement_national', labelKey: 'fields.modeTransferNational' },
  { value: 'virement_international', labelKey: 'fields.modeTransferInternational' },
  { value: 'cheque', labelKey: 'fields.modeCheck' },
  { value: 'carte', labelKey: 'fields.modeCard' },
  { value: 'mandat', labelKey: 'fields.modeMandate' },
  { value: 'versement', labelKey: 'fields.modeVersement' },
] as const;

export function paymentModeLabel(mode?: string | null) {
  if (!mode) return '—';
  return PAYMENT_MODE_LABELS[mode] || mode;
}

export function requiresOperationNo(mode?: string | null) {
  return String(mode || '').toLowerCase() === 'versement';
}

export function isBankPaymentMode(mode?: string | null) {
  const m = String(mode || '').toLowerCase();
  return m === 'virement'
    || m === 'virement_national'
    || m === 'virement_international'
    || m === 'cheque'
    || m === 'carte'
    || m === 'mandat';
}

export const PAYER_RELATION_OPTIONS = [
  { value: 'client', labelKey: 'fields.payerRelationClient' },
  { value: 'famille', labelKey: 'fields.payerRelationFamily' },
] as const;

export function displayPayerName(raw?: string | null) {
  const { relation, name } = parsePayerName(raw);
  const shown = name.trim();
  if (!shown && relation !== 'famille') return '—';
  if (relation === 'famille') return shown ? `Famille — ${shown}` : 'Membre de la famille';
  return shown || 'Le client';
}

export function parsePayerName(raw?: string | null) {
  const text = String(raw || '');
  const match = text.match(/\[(client|famille)\]\s*(.*)$/i);
  if (!match) return { relation: 'client', name: text };
  return { relation: match[1].toLowerCase(), name: match[2] };
}

export function composePayerName(relation: string, name: string) {
  if (relation === 'famille') return `[famille] ${name}`;
  const trimmed = name.trim();
  return trimmed ? `[client] ${trimmed}` : '';
}
