import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Eye, Printer, Plus, Pencil, Trash2,
  Wallet, TrendingDown, TrendingUp, SlidersHorizontal, Check,
} from 'lucide-react';
import { api, formatDate, formatMad, uploadForm, type PaginatedResponse } from '../lib/api';
import {
  Btn, Card, EmptyState, Input, KpiCard, MacActionBtn, MacDateInput, MacSearch, MacSelect,
  Modal, PageHeader, Pagination, TableWrap, Td, Th,
} from '../components/ui';
import {
  OfficeCashFormFields, emptyOfficeCashForm, officeCashModeLabel, officeCashToForm,
  type OfficeCashFormData,
} from '../components/OfficeCashFormFields';
import { printOfficeCashReceipt } from '../lib/printOfficeCash';
import { escHtml } from '../lib/companyPrint';
import { fetchAllRows, printRows } from '../lib/listPrint';
import { appAlert, appConfirm } from '../lib/dialog';
import { SelectAllTh, SelectTd, SelectionBar } from '../components/RowSelection';
import { useCreateQuery } from '../hooks/useCreateQuery';
import { useRowSelection } from '../hooks/useRowSelection';
import { useI18n } from '../i18n/I18nContext';
import { FileInlinePreview } from '../components/PdfPreview';
import { FilePieceLinks, fileUrl } from '../lib/documentDisplay';

type CashAccount = {
  id: string;
  name: string;
  isActive: boolean;
  remark?: string | null;
  entrees: number;
  sorties: number;
  solde: number;
};

type Movement = {
  id: string;
  date: string;
  direction: string;
  amount: number;
  purpose: string;
  designation: string;
  mode?: string | null;
  accountId?: string | null;
  remark?: string;
  proofFile?: string;
  account?: { id: string; name: string } | null;
};

type Stats = { count: number; totalEntrees: number; totalSorties: number; solde: number };
type ListResponse = PaginatedResponse<Movement> & {
  totals: { entrees: number; sorties: number; solde: number };
};

const PAGE_SIZE = 20;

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

type FilterOverrides = Partial<{
  q: string;
  accountId: string;
  mode: string;
  direction: string;
  remark: string;
  createdBy: string;
  dateFrom: string;
  dateTo: string;
}>;

