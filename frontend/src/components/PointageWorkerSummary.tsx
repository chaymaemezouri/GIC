import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Banknote, CheckCircle, Clock, Lock, Pencil, Printer, Save, Trash2, Users, Wallet } from 'lucide-react';
import { BankAccountField } from './BankAccountField';
import { api, formatDate, formatMad, type PaginatedResponse } from '../lib/api';
import { escHtml } from '../lib/companyPrint';
import { appAlert, appConfirm } from '../lib/dialog';
import { printRows, type PrintFilter } from '../lib/listPrint';
import { workforceDetailPathForCategory } from '../lib/workforceScope';
import {
  Btn, Card, EmptyState, Input, KpiCard, MacActionBtn, MacDateInput, MacSearch, MacSelect, Modal, Select, TableWrap, Td, Textarea, Th,
} from './ui';
import { SelectAllTh, SelectTd, SelectionBar } from './RowSelection';
import { useRowSelection } from '../hooks/useRowSelection';
import { useI18n } from '../i18n/I18nContext';
import { overtimeHoursFromPay, overtimePay } from '../lib/overtime';

type SummaryItem = {
  workforceId: string;
  workforce: {
    id: string;
    reference?: string | null;
    firstName: string;
    lastName: string;
    category?: string | null;
    dailySalary: number;
    phone1?: string | null;
    phone2?: string | null;
  };
  lines: number;
  validatedLines: number;
  totalDays: number;
  brut: number;
  bonuses: number;
  advances: number;
  amountPaid?: number;
  payments?: {
    id?: string | null;
    recordId?: string;
    amount: number;
    paidAt?: string | null;
    paymentMode?: string | null;
    tranche?: string;
    remark?: string | null;
    legacy?: boolean;
  }[];
  remaining: number;
  firstDate: string;
  lastDate: string;
};

type SummaryRow = SummaryItem & { id: string };

type SummaryTotals = { workers: number; totalDays: number; brut: number; bonuses: number; advances: number; remaining: number };

type Line = {
  id: string;
  date: string;
  dayValue: number;
  totalDay: number;
  dayRate?: number | null;
  advance: number;
  bonus: number;
  overtimeHours?: number | null;
  validated: boolean;
  tranche?: string | null;
  chantier?: { id: string; name: string } | null;
  workforce: { dailySalary: number };
};

type RowEdit = { days: string; dayRate: string; advance: string; bonus: string };

const DAY_STEP = 0.125;

