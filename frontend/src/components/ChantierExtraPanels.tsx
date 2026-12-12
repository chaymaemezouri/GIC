import { appAlert, appConfirm } from '../lib/dialog';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Building2, ChevronLeft, ChevronRight, Eye, Pencil, Plus, Printer, Trash2 } from 'lucide-react';
import { api, formatDate, formatMad } from '../lib/api';
import { printRows } from '../lib/listPrint';
import { BankAccountField } from './BankAccountField';
import { Btn, Input, MacActionBtn, Modal, Select, TableWrap, Td, Th } from './ui';
import { PhoneField } from './PhoneField';
import { useI18n } from '../i18n/I18nContext';
import { paymentPhaseOf } from './TaskSubcontractEditor';
import ProgressSteps from './ProgressSteps';

export type StFollow = { id: string; label: string; percent: number; validated: boolean };
export type StPay = {
  id: string;
  amount: number;
  kind: string;
  paymentMode?: string | null;
  reference?: string | null;
  cashAccountId?: string | null;
  date: string;
  remark?: string | null;
};
export type StPayRow = StPay & {
  chantierId: string;
  subcontractorId: string;
  chantierName?: string | null;
  contractLabel?: string;
};
type Task = { id: string; taskName: string; tranche?: string | null; phases?: { label?: string; percent?: number }[] | null };

export type Subcontractor = {
  id: string;
  chantierId?: string;
  companyName: string;
  entrepriseId?: string | null;
  corpsEtat?: string | null;
  phone?: string | null;
  amount?: number | null;
  progressPct?: number | null;
  paidAmount?: number | null;
  status: string;
  remark?: string | null;
  scope?: string;
  phaseLabel?: string | null;
  tranche?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  follows?: StFollow[];
  payments?: StPay[];
  workProgress?: { id: string; taskName: string; tranche?: string | null } | null;
  chantier?: { id: string; name: string } | null;
};

export function isStOpen(item: Subcontractor) {
  const workOpen = item.status !== 'termine' && Number(item.progressPct || 0) < 100;
  const moneyOpen = Number(item.amount || 0) > Number(item.paidAmount || 0) + 0.01;
  return workOpen || moneyOpen;
}

export function stScopeLine(item: Subcontractor, wholeSite: string, wholeTask: string) {
  const what = item.scope === 'phase' && item.phaseLabel ? item.phaseLabel : wholeTask;
  const period = item.startDate || item.endDate
    ? ` · ${item.startDate ? formatDate(item.startDate) : '…'} → ${item.endDate ? formatDate(item.endDate) : '…'}`
    : '';
  return `${item.tranche || wholeSite} · ${what}${period}`;
}

function payKindLabel(kind: string, t: (key: string) => string) {
  if (kind === 'solde') return t('detail.stKindTotal');
  if (kind === 'situation') return t('detail.stKindSituation');
  return t('columns.advance');
}

function payModeLabel(mode: string | null | undefined, t: (key: string) => string) {
  if (mode === 'virement') return t('fields.modeTransfer');
  if (mode === 'cheque') return t('fields.modeCheck');
  if (mode === 'versement') return t('fields.modeVersement');
  if (mode === 'especes') return t('fields.modeCash');
  if (mode === 'carte') return t('fields.modeCard');
  return mode || '—';
}

function payDay(value: string) {
  return String(value || '').slice(0, 10);
}

