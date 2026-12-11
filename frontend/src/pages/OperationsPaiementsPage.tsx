import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BankAccountField } from '../components/BankAccountField';
import { SelectAllTh, SelectTd } from '../components/RowSelection';
import { PurchasePaymentPill, PurchaseStatusPill } from '../components/PurchaseBadges';
import { Btn, Card, EmptyState, Input, MacSearch, MacToolbarTabs, Modal, PageHeader, Pagination, Select, TableWrap, Td, Th } from '../components/ui';
import { useRowSelection } from '../hooks/useRowSelection';
import { useI18n } from '../i18n/I18nContext';
import { api, formatDate, formatMad, uploadForm, type PaginatedResponse } from '../lib/api';
import { PURCHASE_PAYMENT_MODES } from '../lib/purchases';
import SalairesEquipeInternePage from './SalairesEquipeInternePage';
import SalairesPage from './SalairesPage';

type Tab = 'achats' | 'main_oeuvre' | 'chauffeur' | 'equipe_interne';
type Purchase = {
  id: string;
  reference: string;
  date: string;
  designation: string;
  totalPrice: number;
  paidAmount: number;
  remaining: number;
  status: string;
  paymentStatus: string;
  supplier?: { companyName: string };
  chantier?: { name: string } | null;
};
type PayLine = {
  id: string;
  reference: string;
  designation: string;
  remaining: number;
  amount: string;
  invoiceNo: string;
  operationNo: string;
  file: File | null;
  invoiced: boolean;
};

function today() {
  return new Date().toISOString().slice(0, 10);
}

