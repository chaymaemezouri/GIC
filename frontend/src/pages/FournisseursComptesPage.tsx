import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Banknote, Package, Printer, Wallet } from 'lucide-react';
import { api, formatMad } from '../lib/api';
import { printRows } from '../lib/listPrint';
import { useI18n } from '../i18n/I18nContext';
import { Card, EmptyState, KpiCard, MacActionBtn, MacSearch, PageHeader, TableWrap, Td, Th } from '../components/ui';

type Row = {
  id: string;
  reference: string;
  companyName: string;
  phone1?: string | null;
  purchases: number;
  ordered: number;
  paid: number;
  received: number;
  remaining: number;
};

type Accounts = {
  totals: { ordered: number; paid: number; received: number; remaining: number };
  suppliers: Row[];
};

function compact(n: number) {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} M MAD`;
  if (v >= 10_000) return `${Math.round(v / 1_000).toLocaleString('fr-FR')} k MAD`;
  return formatMad(v);
}

export default function FournisseursComptesPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [data, setData] = useState<Accounts | null>(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    api<Accounts>('/achats/suppliers/accounts')
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : t('common.error')));
  }, [t]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = data?.suppliers || [];
    if (!needle) return list;
    return list.filter((row) => [row.companyName, row.reference, row.phone1].join(' ').toLowerCase().includes(needle));
  }, [data, q]);

  function printList() {
    printRows<Row>({
      title: t('supplierAccount.title'),
      columns: [
        { label: t('fields.supplier'), value: (r) => r.companyName },
        { label: t('fields.reference'), value: (r) => r.reference },
        { label: t('supplierAccount.phone'), value: (r) => r.phone1 || '' },
        { label: t('supplierAccount.ordered'), value: (r) => formatMad(r.ordered), align: 'right' },
        { label: t('supplierAccount.received'), value: (r) => formatMad(r.received), align: 'right' },
        { label: t('supplierAccount.paid'), value: (r) => formatMad(r.paid), align: 'right' },
        { label: t('supplierAccount.remaining'), value: (r) => formatMad(r.remaining), align: 'right' },
      ],
      rows,
    });
  }

  const totals = data?.totals;

  return (
    <div className="space-y-0">
      <PageHeader
        mac
        title={t('supplierAccount.title')}
        subtitle={t('supplierAccount.subtitle')}
        actions={(
          <div className="mac-action-group">
            <MacActionBtn icon={Printer} tone="gray" title={t('common.print')} onClick={printList} />
          </div>
        )}
      />

      <div className="mac-kpi-grid mac-kpi-grid-4">
        <KpiCard title={t('supplierAccount.ordered')} value={compact(totals?.ordered || 0)} icon={Package} tone="violet" compact />
        <KpiCard title={t('supplierAccount.received')} value={compact(totals?.received || 0)} icon={Package} tone="emerald" compact />
        <KpiCard title={t('supplierAccount.paid')} value={compact(totals?.paid || 0)} icon={Wallet} tone="coral" compact />
        <KpiCard title={t('supplierAccount.remaining')} value={compact(totals?.remaining || 0)} icon={Banknote} tone="amber" compact />
      </div>

      <Card padding={false}>
        <div className="px-3 py-3">
          <MacSearch value={q} onChange={setQ} placeholder={t('common.search')} />
        </div>
        {error ? <p className="px-4 pb-4 text-[12px] text-gic-coral">{error}</p> : null}
        {!error && rows.length === 0 ? (
          <EmptyState title={t('supplierAccount.empty')} />
        ) : (
          <TableWrap mac>
            <thead>
              <tr>
                <Th mac>{t('fields.supplier')}</Th>
                <Th mac>{t('supplierAccount.phone')}</Th>
                <Th mac className="text-right">{t('supplierAccount.ordered')}</Th>
                <Th mac className="text-right">{t('supplierAccount.received')}</Th>
                <Th mac className="text-right">{t('supplierAccount.paid')}</Th>
                <Th mac className="text-right">{t('supplierAccount.remaining')}</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="cursor-pointer" onClick={() => navigate(`/fournisseurs/${row.id}`, { state: { tab: 'compte' } })}>
                  <Td mac>
                    <span className="font-medium">{row.companyName}</span>
                    <span className="block text-[11px] mac-table-muted">{row.reference}</span>
                  </Td>
                  <Td mac>{row.phone1 ? <a href={`tel:${row.phone1}`} className="text-[#007aff]" onClick={(e) => e.stopPropagation()}>{row.phone1}</a> : '—'}</Td>
                  <Td mac className="text-right">{formatMad(row.ordered)}</Td>
                  <Td mac className="text-right text-gic-emerald">{formatMad(row.received)}</Td>
                  <Td mac className="text-right">{formatMad(row.paid)}</Td>
                  <Td mac className={`text-right ${row.remaining > 0 ? 'text-gic-coral font-medium' : ''}`}>{formatMad(row.remaining)}</Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}