export function SubcontractPaymentsTable({
  rows,
  showContract = false,
  onChanged,
  onAdd,
}: {
  rows: StPayRow[];
  showContract?: boolean;
  onChanged: (next: Subcontractor) => void;
  onAdd?: () => void;
}) {
  const { t } = useI18n();
  const [edit, setEdit] = useState<StPayRow | null>(null);
  const [view, setView] = useState<StPayRow | null>(null);
  const [accounts, setAccounts] = useState<{ id: string; name: string }[]>([]);
  const [form, setForm] = useState({ amount: '', date: '', kind: 'avance', paymentMode: 'virement', reference: '', cashAccountId: '' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ id: string; name: string }[]>('/finance/accounts')
      .then((rows) => setAccounts(Array.isArray(rows) ? rows : []))
      .catch(() => setAccounts([]));
  }, []);

  function accountName(id?: string | null) {
    if (!id) return '—';
    return accounts.find((row) => row.id === id)?.name || '—';
  }

  function openEdit(pay: StPayRow) {
    setEdit(pay);
    setForm({
      amount: String(pay.amount),
      date: payDay(pay.date),
      kind: pay.kind || 'avance',
      paymentMode: pay.paymentMode || 'virement',
      reference: pay.reference || '',
      cashAccountId: pay.cashAccountId || '',
    });
  }

  function printPayment(pay: StPayRow) {
    printRows({
      title: t('detail.stPaymentsPrint'),
      subtitle: [pay.chantierName, pay.contractLabel].filter(Boolean).join(' · '),
      columns: [
        { label: t('columns.date'), value: () => formatDate(pay.date) },
        { label: t('columns.chantier'), value: () => pay.chantierName || '' },
        { label: t('detail.stDetail'), value: () => pay.contractLabel || '' },
        { label: t('detail.stPayKind'), value: () => payKindLabel(pay.kind, t) },
        { label: t('fields.mode'), value: () => payModeLabel(pay.paymentMode, t) },
        { label: t('fields.operationNo'), value: () => pay.reference || '' },
        { label: t('fields.bankAccount'), value: () => accountName(pay.cashAccountId) },
        { label: t('fields.amount'), value: () => formatMad(pay.amount), align: 'right' as const },
      ],
      rows: [pay],
    });
  }

  function printAll() {
    printRows({
      title: t('detail.stPaymentsPrint'),
      columns: [
        { label: t('columns.date'), value: (pay: StPayRow) => formatDate(pay.date) },
        { label: t('columns.chantier'), value: (pay: StPayRow) => pay.chantierName || '' },
        { label: t('detail.stDetail'), value: (pay: StPayRow) => pay.contractLabel || '' },
        { label: t('detail.stPayKind'), value: (pay: StPayRow) => payKindLabel(pay.kind, t) },
        { label: t('fields.mode'), value: (pay: StPayRow) => payModeLabel(pay.paymentMode, t) },
        { label: t('fields.operationNo'), value: (pay: StPayRow) => pay.reference || '' },
        { label: t('fields.bankAccount'), value: (pay: StPayRow) => accountName(pay.cashAccountId) },
        { label: t('fields.amount'), value: (pay: StPayRow) => formatMad(pay.amount), align: 'right' as const },
      ],
      rows,
    });
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!edit) return;
    const amount = Number(form.amount);
    if (!(amount > 0) || !form.date || !form.cashAccountId) return;
    setBusy(true);
    try {
      const updated = await api<Subcontractor>(`/chantiers/${edit.chantierId}/subcontractors/${edit.subcontractorId}/payments/${edit.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          amount,
          date: form.date,
          kind: form.kind,
          paymentMode: form.paymentMode,
          reference: form.reference.trim(),
          cashAccountId: form.cashAccountId,
        }),
      });
      setEdit(null);
      onChanged(updated);
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(pay: StPayRow) {
    if (!(await appConfirm(t('detail.stPayDeleteConfirm')))) return;
    try {
      const updated = await api<Subcontractor>(`/chantiers/${pay.chantierId}/subcontractors/${pay.subcontractorId}/payments/${pay.id}`, { method: 'DELETE' });
      onChanged(updated);
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[12px] font-semibold text-gic-ink">{t('detail.paymentsTitle')}</p>
        <div className="flex items-center gap-2">
          {onAdd && (
            <Btn size="sm" icon={Plus} onClick={onAdd}>{t('detail.stAddPayment')}</Btn>
          )}
          {rows.length > 0 && (
            <MacActionBtn icon={Printer} tone="gray" title={t('common.print')} onClick={printAll} />
          )}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="text-[12px] text-gic-muted">{t('detail.stNoAdvanceYet')}</p>
      ) : (
        <TableWrap mac>
          <thead>
            <tr>
              <Th mac>{t('columns.date')}</Th>
              {showContract && <Th mac>{t('columns.chantier')}</Th>}
              <Th mac>{t('detail.stPayKind')}</Th>
              <Th mac>{t('fields.mode')}</Th>
              <Th mac>{t('fields.operationNo')}</Th>
              <Th mac>{t('fields.bankAccount')}</Th>
              <Th mac>{t('fields.amount')}</Th>
              <Th mac className="mac-th-actions" aria-label={t('common.actions')} />
            </tr>
          </thead>
          <tbody>
            {rows.map((pay) => (
              <tr key={pay.id}>
                <Td mac className="text-[11px]">{formatDate(pay.date)}</Td>
                {showContract && (
                  <Td mac className="mac-table-muted">
                    <p>{pay.chantierName || '—'}</p>
                    {pay.contractLabel && <p className="text-[10px]">{pay.contractLabel}</p>}
                  </Td>
                )}
                <Td mac>{payKindLabel(pay.kind, t)}</Td>
                <Td mac>{payModeLabel(pay.paymentMode, t)}</Td>
                <Td mac className="mac-table-muted">{pay.reference || '—'}</Td>
                <Td mac className="mac-table-muted">{accountName(pay.cashAccountId)}</Td>
                <Td mac className="font-medium">{formatMad(pay.amount)}</Td>
                <Td mac className="mac-td-actions">
                  <div className="mac-actions">
                    <MacActionBtn icon={Eye} tone="blue" title={t('detail.stPayView')} onClick={() => setView(pay)} />
                    <MacActionBtn icon={Printer} tone="gray" title={t('common.print')} onClick={() => printPayment(pay)} />
                    <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => openEdit(pay)} />
                    <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => { void remove(pay); }} />
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
      <Modal
        open={!!view}
        title={t('detail.stPayView')}
        onClose={() => setView(null)}
        footer={(
          <>
            <Btn variant="secondary" onClick={() => setView(null)}>{t('common.close')}</Btn>
            <Btn variant="secondary" icon={Printer} onClick={() => { if (view) printPayment(view); }}>{t('common.print')}</Btn>
            <Btn
              variant="secondary"
              icon={Pencil}
              onClick={() => {
                if (!view) return;
                const pay = view;
                setView(null);
                openEdit(pay);
              }}
            >{t('common.edit')}</Btn>
            <Btn
              variant="danger"
              icon={Trash2}
              onClick={() => {
                if (!view) return;
                const pay = view;
                setView(null);
                void remove(pay);
              }}
            >{t('common.delete')}</Btn>
          </>
        )}
      >
        {view && (
          <div className="grid gap-3 text-[12px] sm:grid-cols-2">
            <div><p className="text-gic-muted">{t('columns.date')}</p><p className="font-medium">{formatDate(view.date)}</p></div>
            <div><p className="text-gic-muted">{t('fields.amount')}</p><p className="font-medium">{formatMad(view.amount)}</p></div>
            <div><p className="text-gic-muted">{t('columns.chantier')}</p><p className="font-medium">{view.chantierName || '—'}</p></div>
            <div><p className="text-gic-muted">{t('detail.stDetail')}</p><p className="font-medium">{view.contractLabel || '—'}</p></div>
            <div><p className="text-gic-muted">{t('detail.stPayKind')}</p><p className="font-medium">{payKindLabel(view.kind, t)}</p></div>
            <div><p className="text-gic-muted">{t('fields.mode')}</p><p className="font-medium">{payModeLabel(view.paymentMode, t)}</p></div>
            <div><p className="text-gic-muted">{t('fields.operationNo')}</p><p className="font-medium">{view.reference || '—'}</p></div>
            <div><p className="text-gic-muted">{t('fields.bankAccount')}</p><p className="font-medium">{accountName(view.cashAccountId)}</p></div>
          </div>
        )}
      </Modal>
      <Modal
        open={!!edit}
        title={t('detail.stPayEdit')}
        onClose={() => { if (!busy) setEdit(null); }}
        footer={(
          <>
            <Btn variant="secondary" onClick={() => setEdit(null)} disabled={busy}>{t('common.cancel')}</Btn>
            <Btn form="st-pay-edit" type="submit" disabled={busy}>{t('common.save')}</Btn>
          </>
        )}
      >
        <form id="st-pay-edit" onSubmit={saveEdit} className="grid gap-3 sm:grid-cols-2">
          <Input label={`${t('fields.amount')} *`} type="number" min="0.01" step="0.01" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          <Input label={`${t('fields.paymentDate')} *`} type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          <Select label={t('fields.mode')} value={form.paymentMode} onChange={(e) => setForm({ ...form, paymentMode: e.target.value })}>
            <option value="especes">{t('fields.modeCash')}</option>
            <option value="virement">{t('fields.modeTransfer')}</option>
            <option value="cheque">{t('fields.modeCheck')}</option>
            <option value="versement">{t('fields.modeVersement')}</option>
            <option value="carte">{t('fields.modeCard')}</option>
          </Select>
          <Select label={t('detail.stPayKind')} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
            <option value="avance">{t('columns.advance')}</option>
            <option value="situation">{t('detail.stKindSituation')}</option>
            <option value="solde">{t('detail.stKindTotal')}</option>
          </Select>
          <BankAccountField value={form.cashAccountId} onChange={(cashAccountId) => setForm({ ...form, cashAccountId })} />
          <Input label={t('fields.operationNo')} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
        </form>
      </Modal>
    </div>
  );
}

export function SubcontractContractView({
  item,
  onSetProgress,
  onAddPayment,
  onPaymentsChanged,
}: {
  item: Subcontractor;
  onSetProgress: (follow: StFollow, percent: number) => void;
  onAddPayment: (payload: { amount: number; kind: string; paymentMode: string; reference: string; cashAccountId: string; phaseLabel: string | null }) => void;
  onPaymentsChanged?: (next: Subcontractor) => void;
}) {
  const { t } = useI18n();
  const phaseRows: StFollow[] = (item.follows || []).length
    ? item.follows!
    : [{
      id: 'all',
      label: item.phaseLabel || item.corpsEtat || t('detail.subcontractWhole'),
      percent: Number(item.progressPct || 0),
      validated: Number(item.progressPct || 0) >= 100,
    }];
  const showPhaseNav = phaseRows.length > 1;
  const [phaseKey, setPhaseKey] = useState<string>(() => phaseRows[0]?.label || '');
  const [payAmount, setPayAmount] = useState('');
  const [payMode, setPayMode] = useState('especes');
  const [payAccount, setPayAccount] = useState('');
  const [payKind, setPayKind] = useState('avance');
  const [payRef, setPayRef] = useState('');
  const reste = Math.round(Math.max(0, Number(item.amount || 0) - Number(item.paidAmount || 0)) * 100) / 100;

  useEffect(() => {
    const first = (item.follows?.[0]?.label)
      || item.phaseLabel
      || item.corpsEtat
      || '';
    setPhaseKey(first);
    setPayKind('avance');
    setPayAmount('');
    setPayRef('');
  }, [item.id]);

  useEffect(() => {
    if (payKind === 'solde') setPayAmount(reste > 0 ? String(reste) : '');
  }, [payKind, reste]);

  const selectedFollow = phaseRows.find((row) => row.label === phaseKey) || phaseRows[0] || null;
  const progressPct = Math.max(0, Math.min(100, Math.round(Number(selectedFollow?.percent ?? item.progressPct ?? 0))));

  function paymentMatchesPhase(pay: StPay, label: string) {
    const tagged = paymentPhaseOf(pay);
    if (item.scope === 'phase') {
      const only = item.phaseLabel || label;
      return tagged ? tagged === only : true;
    }
    if (!label) return !tagged;
    return tagged === label;
  }

  const phasePays = (item.payments || []).filter((pay) => paymentMatchesPhase(pay, phaseKey));

  function changePayKind(kind: string) {
    setPayKind(kind);
    if (kind === 'solde') setPayAmount(reste > 0 ? String(reste) : '');
    else setPayAmount('');
  }

  async function submitPay(e: React.FormEvent) {
    e.preventDefault();
    const amount = payKind === 'solde' ? reste : Number(payAmount);
    if (!(amount > 0) || !payAccount) return;
    onAddPayment({
      amount,
      kind: payKind,
      paymentMode: payMode,
      cashAccountId: payAccount,
      reference: payRef.trim(),
      phaseLabel: phaseKey || null,
    });
    setPayKind('avance');
    setPayAmount('');
    setPayRef('');
  }

  return (
    <div className={`grid gap-3 ${showPhaseNav ? 'lg:grid-cols-[220px_1fr]' : ''}`}>
      {showPhaseNav && (
        <div className="mac-section-card !p-2 space-y-1">
          <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-gic-muted">{t('detail.stByPhase')}</p>
          {phaseRows.map((follow) => (
            <button
              key={follow.id}
              type="button"
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-[12px] ${
                phaseKey === follow.label ? 'bg-[#007aff]/10 text-[#007aff]' : 'hover:bg-black/[0.04]'
              }`}
              onClick={() => setPhaseKey(follow.label)}
            >
              <span className="min-w-0 truncate font-medium">{follow.label}</span>
              <span className={`mac-chip ml-2 shrink-0 ${follow.percent >= 100 ? 'mac-chip-green' : 'mac-chip-gray'}`}>
                {Math.round(follow.percent || 0)} %
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="space-y-3">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="mac-section-card space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[12px] font-semibold text-gic-ink">{t('detail.stPhaseRealization')}</p>
              {selectedFollow && (
                <span className={`mac-chip ${progressPct >= 100 ? 'mac-chip-green' : 'mac-chip-gray'}`}>
                  {progressPct >= 100 ? t('pointageMgmt.validated') : t('pointageMgmt.draft')}
                </span>
              )}
            </div>
            {selectedFollow && (
              <>
                <ProgressSteps
                  percent={progressPct}
                  onChange={(pct) => onSetProgress(selectedFollow, pct)}
                  size="sm"
                />
                <div className="h-2 overflow-hidden rounded-full bg-black/[0.06]">
                  <div
                    className={`h-full rounded-full transition-all ${progressPct >= 100 ? 'bg-[#34c759]' : 'bg-[#007aff]'}`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </>
            )}
          </div>
          <div className="mac-section-card space-y-2">
            <p className="text-[12px] font-semibold text-gic-ink">{t('detail.stAddPayment')}</p>
            {(phaseKey || item.phaseLabel) && (
              <p className="text-[11px] text-gic-muted">{t('detail.stPhaseOn')} · {phaseKey || item.phaseLabel}</p>
            )}
            <form onSubmit={submitPay} className="grid gap-2 pt-1">
              <Input
                label={t('fields.amountMad')}
                type="number"
                min="0.01"
                step="0.01"
                max={reste > 0 ? reste : undefined}
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                readOnly={payKind === 'solde'}
                required
              />
              <BankAccountField value={payAccount} onChange={setPayAccount} />
              <Select label={t('fields.mode')} value={payMode} onChange={(e) => setPayMode(e.target.value)}>
                <option value="especes">{t('fields.modeCash')}</option>
                <option value="virement">{t('fields.modeTransfer')}</option>
                <option value="cheque">{t('fields.modeCheck')}</option>
                <option value="versement">{t('fields.modeVersement')}</option>
              </Select>
              <Input
                label={t('fields.operationNo')}
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
              />
              <Select label={t('detail.stPayKind')} value={payKind} onChange={(e) => changePayKind(e.target.value)}>
                <option value="avance">{t('columns.advance')}</option>
                <option value="solde">{t('detail.stKindTotal')}</option>
              </Select>
              <Btn type="submit" disabled={payKind === 'solde' && reste <= 0}>{t('detail.stAddPayment')}</Btn>
            </form>
          </div>
        </div>
        <SubcontractPaymentsTable
          rows={phasePays.map((pay) => ({
            ...pay,
            chantierId: item.chantierId || item.chantier?.id || '',
            subcontractorId: item.id,
            chantierName: item.chantier?.name,
            contractLabel: phaseKey || item.phaseLabel || '',
          }))}
          onChanged={(next) => onPaymentsChanged?.(next)}
        />
      </div>
    </div>
  );
}