export default function CaisseBureauPage() {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState<Movement[]>([]);
  const [totals, setTotals] = useState({ entrees: 0, sorties: 0, solde: 0 });
  const [page, setPage] = useState(Number(searchParams.get('page') || 1));
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<Stats>({ count: 0, totalEntrees: 0, totalSorties: 0, solde: 0 });
  const [accounts, setAccounts] = useState<CashAccount[]>([]);
  const [accountsOpen, setAccountsOpen] = useState(false);
  const [accountName, setAccountName] = useState('');
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [accountError, setAccountError] = useState('');
  const [q, setQ] = useState(searchParams.get('q') || '');
  const [accountFilter, setAccountFilter] = useState(searchParams.get('accountId') || '');
  const [modeFilter, setModeFilter] = useState(searchParams.get('mode') || '');
  const [directionFilter, setDirectionFilter] = useState(searchParams.get('direction') || '');
  const [remarkFilter, setRemarkFilter] = useState(searchParams.get('remark') || '');
  const [createdByFilter, setCreatedByFilter] = useState(searchParams.get('createdBy') || '');
  const [dateFrom, setDateFrom] = useState(searchParams.get('dateFrom') || '');
  const [dateTo, setDateTo] = useState(searchParams.get('dateTo') || '');
  const [users, setUsers] = useState<{ id: string; firstName: string; lastName: string; email: string }[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const filtersRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [viewOpen, setViewOpen] = useState(false);
  const [viewItem, setViewItem] = useState<Movement | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<OfficeCashFormData>(emptyOfficeCashForm());
  const [formError, setFormError] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deleteMotif, setDeleteMotif] = useState('');
  const selection = useRowSelection<Movement>();

  function buildFilterQs(overrides?: FilterOverrides) {
    const qs = new URLSearchParams();
    const qVal = overrides?.q !== undefined ? overrides.q : q;
    const accountId = overrides?.accountId !== undefined ? overrides.accountId : accountFilter;
    const mode = overrides?.mode !== undefined ? overrides.mode : modeFilter;
    const direction = overrides?.direction !== undefined ? overrides.direction : directionFilter;
    const remark = overrides?.remark !== undefined ? overrides.remark : remarkFilter;
    const createdBy = overrides?.createdBy !== undefined ? overrides.createdBy : createdByFilter;
    const from = overrides?.dateFrom !== undefined ? overrides.dateFrom : dateFrom;
    const to = overrides?.dateTo !== undefined ? overrides.dateTo : dateTo;
    if (qVal) qs.set('q', qVal);
    if (accountId) qs.set('accountId', accountId);
    if (mode) qs.set('mode', mode);
    if (direction) qs.set('direction', direction);
    if (remark) qs.set('remark', remark);
    if (createdBy) qs.set('createdBy', createdBy);
    if (from) qs.set('dateFrom', from);
    if (to) qs.set('dateTo', to);
    return qs;
  }

  function buildListQuery(pageNum = page, overrides?: FilterOverrides) {
    const qs = buildFilterQs(overrides);
    qs.set('page', String(pageNum));
    qs.set('limit', String(PAGE_SIZE));
    return qs.toString();
  }

  function syncUrl(pageNum = page) {
    const qs = buildFilterQs();
    if (pageNum > 1) qs.set('page', String(pageNum));
    setSearchParams(qs, { replace: true });
  }

  function load(pageNum = page, overrides?: FilterOverrides) {
    setLoading(true);
    setError('');
    const filterQs = buildFilterQs(overrides).toString();
    Promise.all([
      api<ListResponse>(`/caisse-bureau?${buildListQuery(pageNum, overrides)}`),
      api<Stats>(`/caisse-bureau/stats?${filterQs}`),
    ])
      .then(([res, st]) => {
        setItems(res.items);
        setPage(res.page);
        setPages(res.pages);
        setTotal(res.total);
        setTotals(res.totals);
        setStats(st);
        syncUrl(res.page);
      })
      .catch((err) => setError(err instanceof Error ? err.message : t('msg.serverError')))
      .finally(() => setLoading(false));
  }

  function loadAccounts() {
    api<{ items: CashAccount[] }>('/caisse-bureau/accounts')
      .then((r) => setAccounts(r.items || []))
      .catch(() => setAccounts([]));
  }

  useEffect(() => {
    load(page);
    loadAccounts();
    api<PaginatedResponse<{ id: string; firstName: string; lastName: string; email: string }>>(
      '/auth/users?limit=100&sort=lastName&order=asc&active=true'
    ).then((r) => setUsers(r.items)).catch(() => setUsers([]));
  }, []);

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

  const hasActiveFilters = !!modeFilter || !!directionFilter || !!accountFilter || !!dateFrom || !!dateTo || !!q || !!remarkFilter || !!createdByFilter;

  function openCreate() {
    setEditId(null);
    setForm(emptyOfficeCashForm());
    setFormError('');
    setFormOpen(true);
  }

  useCreateQuery(openCreate);

  function openEdit(m: Movement) {
    setEditId(m.id);
    setForm(officeCashToForm(m));
    setFormError('');
    setFormOpen(true);
  }

  function openView(m: Movement) {
    setViewItem(m);
    setViewOpen(true);
  }

  async function saveMovement(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    if (!form.designation.trim() || !form.amount) {
      setFormError(t('msg.designationAmountRequired'));
      return;
    }
    try {
      const fd = new FormData();
      if (!form.accountId) {
        setFormError(t('fields.selectCashAccount'));
        return;
      }
      if (!form.balanceAccountId) {
        setFormError(t('fields.selectBankAccount'));
        return;
      }
      fd.append('direction', form.direction);
      fd.append('mode', form.direction === 'sortie' ? 'especes' : form.mode);
      fd.append('accountId', form.accountId);
      fd.append('balanceAccountId', form.balanceAccountId);
      fd.append('amount', form.amount);
      fd.append('designation', form.designation.trim());
      fd.append('remark', form.remark.trim());
      fd.append('date', form.date);
      if (form.proof) fd.append('proof', form.proof);

      if (editId) {
        await uploadForm(`/caisse-bureau/${editId}`, fd, 'PUT');
      } else {
        await uploadForm('/caisse-bureau', fd, 'POST');
      }
      setFormOpen(false);
      load(page);
      loadAccounts();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function confirmDelete() {
    if (!deleteId || !deleteMotif.trim()) return;
    try {
      await api(`/caisse-bureau/${deleteId}`, {
        method: 'DELETE',
        body: JSON.stringify({ motif: deleteMotif }),
      });
      setDeleteId(null);
      setDeleteMotif('');
      load(page);
      loadAccounts();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  const directionOptions = [
    { id: '', label: t('common.allFeminine') },
    { id: 'sortie', label: t('common.exitsDebit') },
    { id: 'entree', label: t('common.entriesCredit') },
  ];

  const modeOptions = [
    { id: '', label: t('common.allModes') },
    { id: 'especes', label: t('fields.modeCash') },
    { id: 'cheque', label: t('fields.modeCheck') },
  ];

  function accountLabel(m: Movement) {
    return m.account?.name || '';
  }

  function beginEditAccount(account: CashAccount) {
    setAccountError('');
    setEditingAccountId(account.id);
    setAccountName(account.name);
  }

  function cancelEditAccount() {
    setEditingAccountId(null);
    setAccountName('');
    setAccountError('');
  }

  async function addAccount(e: React.FormEvent) {
    e.preventDefault();
    const name = accountName.trim();
    if (!name) return;
    setAccountError('');
    try {
      if (editingAccountId) {
        await api(`/caisse-bureau/accounts/${editingAccountId}`, { method: 'PUT', body: JSON.stringify({ name }) });
        setEditingAccountId(null);
      } else {
        await api('/caisse-bureau/accounts', { method: 'POST', body: JSON.stringify({ name }) });
      }
      setAccountName('');
      loadAccounts();
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function removeAccount(account: CashAccount) {
    if (!await appConfirm(t('common.delete') + ' — ' + account.name)) return;
    try {
      await api(`/caisse-bureau/accounts/${account.id}`, { method: 'DELETE' });
      if (accountFilter === account.id) {
        setAccountFilter('');
        load(1, { accountId: '' });
      }
      loadAccounts();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function sumDirection(rows: Movement[], direction: string) {
    return rows.filter((m) => m.direction === direction).reduce((s, m) => s + Number(m.amount || 0), 0);
  }

  function printList() {
    const account = accounts.find((a) => a.id === accountFilter);
    const creator = users.find((u) => u.email === createdByFilter);
    printRows<Movement>({
      title: t('pages.cash'),
      filters: [
        [t('listPrint.search'), q],
        [t('fields.account'), accountFilter && (account ? account.name : accountFilter)],
        [t('fields.createdBy'), createdByFilter && (creator ? `${creator.firstName} ${creator.lastName}` : createdByFilter)],
        [t('listPrint.period'), (dateFrom || dateTo) && `${dateFrom ? formatDate(dateFrom) : '…'} → ${dateTo ? formatDate(dateTo) : '…'}`],
        [t('fields.direction'), directionFilter && directionOptions.find((f) => f.id === directionFilter)?.label],
        [t('fields.mode'), modeFilter && modeOptions.find((f) => f.id === modeFilter)?.label],
        [t('fields.remark'), remarkFilter],
      ],
      columns: [
        { label: t('columns.date'), value: (m) => formatDate(m.date) },
        { label: t('fields.account'), value: accountLabel },
        { label: t('columns.designation'), value: (m) => m.designation },
        { label: t('fields.mode'), value: (m) => officeCashModeLabel(m.direction === 'sortie' ? 'especes' : m.mode, t) },
        { label: t('columns.piece'), value: (m) => !!m.proofFile, align: 'center' },
        {
          label: t('columns.debit'),
          value: (m) => (m.direction === 'sortie' ? formatMad(m.amount) : ''),
          align: 'right',
          total: (rows) => formatMad(sumDirection(rows, 'sortie')),
        },
        {
          label: t('columns.credit'),
          value: (m) => (m.direction === 'entree' ? formatMad(m.amount) : ''),
          align: 'right',
          total: (rows) => formatMad(sumDirection(rows, 'entree')),
        },
        { label: t('columns.remark'), value: (m) => m.remark },
      ],
      extraHtml: (rows) => {
        const sorties = sumDirection(rows, 'sortie');
        const entrees = sumDirection(rows, 'entree');
        return `<p><span class="k">${escHtml(t('columns.debit'))} :</span> ${escHtml(formatMad(sorties))} · <span class="k">${escHtml(t('columns.credit'))} :</span> ${escHtml(formatMad(entrees))} · <span class="k">${escHtml(t('kpi.cashRemaining'))} :</span> ${escHtml(formatMad(entrees - sorties))}</p>`;
      },
      rows: selection.count ? selection.rows : () => fetchAllRows<Movement>('/caisse-bureau', buildListQuery(1)),
      selectedCount: selection.count,
    });
  }

  return (
    <div className="space-y-0">
      <PageHeader
        mac
        title={t('pages.cash')}
        subtitle={t('pages.cashOfficeSubtitle')}
        actions={
          <>
            <Btn icon={Plus} variant="secondary" onClick={() => { cancelEditAccount(); setAccountsOpen(true); }}>{t('msg.cashAccounts')}</Btn>
            <Btn icon={Plus} onClick={openCreate}>{t('common.add')}</Btn>
            <div className="mac-action-group">
              <MacActionBtn
                icon={Printer}
                tone="gray"
                title={t('common.print')}
                onClick={printList}
              />
            </div>
          </>
        }
      />

      <div className="mac-kpi-grid mac-kpi-grid-4">
        <KpiCard title={t('columns.movements')} value={stats.count} icon={Wallet} tone="violet" />
        <KpiCard title={t('columns.debit')} value={formatMadCompact(stats.totalSorties)} icon={TrendingDown} tone="coral" compact />
        <KpiCard title={t('kpi.entries')} value={formatMadCompact(stats.totalEntrees)} icon={TrendingUp} tone="emerald" compact />
        <KpiCard title={t('kpi.cashRemaining')} value={formatMadCompact(stats.solde)} icon={Wallet} tone="amber" compact />
      </div>

      <div className="grid grid-cols-3 gap-3 mb-4">
        <div className="mac-mini-stat">
          <p className="mac-mini-stat-label">{t('msg.debitFilter')}</p>
          <p className="mac-mini-stat-value text-[#d70015]">{formatMadCompact(totals.sorties)}</p>
        </div>
        <div className="mac-mini-stat">
          <p className="mac-mini-stat-label">{t('msg.creditFilter')}</p>
          <p className="mac-mini-stat-value text-[#248a3d]">{formatMadCompact(totals.entrees)}</p>
        </div>
        <div className="mac-mini-stat">
          <p className="mac-mini-stat-label">{t('kpi.cashRemaining')}</p>
          <p className="mac-mini-stat-value">{formatMadCompact(totals.solde)}</p>
        </div>
      </div>

      {accounts.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-3">
          <button
            type="button"
            className={`shrink-0 rounded-xl border px-3 py-2 text-left ${accountFilter === '' ? 'border-[#007aff] bg-[#007aff]/10' : 'border-black/10 bg-white'}`}
            onClick={() => { setAccountFilter(''); setPage(1); load(1, { accountId: '' }); }}
          >
            <span className="block text-[11px] text-gic-muted">{t('common.allAccounts')}</span>
            <span className="block text-[13px] font-semibold tabular-nums">{formatMadCompact(accounts.reduce((sum, a) => sum + Number(a.solde || 0), 0))}</span>
          </button>
          {accounts.filter((a) => a.isActive || a.id === accountFilter).map((a) => (
            <button
              key={a.id}
              type="button"
              className={`shrink-0 rounded-xl border px-3 py-2 text-left ${accountFilter === a.id ? 'border-[#007aff] bg-[#007aff]/10' : 'border-black/10 bg-white'}`}
              onClick={() => { setAccountFilter(a.id); setPage(1); load(1, { accountId: a.id }); }}
            >
              <span className="block text-[12px] font-medium">{a.name}</span>
              <span className="block text-[11px] text-gic-muted tabular-nums">{formatMadCompact(a.solde)}</span>
            </button>
          ))}
        </div>
      )}

      <div className={`mac-filters-panel${showFilters ? ' mac-filters-panel-open' : ''}`}>
        <div className="mac-filters-row">
          <div className="mac-filters-toolbar">
            <MacSearch
              value={q}
              onChange={setQ}
              onSubmit={() => { setPage(1); load(1); }}
              placeholder={t('msg.searchDesignationRemarkCash')}
            />
            <MacSelect
              value={accountFilter}
              onChange={(v) => {
                setAccountFilter(v);
                setPage(1);
                load(1, { accountId: v });
              }}
              options={[
                { value: '', label: t('common.allAccounts') },
                ...accounts.map((a) => ({ value: a.id, label: a.name })),
              ]}
              className="w-44 shrink-0"
            />
            {users.length > 0 ? (
              <MacSelect
                value={createdByFilter}
                onChange={(v) => {
                  setCreatedByFilter(v);
                  setPage(1);
                  load(1, { createdBy: v });
                }}
                options={[
                  { value: '', label: t('fields.holderCreatedBySort') },
                  ...users.map((u) => ({
                    value: u.email,
                    label: `${u.firstName} ${u.lastName}`,
                  })),
                ]}
                className="w-44 shrink-0"
              />
            ) : (
              <input
                className="w-40 shrink-0 rounded-lg border border-gic-border px-2 py-1.5 text-[12px]"
                placeholder={t('msg.createdByEmail')}
                value={createdByFilter}
                onChange={(e) => setCreatedByFilter(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setPage(1);
                    load(1, { createdBy: createdByFilter });
                  }
                }}
              />
            )}
            <MacDateInput value={dateFrom} onChange={setDateFrom} placeholder={t('fields.from')} className="w-36 shrink-0"  onSubmit={() => { setPage(1); load(1); }}/>
            <MacDateInput value={dateTo} onChange={setDateTo} placeholder={t('fields.to')} className="w-36 shrink-0"  onSubmit={() => { setPage(1); load(1); }}/>
            <Btn
              variant="secondary"
              className="!px-3 shrink-0"
              onClick={() => { setPage(1); load(1); }}
            >
              {t('common.filter')}
            </Btn>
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
                  <p className="mac-filter-menu-section">{t('common.direction')}</p>
                  {directionOptions.map((f) => (
                    <button
                      key={f.id || 'all-dir'}
                      type="button"
                      role="menuitem"
                      className={`mac-filter-menu-item${directionFilter === f.id ? ' mac-filter-menu-item-active' : ''}`}
                      onClick={() => {
                        setDirectionFilter(f.id);
                        setPage(1);
                        load(1, { direction: f.id });
                      }}
                    >
                      <span>{f.label}</span>
                      {directionFilter === f.id && <Check size={13} strokeWidth={2.5} className="mac-filter-menu-check" />}
                    </button>
                  ))}
                  <div className="mac-filter-menu-sep" />
                  <p className="mac-filter-menu-section">{t('fields.mode')}</p>
                  {modeOptions.map((f) => (
                    <button
                      key={f.id || 'all-mode'}
                      type="button"
                      role="menuitem"
                      className={`mac-filter-menu-item${modeFilter === f.id ? ' mac-filter-menu-item-active' : ''}`}
                      onClick={() => {
                        setModeFilter(f.id);
                        setPage(1);
                        load(1, { mode: f.id });
                      }}
                    >
                      <span>{f.label}</span>
                      {modeFilter === f.id && <Check size={13} strokeWidth={2.5} className="mac-filter-menu-check" />}
                    </button>
                  ))}
                  <div className="mac-filter-menu-sep" />
                  <p className="mac-filter-menu-section">Remarque</p>
                  <input
                    className="mx-2 mb-2 w-[calc(100%-1rem)] rounded-lg border border-gic-border px-2 py-1.5 text-[12px]"
                    placeholder={t('common.containsEllipsis')}
                    value={remarkFilter}
                    onChange={(e) => setRemarkFilter(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        setPage(1);
                        load(1, { remark: remarkFilter });
                        setShowFilters(false);
                      }
                    }}
                  />
                  {hasActiveFilters && (
                    <>
                      <div className="mac-filter-menu-sep" />
                      <button
                        type="button"
                        className="mac-filter-menu-item mac-filter-menu-reset"
                        onClick={() => {
                          setModeFilter('');
                          setDirectionFilter('');
                          setAccountFilter('');
                          setRemarkFilter('');
                          setCreatedByFilter('');
                          setDateFrom('');
                          setDateTo('');
                          setQ('');
                          setPage(1);
                          load(1, {
                            mode: '',
                            direction: '',
                            accountId: '',
                            remark: '',
                            createdBy: '',
                            dateFrom: '',
                            dateTo: '',
                            q: '',
                          });
                          setShowFilters(false);
                        }}
                      >
                        {t('common.reset')}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {error && (
        <Card className="mb-4 border-gic-coral/40 bg-gic-coral-soft/30">
          <p className="text-[12px] text-gic-coral font-medium">{error}</p>
          <Btn variant="secondary" className="mt-2" onClick={() => load(page)}>{t('common.retry')}</Btn>
        </Card>
      )}

      <SelectionBar selection={selection} onPrint={printList} />

      <Card padding={false}>
        {loading ? (
          <p className="p-6 text-[12px] text-gic-muted text-center">{t('common.loading')}</p>
        ) : items.length === 0 ? (
          <EmptyState
            title={t('msg.emptyCash')}
            action={<Btn icon={Plus} onClick={openCreate}>{t('common.add')}</Btn>}
          />
        ) : (
          <TableWrap mac>
            <thead>
              <tr>
                <SelectAllTh selection={selection} rows={items} />
                <Th mac>{t('columns.date')}</Th>
                <Th mac>{t('fields.account')}</Th>
                <Th mac>{t('columns.designation')}</Th>
                <Th mac>{t('fields.mode')}</Th>
                <Th mac>{t('columns.piece')}</Th>
                <Th mac>{t('columns.debit')}</Th>
                <Th mac>{t('columns.credit')}</Th>
                <Th mac>{t('columns.remark')}</Th>
                <Th mac className="mac-th-actions" aria-label={t('common.actions')} />
              </tr>
            </thead>
            <tbody>
              {items.map((m) => (
                <tr key={m.id} className="cursor-pointer" onClick={() => openView(m)}>
                  <SelectTd selection={selection} row={m} />
                  <Td mac className="mac-table-muted">{formatDate(m.date)}</Td>
                  <Td mac>
                    <span className="font-medium">{m.account?.name || '—'}</span>
                  </Td>
                  <Td mac>
                    <span className="mac-table-ref">{m.designation}</span>
                  </Td>
                  <Td mac>
                    <span className={`mac-chip ${m.direction === 'entree' && m.mode === 'cheque' ? 'mac-chip-blue' : 'mac-chip-green'}`}>
                      {officeCashModeLabel(m.direction === 'sortie' ? 'especes' : m.mode, t)}
                    </span>
                  </Td>
                  <Td mac onClick={(e) => e.stopPropagation()}>
                    {m.proofFile ? (
                      <FilePieceLinks path={m.proofFile} label={t('fields.proof')} />
                    ) : (
                      <span className="mac-table-muted">—</span>
                    )}
                  </Td>
                  <Td mac className="text-gic-coral font-medium tabular-nums">
                    {m.direction === 'sortie' ? formatMad(m.amount) : '—'}
                  </Td>
                  <Td mac className="text-gic-emerald font-medium tabular-nums">
                    {m.direction === 'entree' ? formatMad(m.amount) : '—'}
                  </Td>
                  <Td mac className="mac-table-muted max-w-[140px] truncate">{m.remark || '—'}</Td>
                  <Td mac className="mac-td-actions" onClick={(e) => e.stopPropagation()}>
                    <div className="mac-actions">
                      <MacActionBtn icon={Eye} tone="blue" title={t('common.view')} onClick={() => openView(m)} />
                      <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => openEdit(m)} />
                      <MacActionBtn icon={Printer} tone="gray" title={t('common.print')} onClick={() => printOfficeCashReceipt(m)} />
                      <MacActionBtn
                        icon={Trash2}
                        tone="red"
                        title={t('common.delete')}
                        onClick={() => { setDeleteId(m.id); setDeleteMotif(''); }}
                      />
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
        <Pagination page={page} pages={pages} total={total} limit={PAGE_SIZE} onPage={(p) => load(p)} mac />
      </Card>

      <Modal
        open={formOpen}
        size="lg"
        title={editId ? t('actions.editMovement') : t('actions.newCashMovement')}
        onClose={() => setFormOpen(false)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setFormOpen(false)}>{t('common.cancel')}</Btn>
            <Btn form="office-cash-form" type="submit">{t('common.save')}</Btn>
          </>
        }
      >
        <form id="office-cash-form" onSubmit={saveMovement}>
          <OfficeCashFormFields
            form={form}
            setForm={setForm}
            accounts={accounts.filter((a) => a.isActive || a.id === form.accountId)}
          />
          {formError && <p className="mt-3 text-[11px] text-gic-coral">{formError}</p>}
        </form>
      </Modal>

      <Modal
        open={viewOpen && !!viewItem}
        title={t('actions.detailMovement')}
        onClose={() => setViewOpen(false)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setViewOpen(false)}>{t('common.close')}</Btn>
            {viewItem && (
              <Btn variant="secondary" icon={Printer} onClick={() => printOfficeCashReceipt(viewItem)}>{t('common.print')}</Btn>
            )}
          </>
        }
      >
        {viewItem && (
          <div className="space-y-2 text-[12px]">
            <p><span className="text-gic-muted">{t('msg.colonDate')}</span> {formatDate(viewItem.date)}</p>
            <p><span className="text-gic-muted">{t('msg.colonDesignation')}</span> {viewItem.designation}</p>
            <p><span className="text-gic-muted">{t('fields.account')} :</span> {viewItem.account?.name || '—'}</p>
            <p><span className="text-gic-muted">{t('msg.colonDirection')}</span> {viewItem.direction === 'sortie' ? t('common.exit') : t('common.entry')}</p>
            <p><span className="text-gic-muted">{t('fields.mode')} :</span> {officeCashModeLabel(viewItem.direction === 'sortie' ? 'especes' : viewItem.mode, t)}</p>
            <p><span className="text-gic-muted">{t('msg.colonAmount')}</span> {formatMad(viewItem.amount)}</p>
            <p><span className="text-gic-muted">{t('msg.colonRemark')}</span> {viewItem.remark || '—'}</p>
            <div className="space-y-2">
              <p className="text-gic-muted">{t('fields.proofDocument')}</p>
              {viewItem.proofFile ? (
                <>
                  <FilePieceLinks path={viewItem.proofFile} />
                  <FileInlinePreview src={fileUrl(viewItem.proofFile)} />
                </>
              ) : (
                <p>—</p>
              )}
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={accountsOpen}
        title={t('msg.cashAccounts')}
        onClose={() => setAccountsOpen(false)}
        footer={<Btn variant="secondary" onClick={() => setAccountsOpen(false)}>{t('common.close')}</Btn>}
      >
        <form onSubmit={addAccount} className="mb-4 flex gap-2 items-end">
          <div className="flex-1">
            <Input
              label={t('msg.newCashAccountName')}
              value={accountName}
              onChange={(e) => setAccountName(e.target.value)}
              required
            />
          </div>
          <Btn type="submit" icon={editingAccountId ? undefined : Plus}>{editingAccountId ? t('common.save') : t('common.add')}</Btn>
          {editingAccountId && (
            <Btn type="button" variant="secondary" onClick={cancelEditAccount}>{t('common.cancel')}</Btn>
          )}
        </form>
        {accountError && <p className="mb-3 text-[11px] text-gic-coral">{accountError}</p>}
        {accounts.length === 0 ? (
          <p className="text-[12px] text-gic-muted">{t('fields.selectCashAccount')}</p>
        ) : (
          <ul className="space-y-2">
            {accounts.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 rounded-xl border border-black/10 px-3 py-2">
                <div>
                  <p className="text-[13px] font-medium">{a.name}</p>
                  <p className="text-[11px] text-gic-muted">
                    {t('kpi.entries')} {formatMad(a.entrees)} · {t('columns.debit')} {formatMad(a.sorties)} · {formatMad(a.solde)}
                  </p>
                </div>
                <div className="flex gap-1">
                  <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => beginEditAccount(a)} />
                  <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => removeAccount(a)} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Modal>

      <Modal
        open={!!deleteId}
        title={t('actions.deleteMovement')}
        onClose={() => setDeleteId(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setDeleteId(null)}>{t('common.cancel')}</Btn>
            <Btn variant="danger" onClick={confirmDelete} disabled={!deleteMotif.trim()}>{t('common.delete')}</Btn>
          </>
        }
      >
        <textarea
          className="w-full h-24 rounded-xl border border-gic-border p-3 text-[12px]"
          placeholder={t('msg.motifDeletePlaceholder')}
          value={deleteMotif}
          onChange={(e) => setDeleteMotif(e.target.value)}
        />
      </Modal>
    </div>
  );
}
