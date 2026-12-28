import { escHtml } from '../lib/companyPrint';
import { appAlert, appConfirm } from '../lib/dialog';
import { fetchAllRows, printRows, type PrintColumn } from '../lib/listPrint';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Download, Printer, Eye, Wallet, Users, Clock, Banknote,
  SlidersHorizontal, Check, ArrowUp, ArrowDown, Pencil, Trash2,
} from 'lucide-react';
import { BankAccountField } from '../components/BankAccountField';
import { api, downloadCsv, fetchChantierList, formatDate, formatMad, type PaginatedResponse } from '../lib/api';
import {
  Btn, Card, EmptyState, Input, KpiCard, MacActionBtn, MacDateInput, MacSearch, MacSelect,
  Modal, PageHeader, Pagination, Select, StatusPill, TableWrap, Tabs, Td, Textarea, Th,
} from '../components/ui';
import { SelectAllTh, SelectTd, SelectionBar } from '../components/RowSelection';
import { useRowSelection } from '../hooks/useRowSelection';
import { useI18n } from '../i18n/I18nContext';
import {
  scopeQueryParams,
  workforceDetailPathForCategory,
  type WorkforceScope,
} from '../lib/workforceScope';

type SortOrder = 'asc' | 'desc';

type SalaryRow = {
  id: string;
  firstName: string;
  lastName: string;
  phone1?: string | null;
  phone2?: string | null;
  category?: string;
  groupe?: string;
  dailySalary: number;
  monthlySalary?: number;
  salaryPeriod?: string;
  bankName?: string | null;
  rib?: string | null;
  declared: boolean;
  chantier?: { id: string; name: string } | null;
  salary: {
    totalDays: number;
    advances: number;
    bonuses: number;
    brut: number;
    net: number;
    netDue: number;
    amountPaid: number;
    remaining: number;
    status: string;
    pointageCount: number;
    payrollId?: string | null;
    salaryPeriod?: string;
    coverageReview?: 'manual' | null;
  };
};

type Stats = {
  totalWorkers: number;
  withPointage: number;
  totalDays: number;
  totalBrut: number;
  totalNet: number;
  totalAdvances: number;
  totalBonuses: number;
  totalPaid: number;
  totalRemaining: number;
};

const PAGE_SIZE = 20;

type PayFilter = '' | 'a_payer' | 'paye' | 'partiel';

