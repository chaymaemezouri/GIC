import { printFieldGrid, printTable } from '../lib/printBlocks';
import { requestPrintChoice } from '../components/PrintChoiceModal';
import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Printer, ExternalLink, Wallet, Clock, Users, HardHat, Pencil, Trash2 } from 'lucide-react';
import { api, formatDate, formatMad } from '../lib/api';
import { appAlert, appConfirm } from '../lib/dialog';
import {
  Btn, Card, Input, KpiCard, MacActionBtn, MacDateInput, Modal, Select, StatusPill, TableWrap, Td, Textarea, Th,
  PageBackLink,
} from '../components/ui';
import { useI18n } from '../i18n/I18nContext';
import { workforceDetailPathForCategory } from '../lib/workforceScope';
function monthStartISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

type SalaryPayment = {
  id: string | null;
  recordId: string;
  amount: number;
  paidAt?: string | null;
  paymentMode?: string | null;
  remark?: string | null;
  legacy?: boolean;
};

function localDateValue(value: string) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatMadCompact(n: number | null | undefined) {
  const v = Number(n || 0);
  if (v >= 1_000_000) {
    return `${(v / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} M MAD`;
  }
  if (v >= 10_000) {
    return `${Math.round(v / 1_000).toLocaleString('fr-FR')} k MAD`;
  }
  return formatMad(v);
}

