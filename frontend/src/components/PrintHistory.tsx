import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Eye, Printer } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { formatDateTime } from '../lib/api';
import { auditEntityLink } from '../lib/auditDisplay';
import { appAlert } from '../lib/dialog';
import type { PrintTarget } from '../lib/printLog';
import { canReprintPrint, reprintRecorded } from '../lib/reprintPrint';
import { MacActionBtn, TableWrap, Td, Th } from './ui';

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
  const navigate = useNavigate();
  const [busyId, setBusyId] = useState('');
  const prints = rows.filter(isPrintLog);

  async function reprint(row: PrintRow) {
    if (!entityId) return;
    setBusyId(row.id);
    try {
      await reprintRecorded(entity, entityId, row.details);
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusyId('');
    }
  }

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
              <Th mac className="text-right">{t('common.actions')}</Th>
            </tr>
          </thead>
          <tbody>
            {prints.map((row) => {
              const link = auditEntityLink(entity, entityId);
              const reprintable = canReprintPrint(entity, entityId, row.details);
              return (
              <tr key={row.id}>
                <Td mac className="text-[11px]">{row.createdAt ? formatDateTime(row.createdAt) : '—'}</Td>
                <Td mac className="text-[11px]">{row.user ? `${row.user.firstName || ''} ${row.user.lastName || ''}`.trim() || '—' : '—'}</Td>
                <Td mac className="text-[11px] text-gic-muted">{row.user?.email || '—'}</Td>
                <Td mac className="text-[11px] text-gic-muted">{row.details || '—'}</Td>
                <Td mac className="text-right">
                  <span className="inline-flex justify-end gap-1">
                    {link && (
                      <MacActionBtn icon={Eye} tone="blue" title={t('msg.printView')} onClick={() => navigate(link)} />
                    )}
                    {reprintable && (
                      <MacActionBtn icon={Printer} tone="gray" title={t('msg.printReprint')} disabled={busyId === row.id} onClick={() => { void reprint(row); }} />
                    )}
                  </span>
                </Td>
              </tr>
              );
            })}
          </tbody>
        </TableWrap>
      )}
    </div>
  );
}