type SalaryPayment = {
  id: string | null;
  recordId: string;
  amount: number;
  paidAt?: string | null;
  paymentMode?: string | null;
  remark?: string | null;
  legacy?: boolean;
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

export default function SalairesPage({
  embedded = false,
  mode = 'main_oeuvre',
  lockChantierId = '',
}: {
  embedded?: boolean;
  mode?: WorkforceScope;
  lockChantierId?: string;
}) {
  const { t } = useI18n();
  const PAY_TABS: { id: PayFilter; label: string }[] = [
    { id: '', label: t('common.all') },
    { id: 'a_payer', label: t('rental.toPay') },
    { id: 'paye', label: t('rental.paid') },
    { id: 'partiel', label: t('status.partial') },
  ];
  const isChauffeur = mode === 'chauffeur';
  const isAll = mode === 'all';
  const showCategory = isAll || mode === 'main_oeuvre';
  const scopeParams = scopeQueryParams(mode);
  const navigate = useNavigate();
  const [items, setItems] = useState<SalaryRow[]>([]);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<Stats>({
    totalWorkers: 0, withPointage: 0, totalDays: 0, totalBrut: 0, totalNet: 0,
    totalAdvances: 0, totalBonuses: 0, totalPaid: 0, totalRemaining: 0,
  });
  const [dateFrom, setDateFrom] = useState(monthStartISO);
  const [dateTo, setDateTo] = useState(todayISO);
  const [q, setQ] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [activeFilter, setActiveFilter] = useState('true');
  const [sort, setSort] = useState('lastName');
  const [order, setOrder] = useState<SortOrder>('asc');
  const [chantierFilter, setChantierFilter] = useState(lockChantierId);
  const [chantiers, setChantiers] = useState<{ id: string; name: string }[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const filtersRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [payFilter, setPayFilter] = useState<PayFilter>('');
  const [categories, setCategories] = useState<string[]>([]);
  const [payOpen, setPayOpen] = useState<SalaryRow | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMode, setPayMode] = useState('especes');
  const [payAccount, setPayAccount] = useState('');
  const [payLoading, setPayLoading] = useState(false);
  const [payError, setPayError] = useState('');
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkLines, setBulkLines] = useState<{ id: string; name: string; max: number; amount: string; coverageReview?: 'manual' | null }[]>([]);
  const [historyRow, setHistoryRow] = useState<SalaryRow | null>(null);
  const [historyItems, setHistoryItems] = useState<SalaryPayment[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [editPay, setEditPay] = useState<SalaryPayment | null>(null);
  const [editAmount, setEditAmount] = useState('');
  const [editDate, setEditDate] = useState('');
  const [editMode, setEditMode] = useState('especes');
  const [editRemark, setEditRemark] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const selection = useRowSelection<SalaryRow>();

  function buildQuery(pageNum = page, overrides?: {
    q?: string; category?: string; active?: string; sort?: string; order?: SortOrder;
    dateFrom?: string; dateTo?: string; chantierId?: string; payStatus?: PayFilter;
  }) {
    const qs = new URLSearchParams();
    const df = overrides?.dateFrom ?? dateFrom;
    const dt = overrides?.dateTo ?? dateTo;
    const query = overrides?.q ?? q;
    const cat = overrides?.category ?? categoryFilter;
    const active = overrides?.active ?? activeFilter;
    const sortVal = overrides?.sort ?? sort;
    const orderVal = overrides?.order ?? order;
    const chantierId = overrides?.chantierId ?? chantierFilter;
    const payStatus = overrides?.payStatus ?? payFilter;
    if (df) qs.set('dateFrom', df);
    if (dt) qs.set('dateTo', dt);
    if (query) qs.set('q', query);
    if (!isChauffeur && !isAll && cat) qs.set('category', cat);
    if (scopeParams.category) qs.set('category', scopeParams.category);
    if (scopeParams.excludeCategory) qs.set('excludeCategory', scopeParams.excludeCategory);
    if (active) qs.set('active', active);
    if (chantierId) qs.set('chantierId', chantierId);
    if (payStatus) qs.set('payStatus', payStatus);
    qs.set('sort', sortVal);
    qs.set('order', orderVal);
    qs.set('page', String(pageNum));
    qs.set('limit', String(PAGE_SIZE));
    return qs;
  }

  function buildStatsQuery(overrides?: {
    q?: string; category?: string; active?: string;
    dateFrom?: string; dateTo?: string; chantierId?: string; payStatus?: PayFilter;
  }) {
    const qs = new URLSearchParams();
    const df = overrides?.dateFrom ?? dateFrom;
    const dt = overrides?.dateTo ?? dateTo;
    const query = overrides?.q ?? q;
    const cat = overrides?.category ?? categoryFilter;
    const active = overrides?.active ?? activeFilter;
    const chantierId = overrides?.chantierId ?? chantierFilter;
    const payStatus = overrides?.payStatus ?? payFilter;
    if (df) qs.set('dateFrom', df);
    if (dt) qs.set('dateTo', dt);
    if (query) qs.set('q', query);
    if (!isChauffeur && !isAll && cat) qs.set('category', cat);
    if (scopeParams.category) qs.set('category', scopeParams.category);
    if (scopeParams.excludeCategory) qs.set('excludeCategory', scopeParams.excludeCategory);
    if (active) qs.set('active', active);
    if (chantierId) qs.set('chantierId', chantierId);
    if (payStatus) qs.set('payStatus', payStatus);
    return qs;
  }

  function load(pageNum = page, overrides?: Parameters<typeof buildQuery>[1]) {
    setLoading(true);
    setError('');
    Promise.all([
      api<PaginatedResponse<SalaryRow>>(`/chantiers/salaries?${buildQuery(pageNum, overrides)}`),
      api<Stats>(`/chantiers/salaries/stats?${buildStatsQuery(overrides)}`),
    ])
      .then(([res, st]) => {
        setItems(res.items);
        setPage(res.page);
        setPages(res.pages);
        setTotal(res.total);
        setStats(st);
        const cats = [...new Set(res.items.map((r) => r.category).filter(Boolean))] as string[];
        if (cats.length) setCategories((prev) => [...new Set([...prev, ...cats])]);
      })
      .catch((err) => setError(err instanceof Error ? err.message : t('msg.serverError')))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load(1);
    api<{ categories: string[] }>(`/chantiers/workforce/stats?${new URLSearchParams(scopeParams)}`)
      .then((s) => setCategories(s.categories || []))
      .catch(() => {});
    fetchChantierList<{ id: string; name: string }>().then(setChantiers).catch(() => {});
    selection.clear();
  }, [mode]);

  useEffect(() => {
    load(1);
    setPage(1);
  }, [sort, order]);

  function toggleOrder() {
    setOrder((o) => (o === 'asc' ? 'desc' : 'asc'));
  }

  function openDetail(row: SalaryRow) {
    const qs = new URLSearchParams();
    if (dateFrom) qs.set('dateFrom', dateFrom);
    if (dateTo) qs.set('dateTo', dateTo);
    navigate(`/salaires/${row.id}?${qs}`);
  }

  function openPay(row: SalaryRow, e?: React.MouseEvent) {
    e?.stopPropagation();
    setPayOpen(row);
    setPayError('');
    setPayAmount(String(row.salary.remaining > 0 ? row.salary.remaining : row.salary.netDue));
    setPayMode('especes');
    setPayAccount('');
  }

  function payableOf(row: SalaryRow) {
    return row.salary.netDue > 0 && row.salary.remaining > 0 ? row.salary.remaining : 0;
  }

  function openBulkPay() {
    const lines = selection.rows
      .filter((row) => payableOf(row) > 0)
      .map((row) => ({
        id: row.id,
        name: `${row.firstName} ${row.lastName}`,
        max: payableOf(row),
        amount: String(payableOf(row)),
        coverageReview: row.salary.coverageReview,
      }));
    if (!lines.length) {
      void appAlert(t('pages.salaryPayNone'));
      return;
    }
    setBulkLines(lines);
    setPayMode('especes');
    setPayAccount('');
    setPayError('');
    setBulkOpen(true);
  }

  function bulkTotal() {
    return bulkLines.reduce((sum, line) => sum + (Number(line.amount) || 0), 0);
  }

  async function confirmBulkPay(e: React.FormEvent) {
    e.preventDefault();
    const ready = bulkLines.filter((line) => Number(line.amount) > 0);
    if (!ready.length) return;
    if (ready.some((line) => Number(line.amount) > line.max + 0.001)) {
      setPayError(t('msg.paymentError'));
      return;
    }
    if (!payAccount) {
      setPayError(t('fields.selectBankAccount'));
      return;
    }
    setPayLoading(true);
    setPayError('');
    const d = new Date(`${dateFrom}T12:00:00`);
    const paid = new Set<string>();
    try {
      for (const line of ready) {
        await api(`/chantiers/salaries/${line.id}/pay`, {
          method: 'POST',
          body: JSON.stringify({
            periodYear: d.getFullYear(),
            periodMonth: d.getMonth() + 1,
            amount: Number(line.amount),
            paymentMode: payMode,
            cashAccountId: payAccount,
            dateFrom,
            dateTo,
            clientRequestId: crypto.randomUUID(),
            ...((lockChantierId || chantierFilter) ? { chantierId: lockChantierId || chantierFilter } : {}),
          }),
        });
        paid.add(line.id);
      }
      setBulkOpen(false);
      selection.clear();
      load(page);
    } catch (err) {
      setBulkLines((current) => current.filter((line) => !paid.has(line.id)));
      setPayError(err instanceof Error ? err.message : t('msg.paymentError'));
      if (paid.size) load(page);
    } finally {
      setPayLoading(false);
    }
  }

  async function confirmPay(e: React.FormEvent) {
    e.preventDefault();
    if (!payOpen) return;
    const amount = Number(payAmount);
    if (!Number.isFinite(amount) || amount <= 0) return;
    if (!payAccount) {
      setPayError(t('fields.selectBankAccount'));
      return;
    }
    setPayLoading(true);
    try {
      const d = new Date(`${dateFrom}T12:00:00`);
      await api(`/chantiers/salaries/${payOpen.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          periodYear: d.getFullYear(),
          periodMonth: d.getMonth() + 1,
          amount,
          paymentMode: payMode,
          cashAccountId: payAccount,
          dateFrom,
          dateTo,
          clientRequestId: crypto.randomUUID(),
          ...((lockChantierId || chantierFilter) ? { chantierId: lockChantierId || chantierFilter } : {}),
        }),
      });
      setPayOpen(null);
      setPayError('');
      load(page);
    } catch (err) {
      setPayError(err instanceof Error ? err.message : t('msg.paymentError'));
    } finally {
      setPayLoading(false);
    }
  }

  function paymentPeriod() {
    const d = new Date(`${dateFrom}T12:00:00`);
    return { periodYear: d.getFullYear(), periodMonth: d.getMonth() + 1 };
  }

  async function openHistory(row: SalaryRow) {
    setHistoryRow(row);
    setHistoryLoading(true);
    try {
      const { periodYear, periodMonth } = paymentPeriod();
      const qs = new URLSearchParams({
        periodYear: String(periodYear),
        periodMonth: String(periodMonth),
      });
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);
      const site = lockChantierId || chantierFilter;
      if (site) qs.set('chantierId', site);
      const res = await api<{ items: SalaryPayment[] }>(`/chantiers/salaries/${row.id}/payments?${qs}`);
      setHistoryItems(res.items || []);
    } catch (err) {
      setHistoryItems([]);
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setHistoryLoading(false);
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
    if (!editPay || !historyRow) return;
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
      await openHistory(historyRow);
      load(page);
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('msg.paymentError'));
    } finally {
      setEditBusy(false);
    }
  }

  async function deletePayment(payment: SalaryPayment) {
    if (!historyRow) return;
    if (!(await appConfirm(t('siteOps.payDeleteEvent'), { danger: true, title: t('actions.deletePayment') }))) return;
    setEditBusy(true);
    try {
      if (payment.id) {
        await api(`/chantiers/salaries/payments/${payment.id}`, { method: 'DELETE' });
      } else {
        await api(`/chantiers/salaries/records/${payment.recordId}`, { method: 'DELETE' });
      }
      await openHistory(historyRow);
      load(page);
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setEditBusy(false);
    }
  }

  useEffect(() => {
    if (!showFilters) return;
    function onClick(e: MouseEvent) {
      if (filtersRef.current && !filtersRef.current.contains(e.target as Node)) setShowFilters(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setShowFilters(false);
    }
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [showFilters]);

  function exportCsv() {
    downloadCsv(`/chantiers/salaries/export/csv?${buildStatsQuery()}`, exportName);
  }

  function isMonthly(r: SalaryRow) {
    return r.salaryPeriod === 'mois' || r.salary?.salaryPeriod === 'mois';
  }

  function printList() {
    const chantier = chantiers.find((c) => c.id === chantierFilter);
    const money = (label: string, pick: (r: SalaryRow) => number): PrintColumn<SalaryRow> => ({
      label,
      value: (r) => formatMad(pick(r)),
      align: 'right',
      total: (rows) => formatMad(rows.reduce((s, r) => s + Number(pick(r) || 0), 0)),
    });
    printRows<SalaryRow>({
      title: pageTitle,
      filters: [
        [t('listPrint.search'), q],
        [t('listPrint.period'), (dateFrom || dateTo) && `${dateFrom ? formatDate(dateFrom) : '…'} → ${dateTo ? formatDate(dateTo) : '…'}`],
        [t('actions.payment'), payFilter && PAY_TABS.find((p) => p.id === payFilter)?.label],
        [t('listPrint.status'), activeFilters.find((f) => f.id === activeFilter)?.label],
        [t('fields.category'), showCategory && categoryFilter],
        [t('fields.chantier'), chantierFilter && (chantier?.name ?? chantierFilter)],
        [t('listPrint.sort'), `${sortOptions.find((o) => o.value === sort)?.label ?? sort} (${order === 'asc' ? t('msg.ascending') : t('msg.descending')})`],
      ],
      columns: [
        {
          label: personLabel,
          value: (r) => [
            `${r.firstName} ${r.lastName}`,
            r.chantier?.name,
            isMonthly(r) && r.bankName ? `${r.bankName}${r.rib ? ` · ${r.rib}` : ''}` : '',
          ].filter(Boolean).join(' — '),
        },
        { label: t('fields.phone1'), value: (r) => r.phone1 },
        { label: t('fields.phone2'), value: (r) => r.phone2 },
        ...(showCategory ? [{ label: t('columns.category'), value: (r: SalaryRow) => r.category }] : []),
        { label: t('columns.mode'), value: (r) => (isMonthly(r) ? t('columns.month') : t('msg.periodDay')) },
        { label: t('columns.salary'), value: (r) => formatMad(isMonthly(r) ? (r.monthlySalary || r.salary.brut) : r.dailySalary), align: 'right' },
        { label: t('columns.workDays'), value: (r) => (isMonthly(r) ? '' : r.salary.totalDays.toFixed(2)), align: 'right' },
        money(t('columns.bonuses'), (r) => r.salary.bonuses),
        money(t('columns.advances'), (r) => r.salary.advances),
        money(t('columns.netDue'), (r) => r.salary.netDue),
        money(t('columns.paid'), (r) => r.salary.amountPaid),
        {
          label: t('columns.remaining'),
          value: (r) => (r.salary.remaining > 0 ? formatMad(r.salary.remaining) : ''),
          align: 'right',
          total: (rows) => formatMad(rows.reduce((s, r) => s + Math.max(0, Number(r.salary.remaining || 0)), 0)),
        },
        { label: t('columns.status'), value: (r) => (r.salary.status ?? '').replace(/_/g, ' ') },
        { label: t('columns.pointageShort'), value: (r) => (isMonthly(r) ? '' : r.salary.pointageCount), align: 'center' },
      ],
      extraHtml: () => `<p class="muted">${escHtml(t('msg.salaryFormulaHint'))}</p>`,
      rows: selection.count ? selection.rows : () => fetchAllRows<SalaryRow>('/chantiers/salaries', buildQuery(1)),
      selectedCount: selection.count,
    });
  }

  const sortOptions = [
    { value: 'lastName', label: t('columns.name') },
    { value: 'net', label: t('columns.netDue') },
    { value: 'totalDays', label: t('fields.daysCount') },
    { value: 'dailySalary', label: t('fields.dailySalaryShort') },
  ];

  const activeFilters = [
    { id: 'true', label: t('kpi.active') },
    { id: 'false', label: t('status.inactives') },
    { id: '', label: t('common.all') },
  ];

  const hasActiveFilters = activeFilter !== 'true' || (!isChauffeur && !!categoryFilter) || (!lockChantierId && !!chantierFilter);
  const exportName = isChauffeur ? 'salaires-chauffeurs-gic.csv' : 'salaires-gic.csv';

  function switchPayFilter(next: PayFilter) {
    setPayFilter(next);
    setPage(1);
    load(1, { payStatus: next });
  }

  const personLabel = isChauffeur ? t('create.driver') : isAll ? t('tabs.personnel') : t('columns.worker');
  const pageTitle = isChauffeur ? t('pages.salariesDrivers') : isAll ? t('pages.salariesAll') : t('pages.salariesWorkforce');
  const pageSubtitle = isChauffeur
    ? t('pages.salariesDriversSubtitle')
    : isAll
      ? t('pages.salariesAllSubtitle')
      : t('pages.salariesWorkforceSubtitle');

  return (
    <div className={embedded ? 'space-y-4' : 'space-y-0'}>
      {!embedded && (
      <PageHeader
        mac
        title={pageTitle}
        subtitle={pageSubtitle}
        actions={
          <>
            <Link to="/pointage"><Btn variant="secondary" icon={Clock}>{t('pages.attendance')}</Btn></Link>
            <Btn variant="secondary" icon={Download} onClick={exportCsv}>{t('common.export')}</Btn>
            <div className="mac-action-group">
              <MacActionBtn icon={Printer} tone="gray" title={t('common.print')} onClick={printList} />
            </div>
          </>
        }
      />
      )}

      {embedded && (
        <div className="flex flex-wrap gap-2 mb-2">
          {!lockChantierId && <Link to="/pointage"><Btn variant="secondary" icon={Clock}>{t('pages.attendance')}</Btn></Link>}
          <Btn variant="secondary" icon={Download} onClick={exportCsv}>{t('common.export')}</Btn>
          <MacActionBtn icon={Printer} tone="gray" title={t('common.print')} onClick={printList} />
        </div>
      )}

      <div className="mac-kpi-grid mac-kpi-grid-4">
        <KpiCard title={isAll ? t('tabs.personnel') : isChauffeur ? t('pages.drivers') : t('tabs.workers')} value={stats.totalWorkers} icon={Users} tone="violet" delta={t('msg.withPointage', { count: stats.withPointage })} deltaTone="muted" />
        <KpiCard
          title={t('columns.netDue')}
          value={formatMadCompact(stats.totalNet)}
          icon={Wallet}
          tone="coral"
          compact
          delta={t('msg.advancesDelta', { amount: formatMadCompact(stats.totalAdvances) })}
          deltaTone="muted"
        />
        <KpiCard
          title={t('columns.paid')}
          value={formatMadCompact(stats.totalPaid)}
          icon={Banknote}
          tone="emerald"
          compact
          delta={t('msg.remainingDelta', { amount: formatMadCompact(stats.totalRemaining) })}
          deltaTone="muted"
        />
      </div>

      <Card className="mb-4">
        <Tabs mac active={payFilter} onChange={(id) => switchPayFilter(id as PayFilter)} tabs={PAY_TABS} />
      </Card>

      <div className={`mac-filters-panel${showFilters ? ' mac-filters-panel-open' : ''}`}>
        <div className="mac-filters-row">
          <div className="mac-filters-toolbar">
            <MacSearch
              value={q}
              onChange={setQ}
              onSubmit={() => { setPage(1); load(1); }}
              placeholder={t('msg.searchWorker')}
            />
            <MacDateInput value={dateFrom} onChange={setDateFrom} placeholder={t('msg.fromDate')} className="w-36 shrink-0"  onSubmit={() => { setPage(1); load(1); }}/>
            <MacDateInput value={dateTo} onChange={setDateTo} placeholder={t('msg.toDate')} className="w-36 shrink-0"  onSubmit={() => { setPage(1); load(1); }}/>
            <div className="flex items-center gap-1 shrink-0">
              <MacSelect
                value={sort}
                onChange={setSort}
                options={sortOptions}
                className="w-40"
              />
              <MacActionBtn
                icon={order === 'asc' ? ArrowUp : ArrowDown}
                tone="gray"
                title={order === 'asc' ? t('msg.ascending') : t('msg.descending')}
                onClick={toggleOrder}
              />
            </div>
            <div ref={filtersRef} className="relative shrink-0 z-50">
              <Btn
                variant="secondary"
                icon={SlidersHorizontal}
                title={t('common.filters')}
                aria-label={t('common.filters')}
                className={`!px-2 !py-2 relative${hasActiveFilters ? ' ring-1 ring-[#007aff]/40' : ''}`}
                onClick={() => setShowFilters((v) => !v)}
              >
                {hasActiveFilters && <span className="mac-filter-dot" aria-hidden />}
              </Btn>
              {showFilters && (
                <div className="mac-filter-menu" role="menu">
                  <p className="mac-filter-menu-section">{t('common.status')}</p>
                  {activeFilters.map((f) => (
                    <button
                      key={f.id || 'all-active'}
                      type="button"
                      role="menuitem"
                      className={`mac-filter-menu-item${activeFilter === f.id ? ' mac-filter-menu-item-active' : ''}`}
                      onClick={() => {
                        setActiveFilter(f.id);
                        setPage(1);
                        load(1, { active: f.id });
                      }}
                    >
                      <span>{f.label}</span>
                      {activeFilter === f.id && <Check size={13} strokeWidth={2.5} className="mac-filter-menu-check" />}
                    </button>
                  ))}
                  {categories.length > 0 && showCategory && (
                    <>
                      <div className="mac-filter-menu-sep" />
                      <p className="mac-filter-menu-section">{t('fields.category')}</p>
                      <button
                        type="button"
                        role="menuitem"
                        className={`mac-filter-menu-item${categoryFilter === '' ? ' mac-filter-menu-item-active' : ''}`}
                        onClick={() => {
                          setCategoryFilter('');
                          setPage(1);
                          load(1, { category: '' });
                        }}
                      >
                        <span>{t('msg.allFeminine')}</span>
                        {categoryFilter === '' && <Check size={13} strokeWidth={2.5} className="mac-filter-menu-check" />}
                      </button>
                      {categories.map((c) => (
                        <button
                          key={c}
                          type="button"
                          role="menuitem"
                          className={`mac-filter-menu-item${categoryFilter === c ? ' mac-filter-menu-item-active' : ''}`}
                          onClick={() => {
                            setCategoryFilter(c);
                            setPage(1);
                            load(1, { category: c });
                          }}
                        >
                          <span>{c}</span>
                          {categoryFilter === c && <Check size={13} strokeWidth={2.5} className="mac-filter-menu-check" />}
                        </button>
                      ))}
                    </>
                  )}
                  {!lockChantierId && chantiers.length > 0 && (
                    <>
                      <div className="mac-filter-menu-sep" />
                      <p className="mac-filter-menu-section">{t('fields.chantier')}</p>
                      <button
                        type="button"
                        role="menuitem"
                        className={`mac-filter-menu-item${chantierFilter === '' ? ' mac-filter-menu-item-active' : ''}`}
                        onClick={() => {
                          setChantierFilter('');
                          setPage(1);
                          load(1, { chantierId: '' });
                        }}
                      >
                        <span>{t('common.all')}</span>
                        {chantierFilter === '' && <Check size={13} strokeWidth={2.5} className="mac-filter-menu-check" />}
                      </button>
                      {chantiers.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          role="menuitem"
                          className={`mac-filter-menu-item${chantierFilter === c.id ? ' mac-filter-menu-item-active' : ''}`}
                          onClick={() => {
                            setChantierFilter(c.id);
                            setPage(1);
                            load(1, { chantierId: c.id });
                          }}
                        >
                          <span>{c.name}</span>
                          {chantierFilter === c.id && <Check size={13} strokeWidth={2.5} className="mac-filter-menu-check" />}
                        </button>
                      ))}
                    </>
                  )}
                  {hasActiveFilters && (
                    <>
                      <div className="mac-filter-menu-sep" />
                      <button
                        type="button"
                        className="mac-filter-menu-item mac-filter-menu-reset"
                        onClick={() => {
                          setActiveFilter('true');
                          setCategoryFilter('');
                          setChantierFilter(lockChantierId);
                          setPage(1);
                          load(1, { active: 'true', category: '', chantierId: lockChantierId });
                          setShowFilters(false);
                        }}
                      >
                        {t('settings.resetFilters')}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
            <Btn variant="secondary" onClick={() => { setPage(1); load(1); }}>{t('common.filter')}</Btn>
          </div>
        </div>
      </div>

      {error && (
        <Card className="mb-4 border-gic-coral/40 bg-gic-coral-soft/30">
          <p className="text-[12px] text-gic-coral font-medium">{error}</p>
          <Btn variant="secondary" className="mt-2" onClick={() => load(page)}>{t('common.retry')}</Btn>
        </Card>
      )}

      <SelectionBar selection={selection} onPrint={printList} onPay={openBulkPay} />

      <Card padding={false}>
        {loading ? (
          <p className="p-6 text-[12px] text-gic-muted text-center">{t('common.loading')}</p>
        ) : items.length === 0 ? (
          <EmptyState title={isAll ? t('msg.noneFound') : isChauffeur ? t('msg.emptyDrivers') : t('msg.emptyWorkers')} />
        ) : (
          <TableWrap mac>
            <thead>
              <tr>
                <SelectAllTh selection={selection} rows={items} />
                <Th mac>{personLabel}</Th>
                {showCategory && <Th mac>{t('columns.category')}</Th>}
                <Th mac>{t('columns.mode')}</Th>
                <Th mac>{t('columns.salary')}</Th>
                <Th mac>{t('columns.workDays')}</Th>
                <Th mac>{t('columns.bonuses')}</Th>
                <Th mac>{t('columns.advances')}</Th>
                <Th mac>{t('columns.netDue')}</Th>
                <Th mac>{t('columns.paid')}</Th>
                <Th mac>{t('columns.remaining')}</Th>
                <Th mac>{t('columns.status')}</Th>
                <Th mac>{t('columns.pointageShort')}</Th>
                <Th mac className="mac-th-actions" aria-label={t('common.actions')} />
              </tr>
            </thead>
            <tbody>
              {items.map((r) => {
                const isMois = r.salaryPeriod === 'mois' || r.salary?.salaryPeriod === 'mois';
                return (
                <tr key={r.id} className="cursor-pointer" onClick={() => openDetail(r)}>
                  <SelectTd selection={selection} row={r} />
                  <Td mac>
                    <Link to={workforceDetailPathForCategory(r.category, r.id)} className="mac-table-ref" onClick={(e) => e.stopPropagation()}>
                      {r.firstName} {r.lastName}
                    </Link>
                    {r.chantier && <span className="block text-[10px] text-gic-muted">{r.chantier.name}</span>}
                    {isMois && r.bankName && (
                      <span className="block text-[10px] text-gic-muted">{r.bankName}{r.rib ? ` · ${r.rib}` : ''}</span>
                    )}
                  </Td>
                  {!showCategory ? null : <Td mac>{r.category || '—'}</Td>}
                  <Td mac>
                    <span className={`mac-chip ${isMois ? 'mac-chip-violet' : 'mac-chip-blue'}`}>
                      {isMois ? t('columns.month') : t('msg.periodDay')}
                    </span>
                  </Td>
                  <Td mac>{formatMad(isMois ? (r.monthlySalary || r.salary.brut) : r.dailySalary)}</Td>
                  <Td mac>{isMois ? '—' : r.salary.totalDays.toFixed(2)}</Td>
                  <Td mac>{formatMad(r.salary.bonuses)}</Td>
                  <Td mac className="text-gic-coral">{formatMad(r.salary.advances)}</Td>
                  <Td mac className="font-semibold">{formatMad(r.salary.netDue)}</Td>
                  <Td mac className="text-gic-emerald">{formatMad(r.salary.amountPaid)}</Td>
                  <Td mac>{r.salary.remaining > 0 ? formatMad(r.salary.remaining) : '—'}</Td>
                  <Td mac>
                    <StatusPill status={r.salary.status} quiet />
                    {r.salary.coverageReview === 'manual' && (
                      <p className="text-[11px] text-gic-coral mt-1">{t('msg.legacyCoverageWarning')}</p>
                    )}
                  </Td>
                  <Td mac>
                    <span className="mac-chip mac-chip-blue">{isMois ? '—' : r.salary.pointageCount}</span>
                  </Td>
                  <Td mac className="mac-td-actions">
                    <div className="mac-actions">
                      {r.salary.netDue > 0 && r.salary.remaining > 0 && (
                        <Btn
                          variant="secondary"
                          icon={Banknote}
                          className="!py-1 !px-2 !text-[11px] !h-7 !bg-gic-emerald-soft !text-gic-emerald hover:!bg-emerald-100 !border !border-gic-emerald/30"
                          onClick={(e) => { e.stopPropagation(); openPay(r, e); }}
                        >
                          {t('actions.pay')}
                        </Btn>
                      )}
                      {r.salary.amountPaid > 0 && (
                        <MacActionBtn
                          icon={Pencil}
                          tone="blue"
                          title={t('actions.editPayment')}
                          onClick={(e) => { e.stopPropagation(); void openHistory(r); }}
                        />
                      )}
                      <MacActionBtn
                        icon={Eye}
                        tone="blue"
                        title={t('msg.calcDetail')}
                        onClick={(e) => { e.stopPropagation(); openDetail(r); }}
                      />
                    </div>
                  </Td>
                </tr>
              );
              })}
            </tbody>
          </TableWrap>
        )}
        <Pagination page={page} pages={pages} total={total} limit={PAGE_SIZE} onPage={(p) => load(p)} mac />
      </Card>

      <Modal
        open={!!payOpen}
        title={isChauffeur ? t('pages.disbursementDriver') : isAll ? t('pages.disbursementSalary') : t('pages.disbursementWorkforce')}
        onClose={() => setPayOpen(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setPayOpen(null)}>{t('common.cancel')}</Btn>
            <Btn form="pay-mo-form" type="submit" disabled={payLoading}>{payLoading ? t('common.inProgress') : t('actions.confirmPayment')}</Btn>
          </>
        }
      >
        {payOpen && (
          <form id="pay-mo-form" onSubmit={confirmPay} className="space-y-3">
            <p className="text-[12px] text-gic-muted">
              {t('msg.netDuePerson', { name: `${payOpen.firstName} ${payOpen.lastName}`, amount: formatMad(payOpen.salary.netDue) })}
              {payOpen.salary.amountPaid > 0 && ` · ${t('msg.alreadyPaid', { amount: formatMad(payOpen.salary.amountPaid) })}`}
            </p>
            <BankAccountField value={payAccount} onChange={setPayAccount} />
            <Input label={t('fields.amountMad')} type="number" min="0" step="0.01" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} required />
            <Select label={t('fields.mode')} value={payMode} onChange={(e) => setPayMode(e.target.value)}>
              <option value="especes">{t('fields.modeCash')}</option>
              <option value="virement">{t('fields.modeTransfer')}</option>
              <option value="cheque">{t('fields.modeCheck')}</option>
              <option value="versement">{t('fields.modeVersement')}</option>
            </Select>
            <p className="text-[11px] text-gic-muted">{t('msg.debitBalanceHint')}</p>
            {payOpen.salary.coverageReview === 'manual' && (
              <p className="text-[12px] text-gic-coral">{t('msg.legacyCoverageWarning')}</p>
            )}
            {payError && <p className="text-[12px] text-gic-coral">{payError}</p>}
          </form>
        )}
      </Modal>

      <Modal
        open={bulkOpen}
        size="xl"
        title={t('pages.salaryPayTitle')}
        onClose={() => { if (!payLoading) setBulkOpen(false); }}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setBulkOpen(false)} disabled={payLoading}>{t('common.cancel')}</Btn>
            <Btn form="pay-mo-bulk" type="submit" disabled={payLoading || bulkTotal() <= 0}>
              {payLoading ? t('common.inProgress') : `${t('actions.pay')} · ${formatMad(bulkTotal())}`}
            </Btn>
          </>
        }
      >
        <form id="pay-mo-bulk" onSubmit={confirmBulkPay} className="space-y-3">
          <p className="text-[12px] text-gic-muted">{t('pages.salaryPayHint')}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <BankAccountField value={payAccount} onChange={setPayAccount} />
            <Select label={t('fields.mode')} value={payMode} onChange={(e) => setPayMode(e.target.value)}>
              <option value="especes">{t('fields.modeCash')}</option>
              <option value="virement">{t('fields.modeTransfer')}</option>
              <option value="cheque">{t('fields.modeCheck')}</option>
              <option value="versement">{t('fields.modeVersement')}</option>
            </Select>
          </div>
          <TableWrap mac>
            <thead>
              <tr>
                <Th mac>{t('columns.name')}</Th>
                <Th mac>{t('columns.remaining')}</Th>
                <Th mac>{t('fields.amountMad')}</Th>
              </tr>
            </thead>
            <tbody>
              {bulkLines.map((line) => (
                <tr key={line.id}>
                  <Td mac className="font-medium">{line.name}</Td>
                  <Td mac className="mac-table-muted">{formatMad(line.max)}</Td>
                  <Td mac>
                    <Input
                      type="number"
                      min="0"
                      max={line.max}
                      step="0.01"
                      value={line.amount}
                      onChange={(ev) => {
                        const next = ev.target.value;
                        setBulkLines((current) => current.map((item) => (item.id === line.id ? { ...item, amount: next } : item)));
                      }}
                      required
                    />
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
          <p className="text-[13px] font-semibold text-right">{t('listPrint.total')} {formatMad(bulkTotal())}</p>
          <p className="text-[11px] text-gic-muted">{t('msg.debitBalanceHint')}</p>
          {bulkLines.some((line) => line.coverageReview === 'manual') && (
            <p className="text-[12px] text-gic-coral">{t('msg.legacyCoverageWarning')}</p>
          )}
          {payError && <p className="text-[12px] text-gic-coral">{payError}</p>}
        </form>
      </Modal>

      <Modal
        open={!!historyRow}
        title={t('detail.paymentHistory')}
        onClose={() => { if (!editBusy) { setHistoryRow(null); setEditPay(null); } }}
        footer={<Btn variant="secondary" onClick={() => { setHistoryRow(null); setEditPay(null); }}>{t('common.close')}</Btn>}
      >
        {historyRow && (
          <div className="space-y-3">
            <p className="text-[12px] font-medium">{historyRow.firstName} {historyRow.lastName}</p>
            {historyLoading ? (
              <p className="text-[12px] text-gic-muted">{t('common.loading')}</p>
            ) : historyItems.length === 0 ? (
              <p className="text-[12px] text-gic-muted">{t('msg.noAdvanceYet')}</p>
            ) : (
              <ul className="space-y-2">
                {historyItems.map((payment) => (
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
        )}
      </Modal>

      <Modal
        open={!!editPay}
        title={t('actions.editPayment')}
        onClose={() => setEditPay(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setEditPay(null)}>{t('common.cancel')}</Btn>
            <Btn form="edit-mo-payment" type="submit" disabled={editBusy}>{editBusy ? t('common.inProgress') : t('common.save')}</Btn>
          </>
        }
      >
        {editPay && (
          <form id="edit-mo-payment" onSubmit={saveEditedPayment} className="space-y-3">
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