export default function SalaireDetailPage() {
  const { t } = useI18n();
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const dateFrom = searchParams.get('dateFrom') || monthStartISO();
  const dateTo = searchParams.get('dateTo') || todayISO();

  const [detail, setDetail] = useState<any>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [payments, setPayments] = useState<SalaryPayment[]>([]);
  const [editPay, setEditPay] = useState<SalaryPayment | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editMode, setEditMode] = useState('especes');
  const [editRemark, setEditRemark] = useState('');
  const [editBusy, setEditBusy] = useState(false);

  function paymentPeriod() {
    const d = new Date(`${dateFrom}T12:00:00`);
    return { periodYear: d.getFullYear(), periodMonth: d.getMonth() + 1 };
  }

  async function loadPayments() {
    if (!id) return;
    const { periodYear, periodMonth } = paymentPeriod();
    const qs = new URLSearchParams({
      periodYear: String(periodYear),
      periodMonth: String(periodMonth),
    });
    if (dateFrom) qs.set('dateFrom', dateFrom);
    if (dateTo) qs.set('dateTo', dateTo);
    const res = await api<{ items: SalaryPayment[] }>(`/chantiers/salaries/${id}/payments?${qs}`);
    setPayments(res.items || []);
  }

  function load() {
    if (!id) return;
    setLoading(true);
    setError('');
    const qs = new URLSearchParams();
    if (dateFrom) qs.set('dateFrom', dateFrom);
    if (dateTo) qs.set('dateTo', dateTo);
    api(`/chantiers/salaries/${id}?${qs}`)
      .then(setDetail)
      .catch((err) => setError(err instanceof Error ? err.message : t('common.error')))
      .finally(() => setLoading(false));
    loadPayments().catch(() => setPayments([]));
  }

  useEffect(() => {
    load();
  }, [id, dateFrom, dateTo]);

  function openEditPayment(payment: SalaryPayment) {
    setEditPay(payment);
    setEditAmount(String(payment.amount));
    setEditDate(payment.paidAt ? localDateValue(payment.paidAt) : '');
    setEditMode(payment.paymentMode || 'especes');
    setEditRemark(payment.remark || '');
  }

  async function saveEditedPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!editPay) return;
    const amount = Number(editAmount);
    if (!Number.isFinite(amount) || amount <= 0) return;
    if (!editDate) {
      await appAlert('La date du paiement est obligatoire');
      return;
    }
    setEditBusy(true);
    try {
      const body = JSON.stringify({
        amount,
        paidAt: editDate,
        paymentMode: editMode,
        remark: editRemark.trim() || null,
      });
      if (editPay.id) {
        await api(`/chantiers/salaries/payments/${editPay.id}`, { method: 'PUT', body });
      } else {
        await api(`/chantiers/salaries/records/${editPay.recordId}`, { method: 'PUT', body });
      }
      setEditPay(null);
      await loadPayments();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('msg.paymentError'));
    } finally {
      setEditBusy(false);
    }
  }

  async function deletePayment(payment: SalaryPayment) {
    if (!(await appConfirm(t('siteOps.payDeleteEvent'), { danger: true, title: t('actions.deletePayment') }))) return;
    setEditBusy(true);
    try {
      if (payment.id) {
        await api(`/chantiers/salaries/payments/${payment.id}`, { method: 'DELETE' });
      } else {
        await api(`/chantiers/salaries/records/${payment.recordId}`, { method: 'DELETE' });
      }
      await loadPayments();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setEditBusy(false);
    }
  }

  function printFiche() {
    if (!detail) return;
    const worker = detail.worker;
    const s = detail.salary;
    const pointages = detail.pointages || [];
    requestPrintChoice({
      title: `Salaire — ${worker.firstName} ${worker.lastName}`,
      targets: worker.id ? [{ entity: 'Workforce', id: worker.id }] : undefined,
      sections: [
        {
          id: 'infos',
          label: t('tabs.informations'),
          hint: t('msg.printAllFields'),
          html: printFieldGrid([
            [t('columns.name'), `${worker.firstName} ${worker.lastName}`],
            [t('listPrint.period'), `${dateFrom} → ${dateTo}`],
            [t('fields.daysCount'), s.totalDays.toFixed(2)],
            [t('fields.dailySalaryShort'), formatMad(s.dailySalary)],
            [t('fields.bonusesAdvances'), `${formatMad(s.bonuses)} / ${formatMad(s.advances)}`],
            [t('columns.netDue'), formatMad(s.net)],
          ]),
        },
        {
          id: 'pointages',
          label: t('nav.attendance'),
          hint: t('msg.printLines', { count: pointages.length }),
          html: printTable(
            [t('columns.date'), t('nav.sites'), t('fields.daysCount'), t('fields.advance'), t('columns.bonus')],
            pointages.map((p: { date: string; chantier?: { name: string }; totalDay: number; advance: number; bonus: number }) => [
              formatDate(p.date), p.chantier?.name, p.totalDay, formatMad(p.advance), formatMad(p.bonus),
            ]),
            t('msg.noData'),
          ),
        },
      ],
    });
  }

  if (loading && !detail) {
    return <p className="text-[12px] text-gic-muted p-6 text-center">{t('msg.loadingSalary')}</p>;
  }

  if (error && !detail) {
    return (
      <Card className="border-gic-coral/40">
        <p className="text-[12px] text-gic-coral">{error}</p>
        <PageBackLink fallbackTo="/salaires?type=main_oeuvre" className="mt-2" />
      </Card>
    );
  }

  if (!detail) return null;

  const worker = detail.worker;
  const s = detail.salary;

  return (
    <div className="space-y-0">
      <div className="mac-detail-hero">
        <PageBackLink fallbackTo="/salaires?type=main_oeuvre" />
        <div className="mac-detail-hero-main">
          <div className="mac-detail-photo">
            <div className="mac-detail-photo-fallback">
              <Wallet size={22} strokeWidth={1.75} />
            </div>
          </div>
          <div className="min-w-0">
            <p className="mac-detail-eyebrow">{t('detail.internalSalary')}</p>
            <h1 className="mac-detail-name truncate">{worker.firstName} {worker.lastName}</h1>
            <p className="mac-detail-meta">
              {worker.category || '—'}
              <span className="text-[#c7c7cc]"> · </span>
              {formatMad(s.dailySalary)}/jour
            </p>
            <div className="flex flex-wrap gap-1.5 mt-2.5">
              <span className="mac-chip mac-chip-violet font-semibold">{t('msg.netPrefix', { amount: formatMad(s.net) })}</span>
              {worker.isActive ? (
                <StatusPill status="actif" quiet />
              ) : (
                <StatusPill status="inactif" quiet />
              )}
              {worker.declared && <span className="mac-chip mac-chip-blue">{t('fields.declaredCnss')}</span>}
            </div>
            <p className="text-[10px] text-gic-muted mt-2">
              {t('msg.periodRange', { from: dateFrom, to: dateTo })}
            </p>
            {s.coverageReview === 'manual' && (
              <p className="text-[12px] text-gic-coral mt-2">{t('msg.legacyCoverageWarning')}</p>
            )}
          </div>
        </div>
        <div className="mac-page-actions">
          <div className="mac-action-group ml-0.5">
            <MacActionBtn icon={Printer} tone="gray" title={t('actions.printSheet')} onClick={printFiche} />
          </div>
          <Link to={workforceDetailPathForCategory(worker.category, worker.id)}>
            <Btn variant="secondary" icon={Users}>{t('actions.workerFiche')}</Btn>
          </Link>
                 </div>
      </div>

      <div className="mac-kpi-grid mac-kpi-grid-4">
        <KpiCard title={t('fields.daysCount')} value={s.totalDays.toFixed(2)} icon={Clock} tone="amber" delta={t('msg.attendanceDelta', { count: s.pointageCount })} deltaTone="muted" />
        <KpiCard title={t('fields.bonusesAdvances')} value={`+${formatMadCompact(s.bonuses)}`} icon={Wallet} tone="violet" compact delta={`−${formatMadCompact(s.advances)}`} deltaTone="muted" />
        <KpiCard title={t('columns.netDue')} value={formatMadCompact(s.net)} icon={Wallet} tone="coral" compact />
      </div>

      <Card>
        <div className="mac-section-card !shadow-none !border-0 !p-0">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <HardHat size={16} />
              {t('detail.validatedAttendance', { count: detail.pointages?.length || 0 })}
            </h2>
            <Link to="/pointage"><Btn variant="secondary" size="sm" icon={Clock}>{t('tabs.attendance')}</Btn></Link>
          </div>

          {(detail.pointages || []).length === 0 ? (
            <p className="text-[12px] text-gic-muted py-6 text-center">{t('msg.emptyValidatedAttendance')}</p>
          ) : (
            <TableWrap mac>
              <thead>
                <tr>
                  <Th mac>{t('columns.date')}</Th>
                  <Th mac>{t('columns.chantier')}</Th>
                  <Th mac>{t('columns.totalDays')}</Th>
                  <Th mac>{t('columns.advance')}</Th>
                  <Th mac>{t('columns.bonus')}</Th>
                </tr>
              </thead>
              <tbody>
                {detail.pointages.map((p: {
                  id: string;
                  date: string;
                  totalDay: number;
                  advance: number;
                  bonus: number;
                  chantier?: { id: string; name: string };
                }) => (
                  <tr key={p.id}>
                    <Td mac className="text-[11px]">{formatDate(p.date)}</Td>
                    <Td mac>
                      {p.chantier?.id ? (
                        <Link to={`/chantiers/${p.chantier.id}`} className="text-[#007aff] hover:opacity-70 inline-flex items-center gap-1">
                          {p.chantier.name}
                          <ExternalLink size={10} />
                        </Link>
                      ) : (
                        '—'
                      )}
                    </Td>
                    <Td mac>{p.totalDay.toFixed(2)}</Td>
                    <Td mac className="text-gic-coral">{formatMad(p.advance)}</Td>
                    <Td mac className="text-gic-emerald">{formatMad(p.bonus)}</Td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
        </div>
      </Card>

      <Card>
        <div className="mac-section-card !shadow-none !border-0 !p-0">
          <h2 className="text-sm font-semibold mb-3">{t('detail.paymentHistory')}</h2>
          {payments.length === 0 ? (
            <p className="text-[12px] text-gic-muted py-6 text-center">{t('msg.noAdvanceYet')}</p>
          ) : (
            <ul className="space-y-2">
              {payments.map((payment) => (
                <li key={payment.id || payment.recordId} className="flex items-center justify-between gap-2 rounded-lg border border-gic-border px-3 py-2">
                  <div>
                    <p className="text-[12px] font-medium">{formatMad(payment.amount)}</p>
                    <p className="text-[11px] text-gic-muted">
                      {payment.paidAt ? formatDate(payment.paidAt) : '—'}
                      {payment.paymentMode ? ` · ${payment.paymentMode}` : ''}
                    </p>
                  </div>
                  <div className="mac-actions">
                    <MacActionBtn icon={Pencil} tone="blue" title={t('actions.editPayment')} onClick={() => openEditPayment(payment)} />
                    <MacActionBtn icon={Trash2} tone="red" title={t('actions.deletePayment')} onClick={() => void deletePayment(payment)} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      <Modal
        open={!!editPay}
        title={t('actions.editPayment')}
        onClose={() => setEditPay(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setEditPay(null)}>{t('common.cancel')}</Btn>
            <Btn form="edit-salary-detail-payment" type="submit" disabled={editBusy}>{editBusy ? t('common.inProgress') : t('common.save')}</Btn>
          </>
        }
      >
        {editPay && (
          <form id="edit-salary-detail-payment" onSubmit={saveEditedPayment} className="space-y-3">
            <Input label={t('fields.amountMad')} type="number" min="0" step="0.01" value={editAmount} onChange={(e) => setEditAmount(e.target.value)} required />
            <div>
              <p className="mb-1 text-[11px] font-medium text-gic-muted">{t('fields.paymentDate')}</p>
              <MacDateInput value={editDate} onChange={setEditDate} placeholder={t('fields.paymentDate')} />
            </div>
            <Select label={t('fields.mode')} value={editMode} onChange={(e) => setEditMode(e.target.value)}>
              <option value="especes">{t('fields.modeCash')}</option>
              <option value="virement">{t('fields.modeTransfer')}</option>
              <option value="cheque">{t('fields.modeCheck')}</option>
              <option value="versement">{t('fields.modeVersement')}</option>
            </Select>
            <Textarea label={t('fields.remark')} value={editRemark} onChange={(e) => setEditRemark(e.target.value)} rows={2} />
          </form>
        )}
      </Modal>
    </div>
  );
}
