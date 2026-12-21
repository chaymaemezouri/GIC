import { useCallback, useEffect, useState } from 'react';
import { Eye, Printer } from 'lucide-react';
import { api, formatDateTime, type PaginatedResponse } from '../lib/api';
import { auditEntityLabel } from '../lib/auditDisplay';
import { appAlert } from '../lib/dialog';
import { openRecordedPrint } from '../lib/reprintPrint';
import { useI18n } from '../i18n/I18nContext';
import {
  EmptyState, MacActionBtn, MacSearch, PageHeader, Pagination, TableWrap, Td, Th,
} from '../components/ui';

type PrintLog = {
  id: string;
  entity: string;
  entityId?: string | null;
  details?: string | null;
  createdAt: string;
  user?: { firstName?: string | null; lastName?: string | null; email?: string | null } | null;
};

const PAGE_SIZE = 25;

function accountName(user?: PrintLog['user']) {
  const name = `${user?.firstName || ''} ${user?.lastName || ''}`.trim();
  return name || user?.email || '—';
}

export default function ImpressionsPage() {
  const { t } = useI18n();
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaginatedResponse<PrintLog> | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');

  const load = useCallback(async (pageNum: number, query: string) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ page: String(pageNum), limit: String(PAGE_SIZE) });
      if (query.trim()) qs.set('q', query.trim());
      const res = await api<PaginatedResponse<PrintLog>>(`/prints?${qs}`);
      setData(res);
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load(page, q);
  }, [load, page, q]);

  useEffect(() => {
    const onPrinted = () => { void load(page, q); };
    window.addEventListener('gic-print-recorded', onPrinted);
    return () => window.removeEventListener('gic-print-recorded', onPrinted);
  }, [load, page, q]);

  async function openPrint(row: PrintLog, mode: 'view' | 'print') {
    const preview = window.open('', '_blank');
    preview?.document.write('<p style="font:13px Segoe UI,sans-serif;padding:24px">Préparation du document…</p>');
    setBusyId(row.id);
    try {
      await openRecordedPrint(row.id, row.entity, row.entityId, row.details, mode, preview);
    } catch (err) {
      preview?.close();
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusyId('');
    }
  }

  const rows = data?.items || [];

  return (
    <div className="space-y-4">
      <PageHeader
        mac
        title={t('msg.printHistory')}
        subtitle={t('msg.printHistoryHint')}
        actions={(
          <MacSearch
            value={draft}
            onChange={setDraft}
            onSubmit={() => { setQ(draft); setPage(1); }}
            placeholder={t('common.search')}
          />
        )}
      />
      {loading && !rows.length ? (
        <p className="text-[12px] text-gic-muted">{t('common.loading')}</p>
      ) : rows.length === 0 ? (
        <EmptyState title={t('msg.printHistoryEmpty')} />
      ) : (
        <TableWrap mac>
          <thead>
            <tr>
              <Th mac>{t('columns.date')}</Th>
              <Th mac>{t('msg.printAccount')}</Th>
              <Th mac>{t('columns.details')}</Th>
              <Th mac>{t('columns.entity')}</Th>
              <Th mac className="text-right">{t('common.actions')}</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
                <tr key={row.id}>
                  <Td mac className="text-[11px] whitespace-nowrap">{formatDateTime(row.createdAt)}</Td>
                  <Td mac className="text-[11px]">
                    <div>{accountName(row.user)}</div>
                    {row.user?.email && accountName(row.user) !== row.user.email && (
                      <div className="text-gic-muted">{row.user.email}</div>
                    )}
                  </Td>
                  <Td mac className="text-[11px]">{row.details || '—'}</Td>
                  <Td mac className="text-[11px] text-gic-muted">{auditEntityLabel(row.entity)}</Td>
                  <Td mac className="text-right">
                    <span className="inline-flex justify-end gap-1">
                      <MacActionBtn
                        icon={Eye}
                        tone="blue"
                        title={t('msg.printView')}
                        disabled={busyId === row.id}
                        onClick={() => { void openPrint(row, 'view'); }}
                      />
                      <MacActionBtn
                        icon={Printer}
                        tone="gray"
                        title={t('msg.printReprint')}
                        disabled={busyId === row.id}
                        onClick={() => { void openPrint(row, 'print'); }}
                      />
                    </span>
                  </Td>
                </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
      {!!data && data.pages > 1 && (
        <Pagination mac page={page} pages={data.pages} total={data.total} limit={data.limit} onPage={setPage} />
      )}
    </div>
  );
}