export default function OperationsPaiementsPage() {
  const { t } = useI18n();
  const [tab, setTab] = useState<Tab>('achats');
  const [items, setItems] = useState<Purchase[]>([]);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const selection = useRowSelection<Purchase>();

  const [payOpen, setPayOpen] = useState(false);
  const [payRows, setPayRows] = useState<PayLine[]>([]);
  const [payAccount, setPayAccount] = useState('');
  const [payMode, setPayMode] = useState('virement');
  const [payDate, setPayDate] = useState(today());
  const [payOperationNo, setPayOperationNo] = useState('');
  const [payError, setPayError] = useState('');
  const [paying, setPaying] = useState(false);

  useEffect(() => {
    if (tab !== 'achats') return;
    setLoading(true);
    const query = new URLSearchParams({
      paymentStatus: 'a_payer',
      sort: 'date',
      order: 'desc',
      page: String(page),
      limit: '20',
    });
    if (q.trim()) query.set('q', q.trim());
    api<PaginatedResponse<Purchase>>(`/achats/purchases?${query}`)
      .then((res) => {
        setItems(res.items || []);
        setPages(res.pages || 1);
        setTotal(res.total || 0);
      })
      .catch(() => { setItems([]); setPages(1); setTotal(0); })
      .finally(() => setLoading(false));
  }, [tab, page, q, reloadKey]);

  function openPay(rows: Purchase[]) {
    if (!rows.length) return;
    setPayRows(rows.map((row) => ({
      id: row.id,
      reference: row.reference,
      designation: row.designation,
      remaining: row.remaining,
      amount: String(row.remaining),
      invoiceNo: '',
      operationNo: '',
      file: null,
      invoiced: false,
    })));
    setPayAccount('');
    setPayMode('virement');
    setPayDate(today());
    setPayOperationNo('');
    setPayError('');
    setPayOpen(true);
  }

  function patchPay(id: string, patch: Partial<PayLine>) {
    setPayRows((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  async function confirmPay(e: React.FormEvent) {
    e.preventDefault();
    if (!payAccount) {
      setPayError(t('fields.selectBankAccount'));
      return;
    }
    for (const row of payRows) {
      const amount = Number(row.amount);
      if (!(amount > 0) || amount > row.remaining + 0.009) {
        setPayError(`${row.reference} — ${t('purchase.payments.errorAmount')}`);
        return;
      }
    }
    setPaying(true);
    setPayError('');
    const paidIds: string[] = [];
    const invoicedIds = new Set(payRows.filter((row) => row.invoiced).map((row) => row.id));
    try {
      for (const row of payRows) {
        if (row.file && !invoicedIds.has(row.id)) {
          const fd = new FormData();
          fd.append('file', row.file);
          fd.append('category', 'facture_fournisseur');
          fd.append('docDate', payDate);
          fd.append('amount', row.amount);
          if (row.invoiceNo.trim()) fd.append('docNumber', row.invoiceNo.trim());
          await uploadForm(`/achats/purchases/${row.id}/documents`, fd);
          invoicedIds.add(row.id);
        }
        const amount = Number(row.amount);
        await api(`/achats/purchases/${row.id}/payments`, {
          method: 'POST',
          body: JSON.stringify({
            amount,
            date: payDate,
            mode: payMode,
            cashAccountId: payAccount,
            reference: row.operationNo.trim() || payOperationNo.trim() || null,
            kind: Math.abs(amount - row.remaining) <= 0.01 ? 'solde' : 'complement',
          }),
        });
        paidIds.push(row.id);
      }
      setPayOpen(false);
      selection.clear();
    } catch (err) {
      setPayRows((rows) => rows
        .filter((row) => !paidIds.includes(row.id))
        .map((row) => ({ ...row, invoiced: invoicedIds.has(row.id) })));
      setPayError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      if (paidIds.length) setReloadKey((n) => n + 1);
      setPaying(false);
    }
  }

  return (
    <div className="space-y-0">
      <PageHeader mac title={t('nav.opsPayments')} subtitle={t('pages.opsPaymentsSubtitle')} />
      <Card className="mb-4 !pb-0">
        <MacToolbarTabs
          scopeLabel={t('fields.type')}
          scopeTabs={[
            { id: 'achats', label: t('nav.purchases') },
            { id: 'main_oeuvre', label: t('nav.workforce') },
            { id: 'chauffeur', label: t('nav.drivers') },
            { id: 'equipe_interne', label: t('nav.internalTeam') },
          ]}
          scope={tab}
          onScopeChange={(id) => { setTab(id as Tab); setPage(1); }}
        />
      </Card>

      {tab === 'achats' && (
        <Card padding={false}>
          <div className="flex flex-wrap items-center gap-2 px-3 py-3">
            <div className="min-w-[220px] flex-1">
              <MacSearch
                value={q}
                onChange={(value) => { setQ(value); setPage(1); }}
                placeholder={t('common.search')}
              />
            </div>
            <Btn disabled={selection.count === 0} onClick={() => openPay(selection.rows)}>
              {t('pages.opsPaySelection')}{selection.count > 0 ? ` (${selection.count})` : ''}
            </Btn>
          </div>
          {loading ? (
            <p className="p-6 text-center text-[12px] text-gic-muted">{t('common.loading')}</p>
          ) : items.length === 0 ? (
            <EmptyState title={t('msg.noData')} />
          ) : (
            <TableWrap mac>
              <thead>
                <tr>
                  <SelectAllTh selection={selection} rows={items} />
                  <Th mac>{t('fields.reference')}</Th>
                  <Th mac>{t('common.date')}</Th>
                  <Th mac>{t('fields.designation')}</Th>
                  <Th mac>{t('fields.supplier')}</Th>
                  <Th mac>{t('fields.chantier')}</Th>
                  <Th mac>{t('common.amount')}</Th>
                  <Th mac>{t('siteOps.payRemaining')}</Th>
                  <Th mac>{t('common.status')}</Th>
                  <Th mac />
                </tr>
              </thead>
              <tbody>
                {items.map((p) => (
                  <tr key={p.id}>
                    <SelectTd selection={selection} row={p} />
                    <Td mac><Link to={`/achats/${p.id}`} className="mac-table-ref">{p.reference}</Link></Td>
                    <Td mac>{formatDate(p.date)}</Td>
                    <Td mac>{p.designation}</Td>
                    <Td mac>{p.supplier?.companyName || '—'}</Td>
                    <Td mac>{p.chantier?.name || '—'}</Td>
                    <Td mac>{formatMad(p.totalPrice)}</Td>
                    <Td mac className="font-medium">{formatMad(p.remaining)}</Td>
                    <Td mac>
                      <PurchaseStatusPill status={p.status} />
                      <span className="ml-1"><PurchasePaymentPill status={p.paymentStatus} /></span>
                    </Td>
                    <Td mac>
                      <Btn size="sm" onClick={() => openPay([p])}>{t('supplierAccount.pay')}</Btn>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
          <Pagination page={page} pages={pages} total={total} limit={20} onPage={setPage} mac />
        </Card>
      )}

      {tab === 'main_oeuvre' && <SalairesPage embedded mode="main_oeuvre" />}
      {tab === 'chauffeur' && <SalairesPage embedded mode="chauffeur" />}
      {tab === 'equipe_interne' && <SalairesEquipeInternePage embedded />}

      <Modal
        open={payOpen}
        size="xl"
        title={t('pages.opsPayTitle')}
        onClose={() => { if (!paying) setPayOpen(false); }}
        footer={(
          <>
            <Btn variant="secondary" onClick={() => setPayOpen(false)} disabled={paying}>{t('common.cancel')}</Btn>
            <Btn form="ops-pay-form" type="submit" disabled={paying}>{paying ? t('common.inProgress') : t('supplierAccount.pay')}</Btn>
          </>
        )}
      >
        <form id="ops-pay-form" onSubmit={confirmPay} className="space-y-4">
          <p className="text-[12px] text-gic-muted">{t('pages.opsPayHint')}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <BankAccountField value={payAccount} onChange={setPayAccount} />
            <Select label={`${t('fields.mode')} *`} value={payMode} onChange={(e) => setPayMode(e.target.value)}>
              {PURCHASE_PAYMENT_MODES.map((mode) => (
                <option key={mode} value={mode}>{t(`purchase.mode.${mode}`)}</option>
              ))}
            </Select>
            <Input label={t('fields.date')} type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} />
            <Input label={t('fields.operationNo')} value={payOperationNo} onChange={(e) => setPayOperationNo(e.target.value)} />
          </div>
          <div className="space-y-3">
            {payRows.map((row) => (
              <div key={row.id} className="grid gap-3 rounded-md border border-black/[0.06] p-3 sm:grid-cols-2">
                <p className="sm:col-span-2 text-[12px] font-medium">
                  {row.reference} — {row.designation}
                  <span className="ml-2 font-normal text-gic-muted">{t('siteOps.payRemaining')} {formatMad(row.remaining)}</span>
                </p>
                <Input
                  label={`${t('common.amount')} *`}
                  type="number"
                  min="0.01"
                  step="0.01"
                  max={row.remaining}
                  value={row.amount}
                  onChange={(e) => patchPay(row.id, { amount: e.target.value })}
                  required
                />
                <Input
                  label={t('fields.operationNo')}
                  value={row.operationNo}
                  onChange={(e) => patchPay(row.id, { operationNo: e.target.value })}
                />
                <Input
                  label={t('pages.opsInvoiceNo')}
                  value={row.invoiceNo}
                  onChange={(e) => patchPay(row.id, { invoiceNo: e.target.value })}
                />
                <label className="sm:col-span-2 block">
                  <span className="mb-1 block text-[11px] font-medium text-gic-muted">{t('pages.opsInvoice')}</span>
                  {row.invoiced ? (
                    <span className="text-[12px] text-gic-emerald">{t('pages.opsInvoice')}</span>
                  ) : (
                    <input
                      type="file"
                      accept="application/pdf,image/*"
                      className="block w-full text-[12px]"
                      onChange={(e) => patchPay(row.id, { file: e.target.files?.[0] || null })}
                    />
                  )}
                </label>
              </div>
            ))}
          </div>
          <p className="text-[13px] font-medium">
            {t('common.total')} : {formatMad(payRows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0))}
          </p>
          {payError && <p className="text-[12px] text-gic-coral">{payError}</p>}
        </form>
      </Modal>
    </div>
  );
}
