import { useEffect } from 'react';
import { Printer } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { formatDateTime } from '../lib/api';
import type { PrintTarget } from '../lib/printLog';
import { TableWrap, Td, Th } from './ui';

type PrintRow = {
  id: string;
  action?: string;
  createdAt?: string;
  details?: string | null;
  user?: { firstName?: string | null; lastName?: string | null; email?: string | null } | null;
};

export function isPrintLog(row: { action?: string }) {
  return row.action === 'impression';
}

export function PrintHistory({
  rows,
  entity,
  entityId,
  onRefresh,
}: {
  rows: PrintRow[];
  entity: string;
  entityId?: string;
  onRefresh?: () => void;
}) {
  const { t } = useI18n();
  const prints = rows.filter(isPrintLog);

  useEffect(() => {
    if (!onRefresh || !entityId) return;
    const onPrinted = (event: Event) => {
      const targets = (event as CustomEvent<{ targets?: PrintTarget[] }>).detail?.targets || [];
      if (targets.some((target) => target.entity === entity && target.id === entityId)) onRefresh();
    };
    window.addEventListener('gic-print-recorded', onPrinted);
    return () => window.removeEventListener('gic-print-recorded', onPrinted);
  }, [entity, entityId, onRefresh]);

  return (
    <div className="mb-4">
      <h2 className="text-sm font-semibold flex items-center gap-2 mb-3">
        <Printer size={16} /> {t('msg.printHistory')}
      </h2>
      {prints.length === 0 ? (
        <p className="text-[12px] text-gic-muted py-2">{t('msg.printHistoryEmpty')}</p>
      ) : (
        <TableWrap mac>
          <thead>
            <tr>
              <Th mac>{t('columns.date')}</Th>
              <Th mac>{t('columns.user')}</Th>
              <Th mac>{t('msg.printAccount')}</Th>
              <Th mac>{t('columns.details')}</Th>
            </tr>
          </thead>
          <tbody>
            {prints.map((row) => (
              <tr key={row.id}>
                <Td mac className="text-[11px]">{row.createdAt ? formatDateTime(row.createdAt) : '—'}</Td>
                <Td mac className="text-[11px]">{row.user ? `${row.user.firstName || ''} ${row.user.lastName || ''}`.trim() || '—' : '—'}</Td>
                <Td mac className="text-[11px] text-gic-muted">{row.user?.email || '—'}</Td>
                <Td mac className="text-[11px] text-gic-muted">{row.details || '—'}</Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
    </div>
  );
}