export function ChantierSubcontractorsPanel({ chantierId }: { chantierId: string }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [items, setItems] = useState<Subcontractor[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ companyName: '', phone: '', amount: '', remark: '', workProgressId: '', scope: 'phase', phaseLabel: '' });
  const [tasks, setTasks] = useState<Task[]>([]);
  const [standardPhases, setStandardPhases] = useState<{ name: string; phases: { label?: string; percent?: number }[] }[]>([]);
  const [detail, setDetail] = useState<Subcontractor | null>(null);

  function load() {
    setLoading(true);
    api<Subcontractor[]>(`/chantiers/${chantierId}/subcontractors`).then((rows) => {
      setItems(rows);
      setDetail((current) => (current ? rows.find((row) => row.id === current.id) || current : null));
    }).catch(() => setItems([])).finally(() => setLoading(false));
    api<Task[]>(`/chantiers/${chantierId}/progress`).then(setTasks).catch(() => setTasks([]));
    api<{ name: string; phases: { label?: string; percent?: number }[] }[]>('/chantiers/tasks/standard')
      .then(setStandardPhases)
      .catch(() => setStandardPhases([]));
  }

  useEffect(() => { load(); }, [chantierId]);

  function openCreate() {
    setForm({ companyName: '', phone: '', amount: '', remark: '', workProgressId: '', scope: 'phase', phaseLabel: '' });
    setOpen(true);
  }

  async function setFollowProgress(follow: StFollow, percent: number) {
    if (!detail) return;
    try {
      const updated = follow.id === 'all'
        ? await api<Subcontractor>(`/chantiers/${chantierId}/subcontractors/${detail.id}`, {
          method: 'PUT',
          body: JSON.stringify({ progressPct: percent, status: percent >= 100 ? 'termine' : 'actif' }),
        })
        : await api<Subcontractor>(`/chantiers/${chantierId}/subcontractors/${detail.id}/follows/${follow.id}`, {
          method: 'PUT',
          body: JSON.stringify({ percent }),
        });
      setDetail(updated);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function addPayment(payload: { amount: number; kind: string; paymentMode: string; reference: string; cashAccountId: string; phaseLabel: string | null }) {
    if (!detail) return;
    try {
      const updated = await api<Subcontractor>(`/chantiers/${chantierId}/subcontractors/${detail.id}/payments`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setDetail(updated);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  const selectedTask = tasks.find((task) => task.id === form.workProgressId);
  const taskPhases = selectedTask?.phases?.length
    ? selectedTask.phases
    : (standardPhases.find((lot) => lot.name === selectedTask?.taskName)?.phases || []);
  const phaseOptions = taskPhases.map((p) => String(p.label || '')).filter(Boolean);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const body = {
      companyName: form.companyName,
      phone: form.phone || null,
      amount: form.amount ? Number(form.amount) : null,
      remark: form.remark || null,
      workProgressId: form.workProgressId || null,
      scope: form.scope,
      phaseLabel: form.scope === 'phase' ? form.phaseLabel : null,
    };
    try {
      await api(`/chantiers/${chantierId}/subcontractors`, { method: 'POST', body: JSON.stringify(body) });
      setOpen(false);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function openOnTask(item: Subcontractor) {
    const progressId = item.workProgress?.id;
    const trancheName = item.tranche || item.workProgress?.tranche;
    if (!progressId || !trancheName) {
      setDetail(item);
      return;
    }
    try {
      const tranches = await api<{ id: string; name: string }[]>(`/chantiers/${chantierId}/tranches`);
      const tranche = (Array.isArray(tranches) ? tranches : []).find((row) => row.name === trancheName);
      if (!tranche) {
        setDetail(item);
        return;
      }
      navigate(`/chantiers/${chantierId}/tranches/${tranche.id}`, {
        state: {
          focusTaskId: progressId,
          focusPhase: item.scope === 'phase' ? item.phaseLabel || null : null,
        },
      });
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function remove(id: string) {
    if (!await appConfirm(t('msg.confirmDeleteSubcontractor'))) return;
    try {
      await api(`/chantiers/${chantierId}/subcontractors/${id}`, { method: 'DELETE' });
      if (detail?.id === id) setDetail(null);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  const companies = useMemo(() => {
    const map = new Map<string, { name: string; entrepriseId?: string | null; phone?: string | null; items: Subcontractor[] }>();
    for (const item of items) {
      const key = item.companyName.trim().toLowerCase();
      const group = map.get(key) || { name: item.companyName, entrepriseId: item.entrepriseId, phone: item.phone, items: [] };
      if (!group.entrepriseId && item.entrepriseId) group.entrepriseId = item.entrepriseId;
      if (!group.phone && item.phone) group.phone = item.phone;
      group.items.push(item);
      map.set(key, group);
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  }, [items]);

  const totals = {
    amount: items.reduce((s, i) => s + Number(i.amount || 0), 0),
    paid: items.reduce((s, i) => s + Number(i.paidAmount || 0), 0),
  };

  return (
    <div className="mt-2 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[13px] font-semibold text-gic-ink">{t('detail.subcontractorsTitle')}</p>
          <p className="text-[11px] text-gic-muted">{t('detail.stGroupByCompany')}</p>
        </div>
        <Btn icon={Plus} onClick={openCreate}>{t('common.add')}</Btn>
      </div>
      {items.length > 0 && !detail && (
        <div className="mac-kpi-grid mac-kpi-grid-4">
          <div className="mac-section-card !py-3">
            <p className="text-[10px] uppercase tracking-wide text-gic-muted">{t('fields.company')}</p>
            <p className="text-[16px] font-semibold">{companies.length}</p>
          </div>
          <div className="mac-section-card !py-3">
            <p className="text-[10px] uppercase tracking-wide text-gic-muted">{t('fields.amount')}</p>
            <p className="text-[16px] font-semibold">{formatMad(totals.amount)}</p>
          </div>
          <div className="mac-section-card !py-3">
            <p className="text-[10px] uppercase tracking-wide text-gic-muted">{t('siteOps.paid')}</p>
            <p className="text-[16px] font-semibold text-[#34c759]">{formatMad(totals.paid)}</p>
          </div>
          <div className="mac-section-card !py-3">
            <p className="text-[10px] uppercase tracking-wide text-gic-muted">{t('siteOps.moneyLeft')}</p>
            <p className="text-[16px] font-semibold text-[#ff3b30]">{formatMad(Math.max(0, totals.amount - totals.paid))}</p>
          </div>
        </div>
      )}

      {detail ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Btn variant="secondary" icon={ChevronLeft} onClick={() => setDetail(null)}>{t('detail.stBackToList')}</Btn>
            {detail.entrepriseId && (
              <Link to={`/entreprises/${detail.entrepriseId}`} className="text-[12px] font-medium text-[#007aff] hover:underline">
                {t('detail.stOpenCompany')}
              </Link>
            )}
          </div>
          <div className="mac-section-card">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-[16px] font-semibold tracking-tight">{detail.companyName}</p>
                <p className="mt-0.5 text-[12px] text-gic-muted">
                  {stScopeLine(detail, t('msg.wholeSite'), t('detail.subcontractWhole'))}
                </p>
              </div>
              <span className={`mac-chip ${isStOpen(detail) ? 'mac-chip-orange' : 'mac-chip-green'}`}>
                {isStOpen(detail) ? t('detail.stOpen') : t('detail.stDone')}
              </span>
            </div>
            <div className="mt-3 mac-kpi-grid mac-kpi-grid-4">
              <div className="mac-section-card !py-3 !shadow-none border border-black/[0.04]">
                <p className="text-[10px] uppercase tracking-wide text-gic-muted">{t('fields.corpsEtat')}</p>
                <p className="text-[16px] font-semibold">{detail.corpsEtat || '—'}</p>
              </div>
              <div className="mac-section-card !py-3 !shadow-none border border-black/[0.04]">
                <p className="text-[10px] uppercase tracking-wide text-gic-muted">{t('fields.amount')}</p>
                <p className="text-[16px] font-semibold">{formatMad(detail.amount || 0)}</p>
              </div>
              <div className="mac-section-card !py-3 !shadow-none border border-black/[0.04]">
                <p className="text-[10px] uppercase tracking-wide text-gic-muted">{t('siteOps.paid')}</p>
                <p className="text-[16px] font-semibold text-[#34c759]">{formatMad(detail.paidAmount || 0)}</p>
              </div>
              <div className="mac-section-card !py-3 !shadow-none border border-black/[0.04]">
                <p className="text-[10px] uppercase tracking-wide text-gic-muted">{t('siteOps.moneyLeft')}</p>
                <p className="text-[16px] font-semibold text-[#ff3b30]">{formatMad(Math.max(0, Number(detail.amount || 0) - Number(detail.paidAmount || 0)))}</p>
              </div>
            </div>
          </div>
          <SubcontractContractView item={detail} onSetProgress={setFollowProgress} onAddPayment={addPayment} onPaymentsChanged={(next) => { setDetail(next); load(); }} />
        </div>
      ) : loading ? (
        <p className="py-8 text-center text-[12px] text-gic-muted">{t('common.loading')}</p>
      ) : items.length === 0 ? (
        <div className="mac-section-card py-10 text-center">
          <p className="text-[12px] text-gic-muted">{t('msg.emptySubcontractors')}</p>
          <Btn className="mt-3" icon={Plus} onClick={openCreate}>{t('common.add')}</Btn>
        </div>
      ) : (
        <div className="space-y-3">
          {companies.map((company) => {
            const amount = company.items.reduce((s, i) => s + Number(i.amount || 0), 0);
            const paid = company.items.reduce((s, i) => s + Number(i.paidAmount || 0), 0);
            return (
              <div key={company.name} className="mac-section-card !p-0 overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] px-4 py-3">
                  <div className="min-w-0 flex items-center gap-2">
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#007aff]/10 text-[#007aff]">
                      <Building2 size={16} />
                    </span>
                    <div className="min-w-0">
                      {company.entrepriseId ? (
                        <Link to={`/entreprises/${company.entrepriseId}`} className="block truncate text-[14px] font-semibold text-[#007aff] hover:underline">
                          {company.name}
                        </Link>
                      ) : (
                        <p className="truncate text-[14px] font-semibold">{company.name}</p>
                      )}
                      <p className="text-[11px] text-gic-muted">
                        {t('detail.stContractsCount', { count: company.items.length })}
                        {company.phone ? ` · ${company.phone}` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span className="mac-chip mac-chip-gray">{formatMad(amount)}</span>
                    <span className="mac-chip mac-chip-emerald">{t('siteOps.paid')} {formatMad(paid)}</span>
                    <span className="mac-chip mac-chip-blue">{t('siteOps.moneyLeft')} {formatMad(Math.max(0, amount - paid))}</span>
                  </div>
                </div>
                <TableWrap mac>
                  <thead>
                    <tr>
                      <Th mac>{t('detail.stContract')}</Th>
                      <Th mac>{t('fields.amount')}</Th>
                      <Th mac>{t('siteOps.progress')}</Th>
                      <Th mac>{t('siteOps.paid')}</Th>
                      <Th mac>{t('detail.stAmountDue')}</Th>
                      <Th mac>{t('fields.status')}</Th>
                      <Th mac className="mac-th-actions" aria-label={t('common.actions')} />
                    </tr>
                  </thead>
                  <tbody>
                    {company.items.map((item) => (
                      <tr key={item.id} className="cursor-pointer" onClick={() => setDetail(item)}>
                        <Td mac>
                          <span className="font-medium">{item.corpsEtat || item.phaseLabel || t('detail.stContract')}</span>
                          <span className="block text-[10px] text-gic-muted">
                            {stScopeLine(item, t('msg.wholeSite'), t('detail.subcontractWhole'))}
                          </span>
                        </Td>
                        <Td mac>{item.amount != null ? formatMad(item.amount) : '—'}</Td>
                        <Td mac>{Math.round(Number(item.progressPct || 0))} %</Td>
                        <Td mac>{formatMad(item.paidAmount || 0)}</Td>
                        <Td mac>{formatMad(Math.max(0, Number(item.amount || 0) - Number(item.paidAmount || 0)))}</Td>
                        <Td mac>
                          <span className={`mac-chip ${isStOpen(item) ? 'mac-chip-orange' : 'mac-chip-green'}`}>
                            {isStOpen(item) ? t('detail.stOpen') : t('detail.stDone')}
                          </span>
                        </Td>
                        <Td mac className="mac-td-actions">
                          <div className="mac-actions" onClick={(e) => e.stopPropagation()}>
                            <MacActionBtn icon={ChevronRight} tone="blue" title={t('detail.stDetail')} onClick={() => setDetail(item)} />
                            <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => openOnTask(item)} />
                            <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => remove(item.id)} />
                          </div>
                        </Td>
                      </tr>
                    ))}
                  </tbody>
                </TableWrap>
              </div>
            );
          })}
        </div>
      )}

      <Modal
        open={open}
        title={t('actions.newSubcontractor')}
        onClose={() => setOpen(false)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setOpen(false)}>{t('common.cancel')}</Btn>
            <Btn form="sub-form" type="submit">{t('common.save')}</Btn>
          </>
        }
      >
        <form id="sub-form" onSubmit={save} className="grid gap-3">
          <p className="text-[12px] text-gic-muted">{t('detail.subcontractHint')}</p>
          <Select searchable required label={t('detail.subcontractTask')} value={form.workProgressId} onChange={(e) => setForm({ ...form, workProgressId: e.target.value, phaseLabel: '' })}>
            <option value="">{t('common.choose')}</option>
            {tasks.map((task) => (
              <option key={task.id} value={task.id}>{task.tranche || t('msg.wholeSite')} · {task.taskName}</option>
            ))}
          </Select>
          <Select label={t('detail.subcontractScope')} value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value, phaseLabel: '' })}>
            <option value="phase">{t('detail.subcontractOnePhase')}</option>
            <option value="task">{t('detail.subcontractWhole')}</option>
          </Select>
          {form.scope === 'phase' && (
            <Select label={t('detail.subcontractPhase')} value={form.phaseLabel} onChange={(e) => setForm({ ...form, phaseLabel: e.target.value })}>
              <option value="">{t('common.choose')}</option>
              {phaseOptions.map((label) => <option key={label} value={label}>{label}</option>)}
            </Select>
          )}
          <Input label={t('fields.companyRequired')} required value={form.companyName} onChange={(e) => setForm({ ...form, companyName: e.target.value })} />
          <PhoneField label={t('fields.phone')} value={form.phone} onChange={(phone) => setForm({ ...form, phone })} />
          <Input label={t('fields.contractAmountMad')} type="number" min="0" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          <Input label={t('fields.remark')} value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} />
        </form>
      </Modal>
    </div>
  );
}
