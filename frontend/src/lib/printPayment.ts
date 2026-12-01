import { formatDate, formatMad } from './api';
import type { PrintTarget } from './printLog';
import { escHtml, printWithCompany } from './companyPrint';
import { displayPayerName, paymentModeLabel } from './paymentMode';

type Named = { name?: string | null; reference?: string | null };
type PropertyBits = Named & {
  project?: Named | null;
  floor?: { lot?: { bloc?: { tranche?: { project?: Named | null } | null } | null } | null } | null;
};

function textOf(value: unknown) {
  const text = String(value ?? '').trim();
  return text && text !== '—' ? text : '';
}

/** Désignation du bien et nom du projet, pour les reçus d'une vente ou d'une location. */
export function placeFromProperty(property: unknown): { propertyName: string; projectName: string } {
  const item = (property || {}) as PropertyBits;
  const name = textOf(item.name);
  const ref = textOf(item.reference);
  return {
    propertyName: name && ref ? `${ref} — ${name}` : name || ref,
    projectName: textOf(item.project?.name) || textOf(item.floor?.lot?.bloc?.tranche?.project?.name),
  };
}

function placeOf(payment: Record<string, unknown>) {
  const deal = (payment.sale || payment.rental) as { property?: unknown } | null;
  const fromDeal = placeFromProperty(deal?.property);
  return {
    propertyName: textOf(payment.propertyName) || fromDeal.propertyName,
    projectName: textOf(payment.projectName) || fromDeal.projectName,
  };
}

function placeHtml(propertyName: string, projectName: string) {
  return `${propertyName ? `<p><span class="k">Bien :</span> ${escHtml(propertyName)}</p>` : ''}${projectName ? `<p><span class="k">Projet :</span> ${escHtml(projectName)}</p>` : ''}`;
}

export async function printPaymentReceipt(payment: Record<string, unknown>) {
  const sale = payment.sale as { reference?: string; client?: { firstName: string; lastName: string }; property?: unknown } | null;
  const rental = payment.rental as { reference?: string; client?: { firstName: string; lastName: string }; property?: unknown } | null;
  const isSale = !!sale;
  const client = isSale ? sale?.client : rental?.client;
  const clientId = (client as { id?: string } | undefined)?.id;
  const txRef = isSale ? sale?.reference : rental?.reference;
  const txType = isSale ? 'Vente' : 'Location';
  const place = placeOf(payment);

  const nature = String(payment.nature || '');
  const natureLabel = /^loyer/i.test(nature) ? 'Mois payé' : 'Nature';
  const bodyHtml = `<div class="grid">
    <p><span class="k">N° reçu :</span> <strong>${escHtml(payment.receiptNo || '—')}</strong></p>
    <p><span class="k">Date :</span> ${escHtml(formatDate(String(payment.date || '')))}</p>
    <p><span class="k">Montant :</span> <strong>${escHtml(formatMad(Number(payment.amount || 0)))}</strong></p>
    <p><span class="k">Mode :</span> ${escHtml(paymentModeLabel(String(payment.operationType || '')))}</p>
    <p><span class="k">${escHtml(txType)} :</span> ${escHtml(txRef || '—')}</p>
    <p><span class="k">Client :</span> ${escHtml(client ? `${client.firstName} ${client.lastName}` : '—')}</p>
    ${placeHtml(place.propertyName, place.projectName)}
    ${payment.scheduleLabel ? `<p><span class="k">Échéance :</span> ${escHtml(payment.scheduleLabel)}</p>` : ''}
    <p><span class="k">Payeur :</span> ${escHtml(displayPayerName(payment.payerName == null ? '' : String(payment.payerName)))}</p>
    ${payment.bank ? `<p><span class="k">Banque :</span> ${escHtml(payment.bank)}</p>` : ''}
    <p><span class="k">N° d'opération :</span> ${escHtml(textOf(payment.operationNo) || '—')}</p>
    <p><span class="k">Réf. interne :</span> ${escHtml(textOf(payment.internalRef) || '—')}</p>
    ${nature ? `<p><span class="k">${natureLabel} :</span> ${escHtml(nature)}</p>` : ''}
  </div>`;
  const property = ((isSale ? sale : rental) as { property?: { id?: string; projectId?: string; project?: { id?: string } } } | null)?.property;
  const targets: PrintTarget[] = [
    ...(payment.id ? [{ entity: 'Payment', id: String(payment.id) }] : []),
    ...(isSale && (sale as { id?: string })?.id ? [{ entity: 'Sale', id: String((sale as { id?: string }).id) }] : []),
    ...(!isSale && (rental as { id?: string })?.id ? [{ entity: 'Rental', id: String((rental as { id?: string }).id) }] : []),
    ...(property?.id ? [{ entity: 'Property', id: String(property.id) }] : []),
    ...(clientId ? [{ entity: 'Client', id: String(clientId) }] : []),
  ];
  const projectId = String(property?.projectId || property?.project?.id || '');
  return printWithCompany({
    title: (settings) => settings.receiptTitle || 'Reçu de paiement',
    bodyHtml,
    metaRight: String(payment.receiptNo || ''),
    projectId: projectId || undefined,
    targets,
  });
}

