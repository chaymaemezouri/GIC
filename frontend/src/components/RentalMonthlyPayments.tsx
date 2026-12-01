import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Pencil, Printer, Trash2 } from 'lucide-react';
import { api, formatDate, formatMad, uploadForm } from '../lib/api';
import { fileUrl } from '../lib/photoUrl';
import { displayPayerName, paymentModeLabel, requiresOperationNo } from '../lib/paymentMode';
import { placeFromProperty, printPaymentReceipt, printPaymentsReceipt } from '../lib/printPayment';
import { DocumentFileActions } from './DocumentScanner';
import { PaymentModeFields } from './PaymentModeFields';
import { Btn, Input, MacActionBtn, Modal } from './ui';
import { useI18n } from '../i18n/I18nContext';

export type MonthPayment = {
  id: string;
  amount: number;
  date: string;
  operationType?: string | null;
  receiptNo?: string;
  proofFile?: string | null;
  bank?: string | null;
  operationNo?: string | null;
  internalRef?: string | null;
  payerName?: string | null;
};

export type MonthSchedule = {
  id: string;
  dueDate: string;
  amount: number;
  label?: string | null;
  status: string;
  paidAmount?: number;
  paidAt?: string | null;
  payments?: MonthPayment[];
};

type Props = {
  rentalId: string;
  monthlyRent: number;
  startDate?: string | null;
  endDate?: string | null;
  schedules: MonthSchedule[];
  onReload: () => void;
  canEdit?: boolean;
  receipt?: {
    reference?: string;
    firstName?: string;
    lastName?: string;
    property?: {
      name?: string | null;
      reference?: string | null;
      project?: { name?: string | null } | null;
      floor?: { lot?: { bloc?: { tranche?: { project?: { name?: string | null } | null } | null } | null } | null } | null;
    } | null;
  };
};

function roundMad(n: number) {
  return Math.round(Number(n || 0) * 100) / 100;
}

function paidOf(s: MonthSchedule) {
  if (typeof s.paidAmount === 'number') return roundMad(s.paidAmount);
  if (s.payments?.length) return roundMad(s.payments.reduce((sum, p) => sum + Number(p.amount || 0), 0));
  return s.status === 'paid' ? roundMad(s.amount) : 0;
}

function resteOf(s: MonthSchedule) {
  return roundMad(Math.max(0, Number(s.amount || 0) - paidOf(s)));
}

function isOverdue(s: MonthSchedule) {
  if (s.status === 'paid' || resteOf(s) <= 0) return false;
  const due = new Date(s.dueDate);
  const now = new Date();
  return due.getFullYear() < now.getFullYear()
    || (due.getFullYear() === now.getFullYear() && due.getMonth() < now.getMonth());
}

