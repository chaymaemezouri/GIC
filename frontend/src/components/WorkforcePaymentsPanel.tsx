import { useEffect, useState } from 'react';
import { Banknote, Pencil, Trash2, Wallet } from 'lucide-react';
import { BankAccountField } from './BankAccountField';
import { api, formatDate, formatMad } from '../lib/api';
import { appAlert, appConfirm } from '../lib/dialog';
import { Btn, Input, KpiCard, MacActionBtn, MacDateInput, Modal, Select, Textarea } from './ui';
import { useI18n } from '../i18n/I18nContext';

type SalaryPayment = {
  id: string | null;
  recordId: string;
  amount: number;
  paidAt?: string | null;
  paymentMode?: string | null;
  remark?: string | null;
  legacy?: boolean;
};

type SalaryAdvance = {
  id: string;
  source: 'pointage' | 'adjustment';
  amount: number;
  date?: string | null;
  chantierName?: string | null;
  remark?: string | null;
};

type HistoryRow =
  | { key: string; kind: 'payment'; date: string; payment: SalaryPayment }
  | { key: string; kind: 'advance'; date: string; advance: SalaryAdvance };

type SalaryDue = {
  netDue: number;
  amountPaid: number;
  remaining: number;
  coverageReview?: 'manual' | null;
};

function monthStartISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function localDateValue(value: string) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function WorkforcePaymentsPanel({
  workforceId,
  workerName,
  onCount,
}: {
  workforceId: string;
  workerName: string;
  onCount?: (count: number) => void;
}) {
  const { t } = useI18n();
  const [dateFrom, setDateFrom] = useState(monthStartISO);
  const [dateTo, setDateTo] = useState(todayISO);
  const [due, setDue] = useState<SalaryDue | null>(null);
  const [payments, setPayments] = useState<SalaryPayment[]>([]);
  const [advances, setAdvances] = useState<SalaryAdvance[]>([]);
  const [loading, setLoading] = useState(true);
  const [payOpen, setPayOpen] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState('');
  const [payMode, setPayMode] = useState('especes');
  const [payAccount, setPayAccount] = useState('');
  const [payRemark, setPayRemark] = useState('');
  const [payError, setPayError] = useState('');
  const [payLoading, setPayLoading] = useState(false);
  const [editPay, setEditPay] = useState<SalaryPayment | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editMode, setEditMode] = useState('especes');
  const [editRemark, setEditRemark] = useState('');
  const [editBusy, setEditBusy] = useState(false);

  function modeLabel(mode?: string | null) {
    if (mode === 'virement') return t('fields.modeTransfer');
    if (mode === 'cheque') return t('fields.modeCheck');
    if (mode === 'versement') return t('fields.modeVersement');
    if (mode === 'especes') return t('fields.modeCash');
    return mode || '—';
  }

  async function loadDue() {
    const qs = new URLSearchParams();
    if (dateFrom) qs.set('dateFrom', dateFrom);
    if (dateTo) qs.set('dateTo', dateTo);
    const detail = await api<{ salary: SalaryDue }>(`/chantiers/salaries/${workforceId}?${qs}`);
    setDue({
      netDue: Number(detail.salary?.netDue || 0),
      amountPaid: Number(detail.salary?.amountPaid || 0),
      remaining: Number(detail.salary?.remaining || 0),
      coverageReview: detail.salary?.coverageReview || null,
    });
  }

  async function loadPayments() {
    const res = await api<{ items: SalaryPayment[]; advances?: SalaryAdvance[] }>(`/chantiers/salaries/${workforceId}/payments?all=1`);
    const items = [...(res.items || [])].sort((a, b) => String(b.paidAt || '').localeCompare(String(a.paidAt || '')));
    const advanceRows = res.advances || [];
    setPayments(items);
    setAdvances(advanceRows);
    onCount?.(items.length + advanceRows.length);
  }

  async function load() {
    setLoading(true);
    try {
      await Promise.all([loadDue(), loadPayments()]);
    } catch (err) {
      setDue(null);
      setPayments([]);
      setAdvances([]);
      onCount?.(0);
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [workforceId]);

  function openPay() {
    const remaining = due?.remaining || 0;
    setPayAmount(remaining > 0 ? String(remaining) : '');
    setPayDate('');
    setPayMode('especes');
    setPayAccount('');
    setPayRemark('');
    setPayError('');
    setPayOpen(true);
  }

  async function confirmPay(e: React.FormEvent) {
    e.preventDefault();
    const amount = Number(payAmount);
    if (!Number.isFinite(amount) || amount <= 0) return;
    if (!payDate) {
      setPayError(t('msg.paymentDateRequired'));
      return;
    }
    if (!payAccount) {
      setPayError(t('fields.selectBankAccount'));
      return;
    }
    setPayLoading(true);
    setPayError('');
    try {
      const d = new Date(`${dateFrom || monthStartISO()}T12:00:00`);
      await api(`/chantiers/salaries/${workforceId}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          periodYear: d.getFullYear(),
          periodMonth: d.getMonth() + 1,
          amount,
          paidAt: payDate,
          paymentMode: payMode,
          cashAccountId: payAccount,
          remark: payRemark.trim() || null,
          dateFrom,
          dateTo,
          clientRequestId: crypto.randomUUID(),
        }),
      });
      setPayOpen(false);
      await load();
    } catch (err) {
      setPayError(err instanceof Error ? err.message : t('msg.paymentError'));
    } finally {
      setPayLoading(false);
    }
  }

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
      await appAlert(t('msg.paymentDateRequired'));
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
      await load();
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
      await load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setEditBusy(false);
    }
  }

  const remaining = due?.remaining || 0;
  const history: HistoryRow[] = [
    ...payments.map((payment) => ({
      key: `p-${payment.id || payment.recordId}`,
      kind: 'payment' as const,
      date: String(payment.paidAt || ''),
      payment,
    })),
    ...advances.map((advance) => ({
      key: `a-${advance.source}-${advance.id}`,
      kind: 'advance' as const,
      date: String(advance.date || ''),
      advance,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));
  const sumAmounts = (rows: Array<{ amount: number }>) =>
    Math.round(rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0) * 100) / 100;
  const paymentsTotal = sumAmounts(payments);
  const advancesTotal = sumAmounts(advances);
  const historyTotal = Math.round((paymentsTotal + advancesTotal) * 100) / 100;

  return (
    <div className="mt-1 space-y-4">
      <div className="flex flex-wrap justify-between items-end gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <MacDateInput label={t('fields.from')} value={dateFrom} onChange={setDateFrom} />
          <MacDateInput label={t('fields.to')} value={dateTo} onChange={setDateTo} />
          <Btn variant="secondary" onClick={() => void load()}>{t('common.filter')}</Btn>
        </div>
        {remaining > 0 && (
          <Btn icon={Banknote} onClick={openPay}>{t('actions.addPayment')}</Btn>
        )}
      </div>

      {loading ? (
        <p className="text-[12px] text-gic-muted py-4">{t('common.loading')}</p>
      ) : (
        <>
          <div className="mac-kpi-grid mac-kpi-grid-4">
            <KpiCard title={t('columns.netDue')} value={formatMad(due?.netDue || 0)} icon={Wallet} tone="coral" compact />
            <KpiCard title={t('columns.paid')} value={formatMad(due?.amountPaid || 0)} icon={Wallet} tone="emerald" compact />
            <KpiCard title={t('columns.remaining')} value={formatMad(remaining)} icon={Wallet} tone="amber" compact />
          </div>
          {due?.coverageReview === 'manual' && (
            <p className="text-[12px] text-gic-coral">{t('msg.legacyCoverageWarning')}</p>
          )}

          <div>
            <h2 className="text-sm font-semibold mb-3">{t('detail.paymentHistory')}</h2>
            {history.length === 0 ? (
              <p className="text-[12px] text-gic-muted py-4">{t('msg.emptyWorkforcePayments')}</p>
            ) : (
              <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gic-border bg-black/[0.03] px-3 py-2">
                {advances.length > 0 && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-gic-muted">
                    <span>{t('tabs.payments')} : <span className="font-medium text-gic-ink">{formatMad(paymentsTotal)}</span></span>
                    <span>{t('columns.advances')} : <span className="font-medium text-gic-coral">{formatMad(advancesTotal)}</span></span>
                  </div>
                )}
                <p className="text-[13px] font-semibold text-gic-ink">{t('columns.total')} : {formatMad(historyTotal)}</p>
              </div>
              <ul className="space-y-2">
                {history.map((row) => (
                  <li key={row.key} className="flex items-center justify-between gap-2 rounded-lg border border-gic-border px-3 py-2">
                    {row.kind === 'advance' ? (
                      <div>
                        <p className="text-[12px] font-medium text-gic-coral">{formatMad(row.advance.amount)}</p>
                        <p className="text-[11px] text-gic-muted">
                          {row.advance.date ? formatDate(row.advance.date) : '—'}
                          {` · ${t('siteOps.payEventAdvance')}`}
                          {row.advance.chantierName ? ` · ${row.advance.chantierName}` : ''}
                          {row.advance.remark ? ` · ${row.advance.remark}` : ''}
                        </p>
                      </div>
                    ) : (
                      <>
                        <div>
                          <p className="text-[12px] font-medium">{formatMad(row.payment.amount)}</p>
                          <p className="text-[11px] text-gic-muted">
                            {row.payment.paidAt ? formatDate(row.payment.paidAt) : '—'}
                            {` · ${t('siteOps.payEventPayment')}`}
                            {` · ${modeLabel(row.payment.paymentMode)}`}
                            {row.payment.remark ? ` · ${row.payment.remark}` : ''}
                          </p>
                        </div>
                        <div className="mac-actions">
                          <MacActionBtn icon={Pencil} tone="blue" title={t('actions.editPayment')} onClick={() => openEditPayment(row.payment)} />
                          <MacActionBtn icon={Trash2} tone="red" title={t('actions.deletePayment')} onClick={() => void deletePayment(row.payment)} />
                        </div>
                      </>
                    )}
                  </li>
                ))}
              </ul>
              </>
            )}
          </div>
        </>
      )}

      <Modal
        open={payOpen}
        title={t('actions.addPayment')}
        onClose={() => { if (!payLoading) setPayOpen(false); }}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setPayOpen(false)} disabled={payLoading}>{t('common.cancel')}</Btn>
            <Btn form="worker-pay-form" type="submit" disabled={payLoading}>{payLoading ? t('common.inProgress') : t('actions.confirmPayment')}</Btn>
          </>
        }
      >
        <form id="worker-pay-form" onSubmit={confirmPay} className="space-y-3">
          <p className="text-[12px] text-gic-muted">
            {t('msg.netDuePerson', { name: workerName, amount: formatMad(due?.netDue || 0) })}
            {(due?.amountPaid || 0) > 0 && ` · ${t('msg.alreadyPaid', { amount: formatMad(due?.amountPaid || 0) })}`}
          </p>
          <BankAccountField value={payAccount} onChange={setPayAccount} />
          <Input label={t('fields.amountMad')} type="number" min="0" step="0.01" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} required />
          <div>
            <p className="mb-1 text-[11px] font-medium text-gic-muted">{t('fields.paymentDate')}</p>
            <MacDateInput value={payDate} onChange={setPayDate} placeholder={t('fields.paymentDate')} />
          </div>
          <Select label={t('fields.mode')} value={payMode} onChange={(e) => setPayMode(e.target.value)}>
            <option value="especes">{t('fields.modeCash')}</option>
            <option value="virement">{t('fields.modeTransfer')}</option>
            <option value="cheque">{t('fields.modeCheck')}</option>
            <option value="versement">{t('fields.modeVersement')}</option>
          </Select>
          <Textarea label={t('fields.remark')} value={payRemark} onChange={(e) => setPayRemark(e.target.value)} rows={2} />
          <p className="text-[11px] text-gic-muted">{t('msg.debitBalanceHint')}</p>
          {payError && <p className="text-[12px] text-gic-coral">{payError}</p>}
        </form>
      </Modal>

      <Modal
        open={!!editPay}
        title={t('actions.editPayment')}
        onClose={() => setEditPay(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setEditPay(null)}>{t('common.cancel')}</Btn>
            <Btn form="worker-edit-payment" type="submit" disabled={editBusy}>{editBusy ? t('common.inProgress') : t('common.save')}</Btn>
          </>
        }
      >
        {editPay && (
          <form id="worker-edit-payment" onSubmit={saveEditedPayment} className="space-y-3">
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