function localISO(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function monthStartISO() {
  const d = new Date();
  return localISO(new Date(d.getFullYear(), d.getMonth(), 1));
}

function fmtDays(n: number) {
  return Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : '0';
}

function num(v: string) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function cellClass(locked: boolean, width = 'w-16') {
  return `${width} rounded-lg border px-2 py-1 text-[11px] ${
    locked ? 'border-gic-border/60 bg-[#f5f5f7] text-gic-muted cursor-not-allowed' : 'border-gic-border bg-white'
  }`;
}

export default function PointageWorkerSummary({
  chantiers,
  chantierId,
  onChantierChange,
  tranche,
  onTrancheChange,
  hideSiteSelect = false,
  category,
  excludeCategory,
}: {
  chantiers: { id: string; name: string }[];
  chantierId: string;
  onChantierChange: (id: string) => void;
  tranche: string;
  onTrancheChange: (name: string) => void;
  hideSiteSelect?: boolean;
  category?: string;
  excludeCategory?: string;
}) {
  const { t } = useI18n();
  const [tranches, setTranches] = useState<{ id: string; name: string }[]>([]);
  const [dateFrom, setDateFrom] = useState(() => (hideSiteSelect ? monthStartISO() : ''));
  const [dateTo, setDateTo] = useState(() => (hideSiteSelect ? localISO(new Date()) : ''));
  const [validated, setValidated] = useState('');
  const [q, setQ] = useState('');
  const [items, setItems] = useState<SummaryItem[]>([]);
  const [totals, setTotals] = useState<SummaryTotals | null>(null);
  const [loading, setLoading] = useState(false);

  const [selected, setSelected] = useState<SummaryItem | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [linesLoading, setLinesLoading] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, RowEdit>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [deleteLine, setDeleteLine] = useState<Line | null>(null);
  const [deleteMotif, setDeleteMotif] = useState('');
  const [payTarget, setPayTarget] = useState<SummaryItem | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMode, setPayMode] = useState('especes');
  const [payAccount, setPayAccount] = useState('');
  const [payDate, setPayDate] = useState('');
  const [payRemark, setPayRemark] = useState('');
  const [paying, setPaying] = useState(false);
  const [editPay, setEditPay] = useState<NonNullable<SummaryItem['payments']>[number] | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editMode, setEditMode] = useState('especes');
  const [editRemark, setEditRemark] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const selection = useRowSelection<SummaryRow>();
  const lineSelection = useRowSelection<Line>();

  useEffect(() => {
    if (!chantierId) {
      setTranches([]);
      return;
    }
    api<{ id: string; name: string }[]>(`/chantiers/${chantierId}/tranches`)
      .then(setTranches)
      .catch(() => setTranches([]));
  }, [chantierId]);

  function scopeQuery() {
    const qs = new URLSearchParams();
    if (chantierId) qs.set('chantierId', chantierId);
    if (chantierId && tranche) qs.set('tranche', tranche);
    if (dateFrom) qs.set('dateFrom', dateFrom);
    if (dateTo) qs.set('dateTo', dateTo);
    if (category) qs.set('category', category);
    if (excludeCategory) qs.set('excludeCategory', excludeCategory);
    return qs;
  }

  function load() {
    setLoading(true);
    const qs = scopeQuery();
    if (validated) qs.set('validated', validated);
    return api<{ items: SummaryItem[]; totals: SummaryTotals }>(`/chantiers/pointage/by-worker?${qs}`)
      .then((r) => {
        setItems(r.items);
        setTotals(r.totals);
        setSelected((current) => {
          if (!current) return current;
          return r.items.find((item) => item.workforceId === current.workforceId) || current;
        });
        return r.items;
      })
      .catch(async (err) => {
        setItems([]);
        setTotals(null);
        await appAlert(err instanceof Error ? err.message : t('common.error'));
        return [] as SummaryItem[];
      })
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load();
  }, [chantierId, tranche, dateFrom, dateTo, validated, category, excludeCategory]);

  async function loadLines(workforceId: string) {
    setLinesLoading(true);
    try {
      const all: Line[] = [];
      for (let page = 1; page <= 20; page++) {
        const qs = scopeQuery();
        qs.set('workforceId', workforceId);
        qs.set('sort', 'date');
        qs.set('order', 'asc');
        qs.set('limit', '100');
        qs.set('page', String(page));
        const res = await api<PaginatedResponse<Line>>(`/chantiers/pointage?${qs}`);
        all.push(...res.items);
        if (page >= res.pages) break;
      }
      setLines(all);
      setDrafts({});
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setLinesLoading(false);
    }
  }

  function openWorker(item: SummaryItem) {
    setSelected(item);
    setLines([]);
    lineSelection.clear();
    void loadLines(item.workforceId);
  }

  async function closeWorker() {
    if (Object.keys(drafts).length && !(await appConfirm(t('pointageMgmt.unsavedConfirm')))) return;
    setSelected(null);
    setDrafts({});
    lineSelection.clear();
  }

  function shownOvertimeHours(l: Line) {
    const rate = l.dayRate || l.workforce.dailySalary || 0;
    if (l.overtimeHours != null && l.overtimeHours >= 0) return l.overtimeHours;
    if (l.overtimeHours != null && l.overtimeHours < 0) return overtimeHoursFromPay(l.bonus || 0, rate);
    return l.bonus || 0;
  }

  function lineDefaults(l: Line): RowEdit {
    return {
      days: fmtDays(l.dayValue ?? l.totalDay ?? 0),
      dayRate: String(l.dayRate ?? l.workforce.dailySalary ?? ''),
      advance: String(l.advance ?? 0),
      bonus: String(shownOvertimeHours(l)),
    };
  }

  function rowFor(l: Line) {
    return drafts[l.id] || lineDefaults(l);
  }

  function patch(l: Line, p: Partial<RowEdit>) {
    setDrafts((prev) => ({ ...prev, [l.id]: { ...rowFor(l), ...p } }));
  }

  function lineWage(l: Line, e = rowFor(l)) {
    const days = num(e.days);
    const rate = l.workforce.dailySalary || 0;
    return { days, rate, sum: Math.round(days * rate * 100) / 100 };
  }

  function amountDue(sum: number, advance: number, bonus: number) {
    return Math.max(0, Math.round((sum + bonus - advance) * 100) / 100);
  }

  function payState(due: number, advance: number, paid = 0): 'paid' | 'partial' | 'pending' | 'none' {
    if (paid > 0 && due <= 0) return 'paid';
    if (paid > 0 || advance > 0) return 'partial';
    if (due <= 0) return 'none';
    return 'pending';
  }

  function payableOf(row: { remaining: number }) {
    return Math.max(0, Math.round(Math.max(0, row.remaining) * 100) / 100);
  }

  function openPay(row: SummaryItem) {
    const due = payableOf(row);
    if (due <= 0) return;
    const d = new Date();
    setPayTarget(row);
    setPayAmount(String(due));
    setPayMode('especes');
    setPayAccount('');
    setPayRemark('');
    setPayDate(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
  }

  async function confirmPay(e: React.FormEvent) {
    e.preventDefault();
    if (!payTarget) return;
    const due = payableOf(payTarget);
    const amount = Number(payAmount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > due + 0.01) return;
    if (!payAccount) return;
    const period = dateFrom ? new Date(`${dateFrom}T12:00:00`) : new Date();
    setPaying(true);
    try {
      await api(`/chantiers/salaries/${payTarget.workforceId}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          periodYear: period.getFullYear(),
          periodMonth: period.getMonth() + 1,
          dateFrom,
          dateTo,
          amount,
          paymentMode: payMode,
          cashAccountId: payAccount,
          paidAt: payDate,
          clientRequestId: crypto.randomUUID(),
          remark: payRemark.trim() || undefined,
          ...(chantierId ? { chantierId } : {}),
          ...(tranche ? { tranche } : {}),
        }),
      });
      setPayTarget(null);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setPaying(false);
    }
  }

  function localDateValue(value: string) {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value).slice(0, 10);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function openEditPayment(payment: NonNullable<SummaryItem['payments']>[number]) {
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
      } else if (editPay.recordId) {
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

  async function deletePayment(payment: NonNullable<SummaryItem['payments']>[number]) {
    if (!(await appConfirm(t('siteOps.payDeleteEvent'), { danger: true, title: t('actions.deletePayment') }))) return;
    setEditBusy(true);
    try {
      if (payment.id) {
        await api(`/chantiers/salaries/payments/${payment.id}`, { method: 'DELETE' });
      } else if (payment.recordId) {
        await api(`/chantiers/salaries/records/${payment.recordId}`, { method: 'DELETE' });
      }
      await load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setEditBusy(false);
    }
  }

  function payStateLabel(state: 'paid' | 'partial' | 'pending' | 'none') {
    if (state === 'paid') return t('rental.paid');
    if (state === 'partial') return t('status.partial');
    if (state === 'none') return t('status.nothingDue');
    return t('rental.toPay');
  }

  async function saveLine(l: Line, validatedValue?: boolean) {
    const e = rowFor(l);
    await api(`/chantiers/pointage/${l.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        dayValue: num(e.days),
        advance: num(e.advance),
        overtimeHours: num(e.bonus),
        ...(validatedValue != null ? { validated: validatedValue } : {}),
      }),
    });
  }

  async function onSaveLine(l: Line, validatedValue?: boolean) {
    if (!selected) return;
    setBusy(l.id);
    try {
      await saveLine(l, validatedValue);
      await loadLines(selected.workforceId);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(null);
    }
  }

  async function unlockLine(l: Line) {
    if (!selected) return;
    setBusy(l.id);
    try {
      await api(`/chantiers/pointage/${l.id}`, { method: 'PUT', body: JSON.stringify({ validated: false }) });
      await loadLines(selected.workforceId);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setBusy(null);
    }
  }

  async function saveAllForWorker(validate: boolean) {
    if (!selected) return;
    const targets = lines.filter((l) => !l.validated && (validate || drafts[l.id]));
    if (!targets.length) return;
    setBusy('all');
    const failures: string[] = [];
    for (const l of targets) {
      try {
        await saveLine(l, validate ? true : undefined);
      } catch (err) {
        failures.push(`${formatDate(l.date)} : ${err instanceof Error ? err.message : t('common.error')}`);
      }
    }
    await loadLines(selected.workforceId);
    load();
    setBusy(null);
    if (failures.length) await appAlert(failures.join('\n'));
  }

  async function confirmDeleteLine() {
    if (!deleteLine || !deleteMotif.trim() || !selected) return;
    try {
      await api(`/chantiers/pointage/${deleteLine.id}`, {
        method: 'DELETE',
        body: JSON.stringify({ motif: deleteMotif.trim() }),
      });
      if (lineSelection.isSelected(deleteLine.id)) lineSelection.toggle(deleteLine);
      setDeleteLine(null);
      setDeleteMotif('');
      await loadLines(selected.workforceId);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  const visible = useMemo<SummaryRow[]>(() => {
    const s = q.trim().toLowerCase();
    const withId = items.map((i) => ({ ...i, id: i.workforceId }));
    if (!s) return withId;
    return withId.filter((i) =>
      `${i.workforce.firstName} ${i.workforce.lastName} ${i.workforce.reference || ''} ${i.workforce.category || ''}`
        .toLowerCase()
        .includes(s),
    );
  }, [items, q]);

  const lineTotals = useMemo(() => {
    let days = 0;
    let brut = 0;
    let advances = 0;
    let bonuses = 0;
    for (const l of lines) {
      const e = rowFor(l);
      const d = num(e.days);
      days += d;
      brut += d * (l.workforce.dailySalary || 0);
      advances += num(e.advance);
      bonuses += overtimePay(num(e.bonus), l.workforce.dailySalary || 0);
    }
    return { days, brut, advances, bonuses, remaining: Math.max(0, brut + bonuses - advances) };
  }, [lines, drafts]);

  const scopeLabel = [
    chantiers.find((c) => c.id === chantierId)?.name || t('msg.allSitesShort'),
    chantierId ? tranche || t('msg.allTranches') : null,
  ].filter(Boolean).join(' · ');

  function scopeFilters(): PrintFilter[] {
    return [
      [t('columns.chantier'), chantiers.find((c) => c.id === chantierId)?.name || t('msg.allSitesShort')],
      [t('fields.tranche'), chantierId ? tranche || t('msg.allTranches') : ''],
      [t('listPrint.period'), dateFrom || dateTo ? `${dateFrom ? formatDate(dateFrom) : '…'} → ${dateTo ? formatDate(dateTo) : '…'}` : ''],
    ];
  }

  function workerLabel(w: SummaryItem['workforce']) {
    return `${w.reference ? `${w.reference} — ` : ''}${w.firstName} ${w.lastName}`;
  }

  function printList() {
    const sum = (list: SummaryRow[], fn: (i: SummaryRow) => number) => list.reduce((s, i) => s + fn(i), 0);
    printRows<SummaryRow>({
      title: `${t('pages.attendance')} — ${t('pointageMgmt.byWorkerTab')}`,
      subtitle: scopeLabel,
      filters: [
        [t('listPrint.search'), q.trim()],
        ...scopeFilters(),
        [t('msg.validation'), validated === 'true' ? t('msg.validatedPlural') : validated === 'false' ? t('status.pending') : ''],
      ],
      columns: [
        { label: t('columns.worker'), value: (i) => `${workerLabel(i.workforce)}${i.workforce.category ? ` (${i.workforce.category})` : ''}` },
        { label: t('fields.phone1'), value: (i) => i.workforce.phone1 },
        { label: t('fields.phone2'), value: (i) => i.workforce.phone2 },
        {
          label: t('pointageMgmt.pointagesCount'),
          value: (i) => `${i.lines}${i.validatedLines < i.lines ? ` (${t('msg.pendingCount', { count: i.lines - i.validatedLines })})` : ''}`,
          align: 'right',
          total: (list) => String(sum(list, (i) => i.lines)),
        },
        { label: t('pointageMgmt.totalDaysWorked'), value: (i) => fmtDays(i.totalDays), align: 'right', total: (list) => fmtDays(sum(list, (i) => i.totalDays)) },
        { label: t('columns.bonus'), value: (i) => formatMad(i.bonuses), align: 'right', total: (list) => formatMad(sum(list, (i) => i.bonuses)) },
        { label: t('pointageMgmt.totalAdvances'), value: (i) => formatMad(i.advances), align: 'right', total: (list) => formatMad(sum(list, (i) => i.advances)) },
        { label: t('pointageMgmt.remainingToPay'), value: (i) => formatMad(i.remaining), align: 'right', total: (list) => formatMad(sum(list, (i) => i.remaining)) },
        { label: t('pointageMgmt.period'), value: (i) => `${formatDate(i.firstDate)} → ${formatDate(i.lastDate)}` },
      ],
      rows: selection.count ? selection.rows : visible,
      selectedCount: selection.count,
    });
  }

  function printLines() {
    if (!selected) return;
    const days = (l: Line) => num(rowFor(l).days);
    const rate = (l: Line) => l.workforce.dailySalary || 0;
    const advance = (l: Line) => num(rowFor(l).advance);
    const bonus = (l: Line) => num(rowFor(l).bonus);
    const sum = (list: Line[], fn: (l: Line) => number) => list.reduce((s, l) => s + fn(l), 0);
    const picked = lines.filter((l) => lineSelection.isSelected(l.id));
    printRows<Line>({
      title: `${t('pages.attendance')} — ${workerLabel(selected.workforce)}`,
      subtitle: scopeLabel,
      filters: [[t('columns.worker'), workerLabel(selected.workforce)], ...scopeFilters()],
      columns: [
        { label: t('columns.date'), value: (l) => formatDate(l.date) },
        ...(!chantierId ? [{ label: t('columns.chantier'), value: (l: Line) => l.chantier?.name }] : []),
        ...(!tranche ? [{ label: t('columns.tranche'), value: (l: Line) => l.tranche }] : []),
        { label: t('columns.days'), value: (l) => fmtDays(days(l)), align: 'right', total: (list) => fmtDays(sum(list, days)) },
        { label: t('columns.dailyRate'), value: (l) => formatMad(rate(l)), align: 'right' },
        { label: t('columns.advance'), value: (l) => formatMad(advance(l)), align: 'right', total: (list) => formatMad(sum(list, advance)) },
        { label: t('columns.bonus'), value: (l) => formatMad(bonus(l)), align: 'right', total: (list) => formatMad(sum(list, bonus)) },
        { label: t('columns.status'), value: (l) => (l.validated ? t('pointageMgmt.validated') : t('pointageMgmt.draft')) },
      ],
      rows: picked.length ? picked : lines,
      selectedCount: picked.length,
      extraHtml: (list) => {
        const remaining = sum(list, (l) => days(l) * rate(l)) + sum(list, bonus) - sum(list, advance);
        return `<p><span class="k">${escHtml(t('pointageMgmt.remainingToPay'))} :</span> ${escHtml(formatMad(remaining))}</p>`;
      },
    });
  }

  return (
    <div className="space-y-3">
      <div className="mac-filters-panel">
        <div className="mac-filters-row mac-filters-row-between">
          <div className="mac-filters-toolbar">
            <MacSearch value={q} onChange={setQ} placeholder={t('msg.searchWorker')} />
            {!hideSiteSelect && (
              <MacSelect
                value={chantierId}
                onChange={onChantierChange}
                options={[
                  { value: '', label: t('msg.allSitesShort') },
                  ...chantiers.map((c) => ({ value: c.id, label: c.name })),
                ]}
                className="w-48 shrink-0"
              />
            )}
            {chantierId && (
              <MacSelect
                value={tranche}
                onChange={onTrancheChange}
                options={[
                  { value: '', label: t('msg.allTranches') },
                  ...tranches.map((tr) => ({ value: tr.name, label: tr.name })),
                ]}
                className="w-44 shrink-0"
              />
            )}
            <MacDateInput value={dateFrom} onChange={setDateFrom} placeholder={t('msg.fromDate')} className="w-36 shrink-0" />
            <MacDateInput value={dateTo} onChange={setDateTo} placeholder={t('msg.toDate')} className="w-36 shrink-0" />
            <MacDateInput
              value={dateFrom && dateFrom === dateTo ? dateFrom : ''}
              onChange={(value) => { setDateFrom(value); setDateTo(value); }}
              placeholder={t('pointageMgmt.preciseDate')}
              className="w-36 shrink-0"
            />
            <MacSelect
              value={validated}
              onChange={setValidated}
              options={[
                { value: '', label: t('common.all') },
                { value: 'true', label: t('msg.validatedPlural') },
                { value: 'false', label: t('status.pending') },
              ]}
              className="w-36 shrink-0"
            />
          </div>
          <div className="mac-filters-actions">
            <Btn variant="secondary" icon={Printer} onClick={printList} disabled={loading}>
              {t('common.print')}
            </Btn>
          </div>
        </div>
      </div>

      <div className="mac-kpi-grid mac-kpi-grid-4">
        <KpiCard title={t('pointageMgmt.workers')} value={totals?.workers ?? 0} icon={Users} tone="violet" compact />
        <KpiCard title={t('pointageMgmt.totalDaysWorked')} value={fmtDays(totals?.totalDays ?? 0)} icon={Clock} tone="amber" compact />
        <KpiCard
          title={t('pointageMgmt.totalAdvances')}
          value={formatMad(totals?.advances ?? 0)}
          icon={Wallet}
          tone="emerald"
          compact
        />
        <KpiCard title={t('rental.toPay')} value={formatMad(Math.max(0, totals?.remaining ?? 0))} icon={Wallet} tone="coral" compact />
      </div>

      <SelectionBar selection={selection} onPrint={printList} />

      <Card padding={false}>
        {loading ? (
          <p className="p-6 text-[12px] text-gic-muted text-center">{t('common.loading')}</p>
        ) : visible.length === 0 ? (
          <EmptyState title={t('pointageMgmt.emptySummary')} />
        ) : (
          <TableWrap mac>
            <thead>
              <tr>
                <SelectAllTh selection={selection} rows={visible} />
                <Th mac>{t('columns.worker')}</Th>
                <Th mac>{t('pointageMgmt.pointagesCount')}</Th>
                <Th mac>{t('pointageMgmt.totalDaysWorked')}</Th>
                <Th mac>{t('columns.bonus')}</Th>
                <Th mac>{t('pointageMgmt.totalAdvances')}</Th>
                <Th mac>{t('rental.toPay')}</Th>
                <Th mac>{t('columns.status')}</Th>
                <Th mac>{t('pointageMgmt.period')}</Th>
                <Th mac className="mac-th-actions" aria-label={t('common.actions')} />
              </tr>
            </thead>
            <tbody>
              {visible.map((i) => (
                <tr key={i.workforceId} className="cursor-pointer hover:bg-black/[0.02]" onClick={() => openWorker(i)}>
                  <SelectTd selection={selection} row={i} />
                  <Td mac>
                    <span className="mac-table-ref">
                      {i.workforce.reference ? `${i.workforce.reference} — ` : ''}{i.workforce.firstName} {i.workforce.lastName}
                    </span>
                    {i.workforce.category && <span className="block text-[10px] text-gic-muted">{i.workforce.category}</span>}
                  </Td>
                  <Td mac className="mac-table-muted">
                    {i.lines}
                    {i.validatedLines < i.lines && (
                      <span className="ml-1 text-[10px] text-[#b25e00]">
                        ({t('msg.pendingCount', { count: i.lines - i.validatedLines })})
                      </span>
                    )}
                  </Td>
                  <Td mac className="font-medium">{fmtDays(i.totalDays)}</Td>
                  <Td mac className="mac-table-muted">{formatMad(i.bonuses)}</Td>
                  <Td mac className="text-gic-coral">{formatMad(i.advances)}</Td>
                  <Td mac className="font-medium">{formatMad(Math.max(0, i.remaining))}</Td>
                  <Td mac>
                    {(() => {
                      const state = payState(Math.max(0, i.remaining), i.advances, i.amountPaid || 0);
                      const chip = state === 'paid' ? 'mac-chip-green' : state === 'partial' ? 'mac-chip-orange' : state === 'none' ? 'mac-chip' : 'mac-chip-blue';
                      return <span className={`mac-chip ${chip}`}>{payStateLabel(state)}</span>;
                    })()}
                  </Td>
                  <Td mac className="mac-table-muted text-[11px]">
                    {formatDate(i.firstDate)} → {formatDate(i.lastDate)}
                  </Td>
                  <Td mac className="mac-td-actions">
                    {payableOf(i) > 0 && (
                      <Btn
                        variant="secondary"
                        icon={Banknote}
                        className="!py-1 !px-2 !text-[11px] !h-7 !bg-[#e9f8ee] !text-[#248a3d] hover:!bg-[#dff3e6]"
                        onClick={(e) => { e.stopPropagation(); openPay(i); }}
                      >
                        {t('actions.pay')}
                      </Btn>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Card>

      <Modal
        open={!!selected}
        size="lg"
        title={selected ? `${selected.workforce.firstName} ${selected.workforce.lastName} — ${scopeLabel}` : ''}
        onClose={closeWorker}
        footer={
          <>
            {selected && (
              <Link
                to={workforceDetailPathForCategory(selected.workforce.category, selected.workforce.id)}
                className="mr-auto text-[12px] text-[#007aff] hover:underline"
              >
                {t('pointageMgmt.openWorkerFile')}
              </Link>
            )}
            <Btn variant="secondary" icon={Printer} onClick={printLines} disabled={lines.length === 0}>
              {t('common.print')}
            </Btn>
            <Btn variant="secondary" onClick={closeWorker}>{t('common.close')}</Btn>
            {selected && payableOf(selected) > 0 && (
              <Btn icon={Banknote} onClick={() => openPay(selected)}>{t('actions.pay')}</Btn>
            )}
            <Btn
              variant="secondary"
              icon={Save}
              onClick={() => saveAllForWorker(false)}
              disabled={!!busy || Object.keys(drafts).length === 0}
            >
              {t('actions.saveAll')}
            </Btn>
            <Btn
              icon={CheckCircle}
              onClick={() => saveAllForWorker(true)}
              disabled={!!busy || !lines.some((l) => !l.validated)}
            >
              {t('pointageMgmt.validateAllForWorker')}
            </Btn>
          </>
        }
      >
        {linesLoading && !lines.length ? (
          <p className="py-6 text-[12px] text-gic-muted text-center">{t('common.loading')}</p>
        ) : lines.length === 0 ? (
          <EmptyState title={t('msg.emptyAttendance')} />
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[12px]">
              <div className="rounded-lg bg-black/[0.03] px-3 py-2">
                <p className="text-[10px] text-gic-muted uppercase">{t('pointageMgmt.totalDaysWorked')}</p>
                <p className="font-semibold">{fmtDays(lineTotals.days)}</p>
              </div>
              <div className="rounded-lg bg-black/[0.03] px-3 py-2">
                <p className="text-[10px] text-gic-muted uppercase">{t('pointageMgmt.totalAdvances')}</p>
                <p className="font-semibold text-gic-coral">{formatMad(lineTotals.advances)}</p>
              </div>
              <div className="rounded-lg bg-black/[0.03] px-3 py-2">
                <p className="text-[10px] text-gic-muted uppercase">{t('columns.paid')}</p>
                <p className="font-semibold">{formatMad(selected?.amountPaid || 0)}</p>
              </div>
              <div className="rounded-lg bg-black/[0.03] px-3 py-2">
                <p className="text-[10px] text-gic-muted uppercase">{t('rental.toPay')}</p>
                <p className="font-semibold">{formatMad(Math.max(0, lineTotals.remaining - (selected?.amountPaid || 0)))}</p>
              </div>
            </div>
            {(selected?.payments || []).length > 0 && (
              <div>
                <p className="mb-1 text-[12px] font-semibold">{t('columns.paid')}</p>
                <ul className="space-y-1 text-[12px]">
                  {(selected?.payments || []).map((payment, index) => (
                    <li key={payment.id || payment.recordId || `${payment.paidAt || ''}-${index}`} className="flex items-center justify-between gap-3">
                      <span>
                        {payment.tranche || t('msg.wholeSite')}
                        {payment.paidAt ? ` · ${formatDate(payment.paidAt)}` : ''}
                        {payment.paymentMode === 'virement' ? ` · ${t('fields.modeTransfer')}` : payment.paymentMode === 'cheque' ? ` · ${t('fields.modeCheck')}` : payment.paymentMode === 'versement' ? ` · ${t('fields.modeVersement')}` : payment.paymentMode ? ` · ${t('fields.modeCash')}` : ''}
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="font-medium">{formatMad(payment.amount)}</span>
                        {(payment.id || payment.recordId) && (
                          <span className="mac-actions">
                            <MacActionBtn icon={Pencil} tone="blue" title={t('actions.editPayment')} onClick={() => openEditPayment(payment)} />
                            <MacActionBtn icon={Trash2} tone="red" title={t('actions.deletePayment')} onClick={() => void deletePayment(payment)} />
                          </span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <SelectionBar selection={lineSelection} onPrint={printLines} />
            <div className="overflow-x-auto">
              <TableWrap mac>
                <thead>
                  <tr>
                    <SelectAllTh selection={lineSelection} rows={lines} />
                    <Th mac>{t('columns.date')}</Th>
                    {!chantierId && <Th mac>{t('columns.chantier')}</Th>}
                    {!tranche && <Th mac>{t('columns.tranche')}</Th>}
                    <Th mac>{t('columns.days')}</Th>
                    <Th mac>{t('columns.dailyRate')}</Th>
                    <Th mac>{t('columns.advance')}</Th>
                    <Th mac>{t('columns.bonus')}</Th>
                    <Th mac>{t('rental.toPay')}</Th>
                    <Th mac>{t('columns.status')}</Th>
                    <Th mac className="mac-th-actions" aria-label={t('common.actions')} />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l) => {
                    const e = rowFor(l);
                    const locked = l.validated;
                    const dirty = !!drafts[l.id];
                    return (
                      <tr key={l.id} className={locked ? 'bg-gic-emerald-soft/20' : dirty ? 'bg-[#007aff]/[0.03]' : ''}>
                        <SelectTd selection={lineSelection} row={l} />
                        <Td mac className="mac-table-muted whitespace-nowrap">{formatDate(l.date)}</Td>
                        {!chantierId && <Td mac className="mac-table-muted">{l.chantier?.name || '—'}</Td>}
                        {!tranche && <Td mac className="mac-table-muted">{l.tranche || '—'}</Td>}
                        <Td mac>
                          <input
                            className={cellClass(locked)}
                            type="number"
                            min={0}
                            step={DAY_STEP}
                            readOnly={locked}
                            value={e.days}
                            onChange={(ev) => patch(l, { days: ev.target.value })}
                          />
                        </Td>
                        <Td mac className="mac-table-muted">{formatMad(l.workforce.dailySalary || 0)}</Td>
                        <Td mac>
                          <input
                            className={cellClass(locked)}
                            type="number"
                            min={0}
                            step="0.01"
                            readOnly={locked}
                            value={e.advance}
                            onChange={(ev) => patch(l, { advance: ev.target.value })}
                          />
                        </Td>
                        <Td mac>
                          <input
                            className={cellClass(locked)}
                            type="number"
                            min={0}
                            step="0.01"
                            readOnly={locked}
                            title={t('msg.overtimeFormula')}
                            value={e.bonus}
                            onChange={(ev) => patch(l, { bonus: ev.target.value })}
                          />
                          <span className="block text-[10px] text-gic-muted">{formatMad(overtimePay(num(e.bonus), lineWage(l, e).rate))}</span>
                        </Td>
                        <Td mac className="font-medium">
                          {formatMad(amountDue(lineWage(l, e).sum, num(e.advance), overtimePay(num(e.bonus), lineWage(l, e).rate)))}
                        </Td>
                        <Td mac>
                          {(() => {
                            const due = amountDue(lineWage(l, e).sum, num(e.advance), overtimePay(num(e.bonus), lineWage(l, e).rate));
                            const state = payState(due, num(e.advance));
                            const chip = state === 'paid' ? 'mac-chip-green' : state === 'partial' ? 'mac-chip-orange' : state === 'none' ? 'mac-chip' : 'mac-chip-blue';
                            return (
                              <>
                                <span className={`mac-chip ${chip}`}>{payStateLabel(state)}</span>
                                <span className="mt-0.5 block text-[10px] text-gic-muted">{locked ? t('pointageMgmt.validated') : t('pointageMgmt.draft')}</span>
                              </>
                            );
                          })()}
                        </Td>
                        <Td mac className="mac-td-actions">
                          <div className="mac-actions">
                            {!locked && (
                              <MacActionBtn
                                icon={Save}
                                tone="blue"
                                title={t('common.save')}
                                disabled={!!busy || !dirty}
                                onClick={() => onSaveLine(l)}
                              />
                            )}
                            {!locked ? (
                              <MacActionBtn
                                icon={CheckCircle}
                                tone="green"
                                title={t('actions.validate')}
                                disabled={!!busy}
                                onClick={() => onSaveLine(l, true)}
                              />
                            ) : (
                              <MacActionBtn
                                icon={Lock}
                                tone="orange"
                                title={t('actions.editInList')}
                                disabled={!!busy}
                                onClick={() => unlockLine(l)}
                              />
                            )}
                            <MacActionBtn
                              icon={Trash2}
                              tone="red"
                              title={t('common.delete')}
                              disabled={!!busy}
                              onClick={() => { setDeleteLine(l); setDeleteMotif(''); }}
                            />
                          </div>
                        </Td>
                      </tr>
                    );
                  })}
                </tbody>
              </TableWrap>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={!!payTarget}
        title={t('actions.pay')}
        onClose={() => setPayTarget(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setPayTarget(null)}>{t('common.cancel')}</Btn>
            <Btn form="pay-worker-form" type="submit" disabled={paying}>
              {paying ? t('common.inProgress') : t('actions.confirmPayment')}
            </Btn>
          </>
        }
      >
        {payTarget && (
          <form id="pay-worker-form" onSubmit={confirmPay} className="space-y-3">
            <p className="text-[12px] text-gic-muted">
              {payTarget.workforce.firstName} {payTarget.workforce.lastName} · {t('rental.toPay')} {formatMad(payableOf(payTarget))}
            </p>
            <Input
              label={t('fields.amountMad')}
              type="number"
              min="0"
              step="0.01"
              max={payableOf(payTarget)}
              value={payAmount}
              onChange={(e) => {
                const next = Number(e.target.value);
                const cap = payableOf(payTarget);
                if (e.target.value === '' || !Number.isFinite(next)) {
                  setPayAmount(e.target.value);
                  return;
                }
                setPayAmount(next > cap ? String(cap) : e.target.value);
              }}
              required
            />
            <div className="w-40">
              <p className="mb-1 text-[11px] font-medium text-gic-muted">{t('columns.date')}</p>
              <MacDateInput value={payDate} onChange={setPayDate} placeholder={t('columns.date')} />
            </div>
            <BankAccountField value={payAccount} onChange={setPayAccount} />
            <Select label={t('fields.mode')} value={payMode} onChange={(e) => setPayMode(e.target.value)}>
              <option value="especes">{t('fields.modeCash')}</option>
              <option value="virement">{t('fields.modeTransfer')}</option>
              <option value="cheque">{t('fields.modeCheck')}</option>
              <option value="versement">{t('fields.modeVersement')}</option>
            </Select>
            <Textarea label={t('fields.remark')} value={payRemark} onChange={(e) => setPayRemark(e.target.value)} rows={2} />
            <p className="text-[11px] text-gic-muted">{t('msg.debitBalanceHint')}</p>
          </form>
        )}
      </Modal>

      <Modal
        open={!!editPay}
        title={t('actions.editPayment')}
        onClose={() => setEditPay(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setEditPay(null)}>{t('common.cancel')}</Btn>
            <Btn form="edit-pointage-payment" type="submit" disabled={editBusy}>{editBusy ? t('common.inProgress') : t('common.save')}</Btn>
          </>
        }
      >
        {editPay && (
          <form id="edit-pointage-payment" onSubmit={saveEditedPayment} className="space-y-3">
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

      <Modal
        open={!!deleteLine}
        title={t('msg.deleteAttendance')}
        onClose={() => setDeleteLine(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setDeleteLine(null)}>{t('common.cancel')}</Btn>
            <Btn variant="danger" onClick={confirmDeleteLine} disabled={!deleteMotif.trim()}>{t('common.delete')}</Btn>
          </>
        }
      >
        <textarea
          className="w-full h-24 rounded-xl border border-gic-border p-3 text-[12px]"
          placeholder={t('msg.motifPlaceholder')}
          value={deleteMotif}
          onChange={(e) => setDeleteMotif(e.target.value)}
        />
      </Modal>
    </div>
  );
}