export default function RentalMonthlyPayments({
  rentalId,
  monthlyRent,
  endDate,
  schedules,
  onReload,
  canEdit = true,
  receipt,
}: Props) {
  const { t, lang } = useI18n();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selected, setSelected] = useState<MonthSchedule | null>(null);
  const [advanceAmount, setAdvanceAmount] = useState('');
  const [payMode, setPayMode] = useState('especes');
  const [payAccount, setPayAccount] = useState('');
  const [payBank, setPayBank] = useState('');
  const [payOperationNo, setPayOperationNo] = useState('');
  const [payInternalRef, setPayInternalRef] = useState('');
  const [payPayerName, setPayPayerName] = useState('');
  const [payDate, setPayDate] = useState('');
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [editPayId, setEditPayId] = useState<string | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editMode, setEditMode] = useState('especes');
  const [editDate, setEditDate] = useState('');
  const [editOperationNo, setEditOperationNo] = useState('');
  const [editInternalRef, setEditInternalRef] = useState('');
  const [editMonth, setEditMonth] = useState<MonthSchedule | null>(null);
  const [monthForm, setMonthForm] = useState({ dueDate: '', amount: '' });
  const [error, setError] = useState('');

  const sorted = useMemo(
    () => [...schedules].sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime()),
    [schedules],
  );

  const selectedLive = selected ? sorted.find((row) => row.id === selected.id) || selected : null;
  const selectedPaid = selectedLive ? paidOf(selectedLive) : 0;
  const selectedReste = selectedLive ? resteOf(selectedLive) : 0;

  useEffect(() => {
    if (!selected?.id) return;
    const row = schedules.find((item) => item.id === selected.id);
    if (!row) return;
    const reste = resteOf(row);
    setAdvanceAmount(reste > 0 ? String(reste) : '');
  }, [selected?.id]);

  const paidCount = sorted.filter((s) => s.status === 'paid' || resteOf(s) <= 0).length;
  const pendingCount = sorted.length - paidCount;
  const overdueCount = sorted.filter(isOverdue).length;
  const unpaidTotal = sorted.reduce((a, s) => a + resteOf(s), 0);
  const paidTotal = sorted.reduce((a, s) => a + paidOf(s), 0);

  function monthTitle(dueDate: string) {
    const d = new Date(dueDate);
    const locale = lang === 'ar' ? 'ar-MA' : lang === 'en' ? 'en-GB' : 'fr-MA';
    const s = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(d);
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function previousUnpaid(s: MonthSchedule) {
    const idx = sorted.findIndex((row) => row.id === s.id);
    if (idx <= 0) return null;
    return sorted.slice(0, idx).find((row) => row.status !== 'paid' && resteOf(row) > 0) || null;
  }

  function laterOpen(s: MonthSchedule) {
    const idx = sorted.findIndex((row) => row.id === s.id);
    if (idx < 0) return null;
    return sorted.slice(idx + 1).find((row) => row.status === 'paid' || paidOf(row) > 0) || null;
  }

  function canPayMonth(s: MonthSchedule) {
    return !previousUnpaid(s);
  }

  function canCancelMonth(s: MonthSchedule) {
    return !laterOpen(s);
  }

  function openMonth(s: MonthSchedule) {
    if (!canEdit) return;
    const fullyPaid = s.status === 'paid' || resteOf(s) <= 0;
    if (!fullyPaid && !canPayMonth(s)) {
      const blocker = previousUnpaid(s);
      setError(t('rental.mustPayEarlierFirst', { month: blocker ? monthTitle(blocker.dueDate) : '' }));
      return;
    }
    setError('');
    setSelected(s);
    setPayMode('especes');
    setPayAccount('');
    setPayBank('');
    setPayOperationNo('');
    setPayInternalRef('');
    setPayPayerName('');
    setPayDate('');
    setAdvanceAmount(resteOf(s) > 0 ? String(resteOf(s)) : '');
  }

  async function postMonthPayment(scheduleId: string, amount: number) {
    if (requiresOperationNo(payMode) && !payOperationNo.trim()) {
      throw new Error(t('fields.operationNoRequired'));
    }
    if (!payAccount) throw new Error(t('fields.selectBankAccount'));
    if (!payDate) throw new Error('La date du paiement est obligatoire');
    const extras = {
      operationType: payMode,
      cashAccountId: payAccount,
      payerName: payPayerName || undefined,
      bank: payBank || undefined,
      operationNo: payOperationNo || undefined,
      internalRef: payInternalRef || undefined,
      date: payDate,
    };
    if (proofFile) {
      const fd = new FormData();
      fd.append('amount', String(amount));
      Object.entries(extras).forEach(([k, v]) => { if (v) fd.append(k, v); });
      fd.append('proof', proofFile);
      await uploadForm(`/transactions/schedules/${scheduleId}/advance`, fd);
      setProofFile(null);
      return;
    }
    await api(`/transactions/schedules/${scheduleId}/advance`, {
      method: 'POST',
      body: JSON.stringify({ amount, ...extras }),
    });
  }

  function readAdvanceAmount() {
    const amount = roundMad(Number(String(advanceAmount).replace(/\s/g, '').replace(',', '.')));
    if (!(amount > 0)) {
      setError('Montant invalide');
      return null;
    }
    if (amount > selectedReste + 0.01) {
      setError(`Le montant dépasse le reste à payer (${selectedReste.toLocaleString('fr-MA')} MAD)`);
      return null;
    }
    return amount;
  }

  async function addAdvance(e: FormEvent) {
    e.preventDefault();
    if (!selectedLive || busyId) return;
    if (!canPayMonth(selectedLive)) return;
    const amount = readAdvanceAmount();
    if (amount == null) return;
    setBusyId(selectedLive.id);
    setError('');
    try {
      await postMonthPayment(selectedLive.id, amount);
      const next = roundMad(selectedReste - amount);
      setAdvanceAmount(next > 0 ? String(next) : '');
      onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusyId(null);
    }
  }

  async function payRemaining() {
    if (!selectedLive || busyId || selectedReste <= 0) return;
    if (!canPayMonth(selectedLive)) return;
    const amount = readAdvanceAmount();
    if (amount == null) return;
    setBusyId(selectedLive.id);
    setError('');
    try {
      await postMonthPayment(selectedLive.id, amount);
      onReload();
      setSelected(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusyId(null);
    }
  }

  async function clearMonth() {
    if (!selectedLive || busyId) return;
    if (!canCancelMonth(selectedLive)) {
      const blocker = laterOpen(selectedLive);
      setError(t('rental.mustUnpayLaterFirst', { month: blocker ? monthTitle(blocker.dueDate) : '' }));
      return;
    }
    setBusyId(selectedLive.id);
    setError('');
    try {
      await api(`/transactions/schedules/${selectedLive.id}/toggle-paid`, {
        method: 'PUT',
        body: JSON.stringify({ cancel: true }),
      });
      onReload();
      setSelected(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusyId(null);
    }
  }

  function startEditPayment(pay: MonthPayment) {
    setEditPayId(pay.id);
    setEditAmount(String(pay.amount));
    setEditMode(pay.operationType || 'especes');
    setEditDate(String(pay.date || '').slice(0, 10));
    setEditOperationNo(pay.operationNo || '');
    setEditInternalRef(pay.internalRef || '');
    setError('');
  }

  function openEditMonth(month: MonthSchedule) {
    setMonthForm({ dueDate: String(month.dueDate || '').slice(0, 10), amount: String(month.amount ?? '') });
    setEditMonth(month);
    setError('');
  }

  async function saveMonth(e: FormEvent) {
    e.preventDefault();
    if (!editMonth) return;
    try {
      await api(`/transactions/schedules/${editMonth.id}`, { method: 'PUT', body: JSON.stringify(monthForm) });
      setEditMonth(null);
      onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function saveEditPayment(e: FormEvent) {
    e.preventDefault();
    if (!selectedLive || !editPayId || busyId) return;
    if (!canCancelMonth(selectedLive)) {
      const blocker = laterOpen(selectedLive);
      setError(t('rental.mustUnpayLaterFirst', { month: blocker ? monthTitle(blocker.dueDate) : '' }));
      return;
    }
    const current = (selectedLive.payments || []).find((p) => p.id === editPayId);
    if (!current) return;
    const amount = roundMad(Number(editAmount));
    const max = roundMad(Number(current.amount) + selectedReste);
    if (!(amount > 0) || amount > max + 0.01) {
      setError(`${t('rental.remaining')}: ${formatMad(max)}`);
      return;
    }
    if (!editDate) {
      setError('La date du paiement est obligatoire');
      return;
    }
    setBusyId(selectedLive.id);
    setError('');
    try {
      await api(`/transactions/payments/${editPayId}`, {
        method: 'PUT',
        body: JSON.stringify({
          amount,
          operationType: editMode,
          date: editDate,
          operationNo: editOperationNo,
          internalRef: editInternalRef,
        }),
      });
      setEditPayId(null);
      onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusyId(null);
    }
  }

  async function removePayment(payId: string) {
    if (!selectedLive || busyId) return;
    if (!canCancelMonth(selectedLive)) {
      const blocker = laterOpen(selectedLive);
      setError(t('rental.mustUnpayLaterFirst', { month: blocker ? monthTitle(blocker.dueDate) : '' }));
      return;
    }
    setBusyId(selectedLive.id);
    setError('');
    try {
      await api(`/transactions/schedules/${selectedLive.id}/payments/${payId}`, { method: 'DELETE' });
      onReload();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusyId(null);
    }
  }

  const current = sorted.find((s) => s.status !== 'paid' && resteOf(s) > 0) || null;
  const paidMonths = sorted.filter((s) => s.id !== current?.id && (s.status === 'paid' || resteOf(s) <= 0));

  function printMonthReceipt(month: MonthSchedule, pay: MonthPayment) {
    return printPaymentReceipt({
      id: pay.id,
      receiptNo: pay.receiptNo,
      date: pay.date,
      amount: pay.amount,
      operationType: pay.operationType,
      bank: pay.bank,
      operationNo: pay.operationNo,
      internalRef: pay.internalRef,
      payerName: displayPayerName(pay.payerName) === '—' ? '' : displayPayerName(pay.payerName),
      nature: month.label || monthTitle(month.dueDate),
      scheduleLabel: month.label || monthTitle(month.dueDate),
      ...placeFromProperty(receipt?.property),
      rental: {
        id: rentalId,
        reference: receipt?.reference,
        client: { firstName: receipt?.firstName || '', lastName: receipt?.lastName || '' },
        property: receipt?.property,
      },
    });
  }

  function payMonthAdvance(s: MonthSchedule) {
    openMonth(s);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[14px] font-semibold text-gic-ink tracking-tight">{t('rental.trackingTitle')}</h2>
          <p className="text-[12px] text-gic-muted mt-0.5">
            {t('rental.trackingHint')}
            {endDate ? '' : ` ${t('rental.trackingHintOpenEnded')}`}
          </p>
        </div>
      </div>

      {error && <p className="text-[12px] text-gic-coral">{error}</p>}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="rounded-xl border border-gic-border bg-white px-3 py-2.5">
          <p className="text-[10px] uppercase text-gic-muted tracking-wide">{t('rental.paidPlural')}</p>
          <p className="text-[15px] font-semibold text-gic-emerald">{paidCount}</p>
          <p className="text-[11px] text-gic-muted">{formatMad(paidTotal)}</p>
        </div>
        <div className="rounded-xl border border-gic-border bg-white px-3 py-2.5">
          <p className="text-[10px] uppercase text-gic-muted tracking-wide">{t('rental.toPay')}</p>
          <p className="text-[15px] font-semibold text-gic-coral">{pendingCount}</p>
          <p className="text-[11px] text-gic-muted">{formatMad(unpaidTotal)}</p>
        </div>
        <div className="rounded-xl border border-gic-border bg-white px-3 py-2.5">
          <p className="text-[10px] uppercase text-gic-muted tracking-wide">{t('rental.overdue')}</p>
          <p className="text-[15px] font-semibold text-gic-coral">{overdueCount}</p>
        </div>
        <div className="rounded-xl border border-gic-border bg-white px-3 py-2.5">
          <p className="text-[10px] uppercase text-gic-muted tracking-wide">{t('rental.monthlyAmount')}</p>
          <p className="text-[15px] font-semibold text-gic-ink">{formatMad(monthlyRent)}</p>
        </div>
      </div>

      {!sorted.length ? (
        <div className="rounded-xl border border-dashed border-gic-border py-10 text-center">
          <p className="text-[12px] text-gic-muted">{t('rental.noMonths')}</p>
        </div>
      ) : (
        <ul className="divide-y divide-black/[0.06] rounded-xl border border-gic-border bg-white">
          {sorted.map((month) => {
            const paid = paidOf(month);
            const reste = resteOf(month);
            return (
              <li key={month.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="text-[14px] font-semibold text-gic-ink">{monthTitle(month.dueDate)}</p>
                  <p className="text-[12px] text-gic-muted mt-0.5">
                    {t('rental.monthlyAmount')} {formatMad(month.amount)}
                    {' · '}
                    {t('rental.paid')} {formatMad(paid)}
                    {' · '}
                    {t('rental.remaining')} {formatMad(reste)}
                    {isOverdue(month) ? ` · ${t('rental.overdueShort')}` : ''}
                  </p>
                </div>
                {canEdit && (
                  <div className="flex flex-wrap gap-2">
                    {reste > 0 && (
                      <Btn onClick={() => payMonthAdvance(month)} disabled={busyId === month.id}>
                        {t('rental.monthAdvance')}
                      </Btn>
                    )}
                    <Btn variant="secondary" icon={Pencil} onClick={() => openEditMonth(month)}>
                      {t('fields.editInstallment')}
                    </Btn>
                    <Btn variant="secondary" onClick={() => openMonth(month)}>
                      {t('rental.openMonthDetail')}
                    </Btn>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="rounded-xl border border-gic-border bg-white px-4 py-4">
        <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
          <div>
            <p className="text-[13px] font-semibold text-gic-ink">{t('rental.paidReceipts')}</p>
            <p className="text-[11px] text-gic-muted mt-0.5">{t('rental.paidReceiptsHint')}</p>
          </div>
          {paidMonths.some((month) => (month.payments || []).some((pay) => pay.receiptNo)) && (
            <Btn
              variant="secondary"
              icon={Printer}
              onClick={() => printPaymentsReceipt({
                clientName: `${receipt?.firstName || ''} ${receipt?.lastName || ''}`.trim(),
                reference: receipt?.reference,
                targets: [{ entity: 'Rental', id: rentalId }],
                ...placeFromProperty(receipt?.property),
                lines: paidMonths.flatMap((month) =>
                  (month.payments || []).filter((pay) => pay.receiptNo).map((pay) => ({
                    receiptNo: pay.receiptNo,
                    date: pay.date,
                    amount: pay.amount,
                    operationType: pay.operationType,
                    operationNo: pay.operationNo,
                    internalRef: pay.internalRef,
                    payerName: pay.payerName,
                    nature: month.label || monthTitle(month.dueDate),
                    ref: receipt?.reference,
                    ...placeFromProperty(receipt?.property),
                    type: 'location',
                  })),
                ),
              })}
            >
              {t('actions.printAllReceipts')}
            </Btn>
          )}
        </div>
        {paidMonths.length === 0 ? (
          <p className="text-[12px] text-gic-muted">{t('rental.noPaidReceipts')}</p>
        ) : (
          <ul className="divide-y divide-black/[0.06]">
            {paidMonths.map((month) => {
              const receipts = (month.payments || []).filter((pay) => pay.receiptNo);
              return (
                <li key={month.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div>
                    <p className="text-[13px] font-medium text-gic-ink">{month.label || monthTitle(month.dueDate)}</p>
                    <p className="text-[11px] text-gic-muted">
                      {formatMad(month.amount)}
                      {receipts.length === 0 ? '' : ` · ${receipts.map((pay) => pay.receiptNo).join(', ')}`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {(month.payments || []).filter((pay) => pay.proofFile).map((pay) => (
                      <a key={`proof-${pay.id}`} href={fileUrl(pay.proofFile || '')} className="text-[11px] text-[#007aff] hover:opacity-70">
                        {t('common.view')}
                      </a>
                    ))}
                    {receipts.map((pay) => (
                      <MacActionBtn
                        key={pay.id}
                        icon={Printer}
                        tone="gray"
                        title={t('actions.printReceipt')}
                        onClick={() => printMonthReceipt(month, pay)}
                      />
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <Modal
        open={!!selectedLive}
        title={selectedLive ? monthTitle(selectedLive.dueDate) : ''}
        onClose={() => setSelected(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setSelected(null)}>{t('common.close')}</Btn>
            {selectedLive && canEdit && (selectedLive.status === 'paid' || paidOf(selectedLive) > 0) && canCancelMonth(selectedLive) && (
              <Btn variant="secondary" onClick={clearMonth} disabled={!!busyId}>{t('rental.clearMonthPayments')}</Btn>
            )}
            {selectedLive && canEdit && selectedReste > 0 && canPayMonth(selectedLive) && (
              <Btn onClick={payRemaining} disabled={!!busyId}>{t('rental.payRemaining')}</Btn>
            )}
          </>
        }
      >
        {selectedLive && (
          <div className="space-y-4">
            {error && <p className="text-[12px] text-gic-coral">{error}</p>}
            <div className="grid grid-cols-3 gap-2">
              <div className="rounded-lg border border-gic-border px-3 py-2">
                <p className="text-[10px] uppercase text-gic-muted">{t('rental.monthlyAmount')}</p>
                <p className="text-[13px] font-semibold">{formatMad(selectedLive.amount)}</p>
              </div>
              <div className="rounded-lg border border-gic-border px-3 py-2">
                <p className="text-[10px] uppercase text-gic-muted">{t('rental.paid')}</p>
                <p className="text-[13px] font-semibold text-gic-emerald">{formatMad(selectedPaid)}</p>
              </div>
              <div className="rounded-lg border border-gic-border px-3 py-2">
                <p className="text-[10px] uppercase text-gic-muted">{t('rental.remaining')}</p>
                <p className="text-[13px] font-semibold text-gic-coral">{formatMad(selectedReste)}</p>
              </div>
            </div>

            <div>
              <p className="text-[12px] font-semibold text-gic-ink mb-2">{t('rental.monthHistory')}</p>
              {(selectedLive.payments || []).length === 0 ? (
                <p className="text-[12px] text-gic-muted">{t('rental.noAdvanceYet')}</p>
              ) : (
                <ul className="space-y-1.5 text-[12px]">
                  {(selectedLive.payments || []).map((pay) => (
                    <li key={pay.id} className="border-b border-black/[0.04] pb-1.5 last:border-0">
                      {editPayId === pay.id ? (
                        <form onSubmit={saveEditPayment} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] items-end">
                          <Input
                            label={t('rental.advanceAmount')}
                            type="number"
                            min="0.01"
                            step="0.01"
                            max={roundMad(Number(pay.amount) + selectedReste)}
                            value={editAmount}
                            onChange={(e) => setEditAmount(e.target.value)}
                            required
                          />
                          <Input label={`${t('fields.paymentDate')} *`} type="date" required value={editDate} onChange={(e) => setEditDate(e.target.value)} />
                          <Input label={t('fields.operationNo')} value={editOperationNo} onChange={(e) => setEditOperationNo(e.target.value)} />
                          <Input label={t('fields.internalRef')} value={editInternalRef} onChange={(e) => setEditInternalRef(e.target.value)} />
                          <PaymentModeFields
                            values={{ operationType: editMode }}
                            showInternalRef={false}
                            onChange={(patch) => {
                              if (patch.operationType != null) setEditMode(patch.operationType);
                            }}
                          />
                          <div className="flex gap-1 pb-0.5">
                            <Btn type="submit" disabled={!!busyId}>{t('common.save')}</Btn>
                            <Btn type="button" variant="secondary" onClick={() => setEditPayId(null)}>{t('common.cancel')}</Btn>
                          </div>
                        </form>
                      ) : (
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-gic-muted">
                            {formatDate(pay.date)}
                            {pay.operationType ? ` · ${paymentModeLabel(pay.operationType)}` : ''}
                            {pay.bank ? ` · ${pay.bank}` : ''}
                            {pay.operationNo ? ` · ${pay.operationNo}` : ''}
                            {pay.internalRef ? ` · ${pay.internalRef}` : ''}
                            {pay.payerName ? ` · ${displayPayerName(pay.payerName)}` : ''}
                            {pay.receiptNo ? ` · ${pay.receiptNo}` : ''}
                          </span>
                          <span className="flex items-center gap-1">
                            <span className="font-medium">{formatMad(pay.amount)}</span>
                            {pay.proofFile && (
                              <a href={fileUrl(pay.proofFile)} className="text-[11px] text-[#007aff] hover:opacity-70">{t('common.view')}</a>
                            )}
                            {pay.receiptNo && (
                              <MacActionBtn icon={Printer} tone="gray" title={t('actions.printReceipt')} onClick={() => printMonthReceipt(selectedLive, pay)} />
                            )}
                            {canEdit && canCancelMonth(selectedLive) && (
                              <>
                                <MacActionBtn icon={Pencil} tone="orange" title={t('rental.editAdvance')} onClick={() => startEditPayment(pay)} />
                                <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => removePayment(pay.id)} />
                              </>
                            )}
                          </span>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {canEdit && selectedReste > 0 && canPayMonth(selectedLive) && (
              <form onSubmit={addAdvance} className="grid gap-2">
                <Input
                  label={t('rental.advanceAmount')}
                  type="number"
                  min="0.01"
                  step="0.01"
                  max={selectedReste}
                  value={advanceAmount}
                  onChange={(e) => setAdvanceAmount(e.target.value)}
                  required
                />
                <Input
                  label={`${t('fields.paymentDate')} *`}
                  type="date"
                  required
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                />
                <div className="grid gap-2 sm:grid-cols-2">
                  <PaymentModeFields
                    values={{
                      operationType: payMode,
                      cashAccountId: payAccount,
                      bank: payBank,
                      operationNo: payOperationNo,
                      internalRef: payInternalRef,
                      payerName: payPayerName,
                    }}
                    onChange={(patch) => {
                      if (patch.operationType != null) setPayMode(patch.operationType);
                      if (patch.cashAccountId != null) setPayAccount(patch.cashAccountId);
                      if (patch.bank != null) setPayBank(patch.bank);
                      if (patch.operationNo != null) setPayOperationNo(patch.operationNo);
                      if (patch.internalRef != null) setPayInternalRef(patch.internalRef);
                      if (patch.payerName != null) setPayPayerName(patch.payerName);
                    }}
                  />
                </div>
                <div>
                  <p className="mb-1 text-[11px] font-medium text-gic-muted">{t('fields.proofDocument')}</p>
                  <DocumentFileActions
                    accept=".pdf,.jpg,.jpeg,.png,.webp"
                    onChange={(e) => setProofFile(e.target.files?.[0] || null)}
                  />
                  {proofFile && <p className="mt-1 text-[11px] text-gic-ink">{proofFile.name}</p>}
                </div>
                <div className="flex items-end">
                  <Btn type="submit" disabled={!!busyId} className="w-full">{t('rental.addAdvance')}</Btn>
                </div>
              </form>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={!!editMonth}
        title={t('fields.editInstallment')}
        onClose={() => setEditMonth(null)}
        footer={<Btn form="month-edit" type="submit">{t('common.save')}</Btn>}
      >
        <form id="month-edit" onSubmit={saveMonth} className="grid gap-3">
          {error && <p className="text-[12px] text-gic-coral">{error}</p>}
          <Input label={`${t('fields.dueDate')} *`} type="date" required value={monthForm.dueDate} onChange={(e) => setMonthForm({ ...monthForm, dueDate: e.target.value })} />
          <Input label={`${t('fields.amountMad')} *`} type="number" required min="0.01" step="0.01" value={monthForm.amount} onChange={(e) => setMonthForm({ ...monthForm, amount: e.target.value })} />
        </form>
      </Modal>

    </div>
  );
}