export type ReceiptLine = {
  receiptNo?: string | null;
  date?: string | null;
  amount?: number | null;
  operationType?: string | null;
  nature?: string | null;
  ref?: string | null;
  propertyName?: string | null;
  projectName?: string | null;
  type?: string | null;
  operationNo?: string | null;
  internalRef?: string | null;
  payerName?: string | null;
};

/** Un seul document qui liste tous les paiements, en plus du reçu unitaire. */
export async function printPaymentsReceipt(input: {
  clientName?: string;
  reference?: string;
  propertyName?: string;
  projectName?: string;
  projectId?: string;
  targets?: PrintTarget[];
  lines: ReceiptLine[];
}) {
  const lines = [...input.lines].sort(
    (a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime(),
  );
  const total = lines.reduce((sum, line) => sum + Number(line.amount || 0), 0);
  const rows = lines.map((line) => `<tr>
    <td>${escHtml(formatDate(String(line.date || '')))}</td>
    <td>${escHtml(line.type || '—')}</td>
    <td>${escHtml(line.nature || '—')}</td>
    <td>${escHtml(line.ref || '—')}${line.propertyName || line.projectName ? `<div class="muted">${escHtml([line.propertyName, line.projectName].filter(Boolean).join(' · '))}</div>` : ''}</td>
    <td class="mono">${escHtml(line.receiptNo || '—')}</td>
    <td>${escHtml(paymentModeLabel(line.operationType))}</td>
    <td>${escHtml(textOf(line.operationNo) || '—')}</td>
    <td>${escHtml(textOf(line.internalRef) || '—')}</td>
    <td>${escHtml(displayPayerName(line.payerName))}</td>
    <td class="r">${escHtml(formatMad(Number(line.amount || 0)))}</td>
  </tr>`).join('');
  const bodyHtml = `<div class="grid">
    ${input.clientName ? `<p><span class="k">Client :</span> <strong>${escHtml(input.clientName)}</strong></p>` : ''}
    ${input.reference ? `<p><span class="k">Dossier :</span> ${escHtml(input.reference)}</p>` : ''}
    ${placeHtml(input.propertyName || '', input.projectName || '')}
    <p><span class="k">Nombre de paiements :</span> ${lines.length}</p>
  </div>
  <table>
    <thead><tr>
      <th>Date</th><th>Type</th><th>Mois payé</th><th>Référence</th><th>Reçu</th><th>Mode</th><th>N° d'opération</th><th>Réf. interne</th><th>Payeur</th><th class="r">Montant</th>
    </tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td colspan="9">Total</td><td class="r">${escHtml(formatMad(total))}</td></tr></tfoot>
  </table>`;
  return printWithCompany({
    title: (settings) => settings.receiptTitle || 'Reçu des paiements',
    bodyHtml,
    metaRight: input.reference || '',
    projectId: input.projectId,
    targets: input.targets,
  });
}
