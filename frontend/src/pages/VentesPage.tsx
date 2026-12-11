import { fetchAllRows, printRows } from '../lib/listPrint';
import { appAlert } from '../lib/dialog';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Plus, Pencil, Eye, Download, Printer, Ban, Wallet, TrendingUp, FileText, AlertCircle,
  SlidersHorizontal, Check, ArrowUp, ArrowDown,
} from 'lucide-react';
import { api, downloadCsv, downloadExcel, downloadPdf, fetchClientList, fetchProjectList, fetchPropertyList, formatMad, uploadForm, type PaginatedResponse } from '../lib/api';
import { personChoice, projectChoice, propertyChoice } from '../lib/filterChoice';
import type { HierarchyFloor } from '../lib/propertyHierarchy';
import {
  Btn, Card, EmptyState, Input, KpiCard, MacActionBtn, MacSearch, MacSelect,
  Modal, PageHeader, Pagination, Select, StatusPill, TableWrap, Td, Th,
} from '../components/ui';
import { SaleFormFields, emptySaleForm, saleFormToCreateBody, attachSaleCreateFiles, type SaleFormData } from '../components/SaleFormFields';
import { PartyNames, partyLabel, type PartyPerson } from '../components/PartyNames';
import { PaymentModeFields } from '../components/PaymentModeFields';
import { SelectAllTh, SelectTd, SelectionBar } from '../components/RowSelection';
import { printSaleReceipt } from '../lib/printSale';
import { useRowSelection } from '../hooks/useRowSelection';
import { useI18n } from '../i18n/I18nContext';
import { DocumentFileActions } from '../components/DocumentScanner';
import { propertyDealOf } from '../lib/propertyDeal';
import { PAYMENT_MODE_OPTIONS } from '../lib/paymentMode';

type Sale = {
  id: string;
  reference: string;
  status: string;
  paymentPlan?: string | null;
  netPrice: number;
  totalPaid: number;
  remaining: number;
  pending?: boolean;
  client: { id: string; firstName: string; lastName: string; reference: string; phone1?: string | null; phone2?: string | null; email?: string | null; identityNumber?: string | null; address?: string | null };
  coClients?: PartyPerson[];
  property: { id: string; name: string; reference: string; project?: { id: string; name: string } | null };
  _count?: { schedules?: number };
};

type CatalogProperty = {
  id: string;
  reference: string;
  name: string;
  status: string;
  type?: string;
  paymentPlan?: string | null;
  price?: number | null;
  project?: { id: string; name: string } | null;
};

function withUnsoldProperties(sales: Sale[], props: CatalogProperty[]): Sale[] {
  const byProperty = new Map(sales.map((s) => [s.property.id, s]));
  const seen = new Set<string>();
  const rows: Sale[] = [];
  for (const p of props.filter((row) => propertyDealOf(row) === 'vente')) {
    seen.add(p.id);
    const sale = byProperty.get(p.id);
    if (sale) {
      rows.push(sale);
      continue;
    }
    const price = Number(p.price || 0);
    rows.push({
      id: `bien:${p.id}`,
      reference: '',
      status: p.status || 'disponible',
      paymentPlan: p.paymentPlan,
      netPrice: price,
      totalPaid: 0,
      remaining: price,
      pending: true,
      client: { id: '', firstName: '', lastName: '', reference: '' },
      property: { id: p.id, name: p.name, reference: p.reference, project: p.project || null },
    });
  }
  for (const s of sales) {
    if (!seen.has(s.property.id)) rows.push(s);
  }
  return rows;
}

function salePaymentPlan(s: Sale): 'avance' | 'echeancier' {
  if (s.paymentPlan === 'echeancier') return 'echeancier';
  if (s.paymentPlan === 'avance') return 'avance';
  return (s._count?.schedules || 0) > 0 ? 'echeancier' : 'avance';
}

type Stats = { total: number; soldees: number; enCours: number; encaisse: number; reste: number; volume: number };

const PAGE_SIZE = 20;
type SortOrder = 'asc' | 'desc';

function defaultOrderForSort(sort: string): SortOrder {
  return sort === 'createdAt' ? 'desc' : 'asc';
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

type VentesPageProps = {
  projectId?: string;
  embedded?: boolean;
  onChanged?: () => void;
};

export default function VentesPage({ projectId, embedded, onChanged }: VentesPageProps = {}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState<Sale[]>([]);
  const [page, setPage] = useState(embedded ? 1 : Number(searchParams.get('page') || 1));
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<Stats>({ total: 0, soldees: 0, enCours: 0, encaisse: 0, reste: 0, volume: 0 });
  const [clients, setClients] = useState<{ id: string; reference: string; firstName: string; lastName: string; phone1?: string | null; phone2?: string | null; email?: string | null; identityNumber?: string | null }[]>([]);
  const [properties, setProperties] = useState<{ id: string; reference: string; name: string; status: string; type?: string; paymentPlan?: string | null; price?: number | null; project?: { name?: string | null } | null; floor?: HierarchyFloor }[]>([]);
  const [q, setQ] = useState(embedded ? '' : (searchParams.get('q') || ''));
  const [statusFilter, setStatusFilter] = useState(embedded ? '' : (searchParams.get('status') || ''));
  const [payFilter, setPayFilter] = useState(embedded ? '' : (searchParams.get('pay') || ''));
  const [modeFilter, setModeFilter] = useState(embedded ? '' : (searchParams.get('mode') || ''));
  const [planFilter, setPlanFilter] = useState(embedded ? '' : (searchParams.get('plan') || ''));
  const [clientFilter, setClientFilter] = useState(embedded ? '' : (searchParams.get('clientId') || ''));
  const [propertyFilter, setPropertyFilter] = useState(embedded ? '' : (searchParams.get('propertyId') || ''));
  const [projectFilter, setProjectFilter] = useState(embedded || projectId ? '' : (searchParams.get('projectId') || ''));
  const [projects, setProjects] = useState<{ id: string; name: string; reference?: string | null; city?: string | null; address?: string | null; status?: string | null; client?: { firstName?: string | null; lastName?: string | null } | null; location?: { name?: string | null; city?: string | null } | null }[]>([]);
  const [clientProperties, setClientProperties] = useState<{ id: string; reference: string; name: string }[]>([]);
  const [sort, setSort] = useState(embedded ? 'createdAt' : (searchParams.get('sort') || 'createdAt'));
  const [order, setOrder] = useState<SortOrder>(
    embedded
      ? 'desc'
      : ((searchParams.get('order') as SortOrder) || defaultOrderForSort(searchParams.get('sort') || 'createdAt')),
  );
  const [showFilters, setShowFilters] = useState(false);
  const filtersRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [payOpen, setPayOpen] = useState<string | null>(null);
  const [resiliateId, setResiliateId] = useState<string | null>(null);
  const [resiliateMotif, setResiliateMotif] = useState('');
  const [form, setForm] = useState<SaleFormData>(emptySaleForm());
  const [payForm, setPayForm] = useState({
    amount: '',
    date: '',
    operationType: 'especes', cashAccountId: '',
    payerName: '',
    bank: '',
    nature: 'acompte',
    operationNo: '',
    internalRef: '',
    proof: null as File | null,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const selection = useRowSelection<Sale>();

  function buildStatsQuery(overrides?: { q?: string; status?: string; clientId?: string; propertyId?: string; projectId?: string; pay?: string; mode?: string; plan?: string }) {
    const qs = new URLSearchParams();
    const qVal = overrides?.q !== undefined ? overrides.q : q;
    const status = overrides?.status !== undefined ? overrides.status : statusFilter;
    const clientId = overrides?.clientId !== undefined ? overrides.clientId : clientFilter;
    const propertyId = overrides?.propertyId !== undefined ? overrides.propertyId : propertyFilter;
    const pickedProject = projectId || (overrides?.projectId !== undefined ? overrides.projectId : projectFilter);
    const pay = overrides?.pay !== undefined ? overrides.pay : payFilter;
    const mode = overrides?.mode !== undefined ? overrides.mode : modeFilter;
    const plan = overrides?.plan !== undefined ? overrides.plan : planFilter;
    if (qVal) qs.set('q', qVal);
    if (status) qs.set('status', status);
    if (pay) qs.set('pay', pay);
    if (mode) qs.set('mode', mode);
    if (plan) qs.set('plan', plan);
    if (clientId) qs.set('clientId', clientId);
    if (propertyId) qs.set('propertyId', propertyId);
    if (pickedProject) qs.set('projectId', pickedProject);
    return qs.toString();
  }

  function buildListQuery(
    pageNum = page,
    overrides?: { q?: string; status?: string; clientId?: string; propertyId?: string; projectId?: string; pay?: string; mode?: string; plan?: string; sort?: string; order?: SortOrder },
  ) {
    const qVal = overrides?.q !== undefined ? overrides.q : q;
    const status = overrides?.status !== undefined ? overrides.status : statusFilter;
    const clientId = overrides?.clientId !== undefined ? overrides.clientId : clientFilter;
    const propertyId = overrides?.propertyId !== undefined ? overrides.propertyId : propertyFilter;
    const pickedProject = projectId || (overrides?.projectId !== undefined ? overrides.projectId : projectFilter);
    const pay = overrides?.pay !== undefined ? overrides.pay : payFilter;
    const mode = overrides?.mode !== undefined ? overrides.mode : modeFilter;
    const plan = overrides?.plan !== undefined ? overrides.plan : planFilter;
    const sortVal = overrides?.sort !== undefined ? overrides.sort : sort;
    const orderVal = overrides?.order !== undefined ? overrides.order : order;
    const qs = new URLSearchParams();
    if (qVal) qs.set('q', qVal);
    if (status) qs.set('status', status);
    if (pay) qs.set('pay', pay);
    if (mode) qs.set('mode', mode);
    if (plan) qs.set('plan', plan);
    if (clientId) qs.set('clientId', clientId);
    if (propertyId) qs.set('propertyId', propertyId);
    if (pickedProject) qs.set('projectId', pickedProject);
    qs.set('sort', sortVal);
    qs.set('order', orderVal);
    qs.set('page', String(pageNum));
    qs.set('limit', String(projectId ? 100 : PAGE_SIZE));
    return qs.toString();
  }

  function syncUrl(
    pageNum = page,
    overrides?: { q?: string; status?: string; clientId?: string; propertyId?: string; projectId?: string; pay?: string; mode?: string; plan?: string; sort?: string; order?: SortOrder },
  ) {
    if (embedded) return;
    const qVal = overrides?.q !== undefined ? overrides.q : q;
    const status = overrides?.status !== undefined ? overrides.status : statusFilter;
    const pay = overrides?.pay !== undefined ? overrides.pay : payFilter;
    const mode = overrides?.mode !== undefined ? overrides.mode : modeFilter;
    const plan = overrides?.plan !== undefined ? overrides.plan : planFilter;
    const clientId = overrides?.clientId !== undefined ? overrides.clientId : clientFilter;
    const propertyId = overrides?.propertyId !== undefined ? overrides.propertyId : propertyFilter;
    const pickedProject = overrides?.projectId !== undefined ? overrides.projectId : projectFilter;
    const sortVal = overrides?.sort !== undefined ? overrides.sort : sort;
    const orderVal = overrides?.order !== undefined ? overrides.order : order;
    const qs = new URLSearchParams();
    if (qVal) qs.set('q', qVal);
    if (status) qs.set('status', status);
    if (pay) qs.set('pay', pay);
    if (mode) qs.set('mode', mode);
    if (plan) qs.set('plan', plan);
    if (clientId) qs.set('clientId', clientId);
    if (propertyId) qs.set('propertyId', propertyId);
    if (pickedProject) qs.set('projectId', pickedProject);
    if (sortVal !== 'createdAt') qs.set('sort', sortVal);
    if (orderVal !== defaultOrderForSort(sortVal)) qs.set('order', orderVal);
    if (pageNum > 1) qs.set('page', String(pageNum));
    setSearchParams(qs, { replace: true });
  }

  function refreshProperties() {
    fetchPropertyList<{ id: string; reference: string; name: string; status: string; type?: string; paymentPlan?: string | null; price?: number | null; project?: { name?: string | null } | null; floor?: HierarchyFloor }>({
      limit: 500,
      ...(projectId ? { projectId } : {}),
    }).then(setProperties);
  }

  function load(
    pageNum = page,
    overrides?: { q?: string; status?: string; clientId?: string; propertyId?: string; projectId?: string; pay?: string; mode?: string; plan?: string; sort?: string; order?: SortOrder },
  ) {
    setLoading(true);
    setError('');
    const statsQs = buildStatsQuery({
      q: overrides?.q,
      status: overrides?.status,
      clientId: overrides?.clientId,
      propertyId: overrides?.propertyId,
      projectId: overrides?.projectId,
      pay: overrides?.pay,
      mode: overrides?.mode,
      plan: overrides?.plan,
    });
    Promise.all([
      api<PaginatedResponse<Sale>>(`/transactions/sales?${buildListQuery(pageNum, overrides)}`),
      api<Stats>(`/transactions/sales/stats?${statsQs}`),
      projectId
        ? fetchPropertyList<CatalogProperty>({ projectId, limit: 100 })
        : Promise.resolve(null),
    ])
      .then(([res, st, catalog]) => {
        const rows = catalog ? withUnsoldProperties(res.items, catalog) : res.items;
        setItems(rows);
        setPage(catalog ? 1 : res.page);
        setPages(catalog ? 1 : res.pages);
        setTotal(catalog ? rows.length : res.total);
        setStats(st);
        syncUrl(catalog ? 1 : res.page, overrides);
      })
      .catch((err) => setError(err instanceof Error ? err.message : t('msg.serverError')))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    load(1);
    setPage(1);
  }, [projectId]);

  useEffect(() => {
    if (embedded || searchParams.get('create') !== '1') return;
    openCreate();
    const qs = new URLSearchParams(searchParams);
    qs.delete('create');
    setSearchParams(qs, { replace: true });
  }, [searchParams, embedded]);

  useEffect(() => {
    fetchClientList<{ id: string; reference: string; firstName: string; lastName: string; phone1?: string | null; phone2?: string | null; email?: string | null; identityNumber?: string | null }>().then(setClients);
    refreshProperties();
    if (projectId) return;
    fetchProjectList<{ id: string; name: string; reference?: string | null; city?: string | null; address?: string | null; status?: string | null; client?: { firstName?: string | null; lastName?: string | null } | null; location?: { name?: string | null; city?: string | null } | null }>({ sort: 'name' })
      .then(setProjects)
      .catch(() => setProjects([]));
  }, [projectId]);

  useEffect(() => {
    if (!clientFilter) {
      setClientProperties([]);
      return;
    }
    api(`/clients/${clientFilter}`)
      .then((c: { properties?: { id: string; reference: string; name: string }[] }) => {
        setClientProperties(c.properties || []);
      })
      .catch(() => setClientProperties([]));
  }, [clientFilter]);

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

  function openCreate(propertyId = '') {
    const p = properties.find((row) => row.id === propertyId);
    setForm({
      ...emptySaleForm(),
      propertyId,
      salePrice: p?.price != null ? String(p.price) : '',
      paymentPlan: p?.paymentPlan === 'echeancier' ? 'echeancier' : 'avance',
    });
    setError('');
    setOpen(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const created = await api<{ id: string; advancePaymentId?: string | null }>('/transactions/sales', {
        method: 'POST',
        body: JSON.stringify(saleFormToCreateBody(form)),
      });
      await attachSaleCreateFiles(created.id, created.advancePaymentId, form);
      setOpen(false);
      load(1);
      setPage(1);
      refreshProperties();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function addPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payOpen) return;
    try {
      const fd = new FormData();
      fd.append('saleId', payOpen);
      fd.append('amount', payForm.amount);
      if (payForm.date) fd.append('date', payForm.date);
      fd.append('operationType', payForm.operationType);
      if (payForm.cashAccountId) fd.append('cashAccountId', payForm.cashAccountId);
      fd.append('nature', payForm.nature || 'acompte');
      if (payForm.payerName) fd.append('payerName', payForm.payerName);
      if (payForm.bank) fd.append('bank', payForm.bank);
      if (payForm.operationNo) fd.append('operationNo', payForm.operationNo);
      if (payForm.internalRef) fd.append('internalRef', payForm.internalRef);
      if (payForm.proof) fd.append('proof', payForm.proof);
      await uploadForm('/transactions/payments', fd);
      setPayOpen(null);
      setPayForm({ amount: '', date: '', operationType: 'especes', cashAccountId: '', payerName: '', bank: '', nature: 'acompte', operationNo: '', internalRef: '', proof: null });
      load(page);
      onChanged?.();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function confirmResiliate() {
    if (!resiliateId || !resiliateMotif.trim()) return;
    try {
      await api(`/transactions/sales/${resiliateId}/resiliate`, {
        method: 'POST',
        body: JSON.stringify({ motif: resiliateMotif }),
      });
      setResiliateId(null);
      setResiliateMotif('');
      load(page);
      refreshProperties();
      onChanged?.();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function printList() {
    const client = clientFilter ? clients.find((c) => c.id === clientFilter) : null;
    printRows<Sale>({
      title: t('pages.sales'),
      filters: [
        [t('listPrint.search'), q],
        [t('columns.client'), client ? `${client.reference} — ${client.lastName}` : ''],
        [t('fields.project'), projectFilter ? projects.find((p) => p.id === projectFilter)?.name : ''],
        [t('listPrint.status'), statusFilter && statusFilters.find((f) => f.id === statusFilter)?.label],
        [t('siteOps.paymentOverdue'), payFilter === 'retard' ? t('siteOps.paymentOverdue') : ''],
        [t('fields.paymentMode'), modeFilters.find((f) => f.id === modeFilter)?.label || ''],
        [t('fields.salePaymentPlan'), planFilters.find((f) => f.id === planFilter)?.label || ''],
      ],
      columns: [
        { label: t('columns.ref'), value: (s) => s.reference },
        { label: t('columns.client'), value: (s) => partyLabel(s.client, s.coClients) },
        { label: t('fields.phone1'), value: (s) => [s.client.phone1, ...(s.coClients || []).map((c) => c.phone1)].filter(Boolean).join(' / ') },
        { label: t('fields.phone2'), value: (s) => [s.client.phone2, ...(s.coClients || []).map((c) => c.phone2)].filter(Boolean).join(' / ') },
        { label: t('columns.email'), value: (s) => [s.client.email, ...(s.coClients || []).map((c) => c.email)].filter(Boolean).join(' / ') },
        { label: t('columns.cin'), value: (s) => [s.client.identityNumber, ...(s.coClients || []).map((c) => c.identityNumber)].filter(Boolean).join(' / ') },
        { label: t('fields.address'), value: (s) => [s.client.address, ...(s.coClients || []).map((c) => c.address)].filter(Boolean).join(' / ') },
        { label: t('columns.property'), value: (s) => s.property.name },
        { label: t('fields.project'), value: (s) => s.property.project?.name || '—' },
        { label: t('columns.netPrice'), value: (s) => formatMad(s.netPrice), align: 'right', total: (rows) => formatMad(rows.reduce((sum, s) => sum + Number(s.netPrice || 0), 0)) },
        { label: t('columns.paid'), value: (s) => formatMad(s.totalPaid), align: 'right', total: (rows) => formatMad(rows.reduce((sum, s) => sum + Number(s.totalPaid || 0), 0)) },
        { label: t('columns.remaining'), value: (s) => formatMad(s.remaining), align: 'right', total: (rows) => formatMad(rows.reduce((sum, s) => sum + Number(s.remaining || 0), 0)) },
        {
          label: t('fields.salePaymentPlan'),
          value: (s) => (salePaymentPlan(s) === 'echeancier' ? t('tabs.paymentBySchedule') : t('tabs.paymentByAdvance')),
        },
        { label: t('columns.status'), value: (s) => (s.status ?? '').replace(/_/g, ' ') },
      ],
      rows: selection.count ? selection.rows : () => fetchAllRows<Sale>('/transactions/sales', buildListQuery(1)),
      selectedCount: selection.count,
    });
  }

  const statusFilters = [
    { id: '', label: t('common.allFeminine') },
    { id: 'en_cours', label: t('fields.statusInProgress') },
    { id: 'en_cours_paiement', label: t('msg.paymentInProgressChip') },
    { id: 'soldée', label: t('common.settledPlural') },
    { id: 'signée', label: t('common.signedPlural') },
    { id: 'résiliée', label: t('common.resiliatedPlural') },
  ];

  const payFilters = [
    { id: '', label: t('common.allFeminine') },
    { id: 'retard', label: t('siteOps.paymentOverdue') },
  ];

  const modeFilters = [
    { id: '', label: t('common.all') },
    ...PAYMENT_MODE_OPTIONS.map((option) => ({ id: option.value, label: t(option.labelKey) })),
  ];

  const planFilters = [
    { id: '', label: t('common.allPaymentPlans') },
    { id: 'avance', label: t('tabs.paymentByAdvance') },
    { id: 'echeancier', label: t('tabs.paymentBySchedule') },
  ];

  const hasActiveFilters = !!statusFilter || !!payFilter || !!modeFilter || !!planFilter || !!clientFilter || !!propertyFilter || !!projectFilter || !!q;
  const propertyChoices = clientFilter && clientProperties.length > 0 ? clientProperties : properties;

  const headerActions = (
    <>
      <Btn variant="secondary" icon={Download} onClick={() => downloadCsv(`/transactions/sales/export/csv?${buildStatsQuery()}`, 'ventes-gic.csv')}>{t('common.csv')}</Btn>
      <Btn variant="secondary" icon={Download} onClick={() => downloadExcel(`/transactions/sales/export/xlsx?${buildStatsQuery()}`, 'ventes-gic.xlsx')}>{t('common.excel')}</Btn>
      <Btn variant="secondary" icon={Download} onClick={() => downloadPdf(`/transactions/sales/export/pdf?${buildStatsQuery()}`, 'ventes-gic.pdf')}>PDF</Btn>
      <div className="mac-action-group">
        <MacActionBtn icon={Printer} tone="gray" title={t('common.print')} onClick={printList} />
      </div>
      <Btn icon={Plus} onClick={() => openCreate()}>{t('actions.newSale')}</Btn>
    </>
  );

  return (
    <div className="space-y-0">
      {embedded ? (
        <div className="flex flex-wrap items-center justify-end gap-2 mb-3">{headerActions}</div>
      ) : (
        <PageHeader
          mac
          title={t('pages.sales')}
          subtitle={t('pages.salesSubtitle')}
          actions={headerActions}
        />
      )}

      <div className="mac-kpi-grid mac-kpi-grid-4">
        <KpiCard title={t('pages.sales')} value={stats.total} icon={FileText} tone="violet" />
        <KpiCard title={t('status.complete')} value={stats.soldees} icon={TrendingUp} tone="emerald" />
        <KpiCard
          title={t('fields.collected')}
          value={formatMadCompact(stats.encaisse)}
          icon={Wallet}
          tone="coral"
          compact
          delta={stats.reste ? `Reste ${formatMadCompact(stats.reste)}` : undefined}
          deltaTone="muted"
        />
        <KpiCard
          title={t('kpi.salesVolume')}
          value={formatMadCompact(stats.volume)}
          icon={AlertCircle}
          tone="amber"
          compact
          delta={t('msg.toFollow', { count: stats.enCours })}
          deltaTone="muted"
        />
      </div>

      <div className={`mac-filters-panel${showFilters ? ' mac-filters-panel-open' : ''}`}>
        <div className="mac-filters-row">
          <div className="mac-filters-toolbar">
            <MacSearch
              value={q}
              onChange={setQ}
              onSubmit={() => { setPage(1); load(1); }}
              placeholder={t('msg.searchRefClientProperty')}
            />
            <MacSelect
              searchable
              value={clientFilter}
              onChange={(v) => {
                setClientFilter(v);
                setPropertyFilter('');
                setPage(1);
                load(1, { clientId: v, propertyId: '' });
              }}
              options={[
                { value: '', label: t('common.allClients') },
                ...clients.map(personChoice),
              ]}
              className="w-48 shrink-0"
            />
            {!projectId && (
              <MacSelect
                searchable
                value={projectFilter}
                onChange={(v) => {
                  setProjectFilter(v);
                  setPage(1);
                  load(1, { projectId: v });
                }}
                options={[
                  { value: '', label: t('common.allProjects') },
                  ...projects.map(projectChoice),
                ]}
                className="w-48 shrink-0"
              />
            )}
            {propertyChoices.length > 1 && (
              <MacSelect
                searchable
                value={propertyFilter}
                onChange={(v) => {
                  setPropertyFilter(v);
                  setPage(1);
                  load(1, { propertyId: v });
                }}
                options={[
                  { value: '', label: t('common.allProperties') },
                  ...propertyChoices.map(propertyChoice),
                ]}
                className="w-56 shrink-0"
              />
            )}
            <MacSelect
              value={planFilter}
              onChange={(v) => {
                setPlanFilter(v);
                setPage(1);
                load(1, { plan: v });
              }}
              options={planFilters.map((f) => ({ value: f.id, label: f.label }))}
              className="w-52 shrink-0"
            />
            <MacSelect
              value={sort}
              onChange={(v) => {
                const nextOrder = defaultOrderForSort(v);
                setSort(v);
                setOrder(nextOrder);
                setPage(1);
                load(1, { sort: v, order: nextOrder });
              }}
              options={[
                { value: 'createdAt', label: t('msg.newestFirstFeminine') },
                { value: 'reference', label: t('fields.reference') },
                { value: 'remaining', label: t('msg.remainingToPay') },
              ]}
              className="w-40 shrink-0"
            />
            <Btn
              variant="secondary"
              icon={order === 'asc' ? ArrowUp : ArrowDown}
              className="!px-2 !py-2 shrink-0"
              title={order === 'asc' ? t('msg.ascending') : t('msg.descending')}
              onClick={() => {
                const next = order === 'asc' ? 'desc' : 'asc';
                setOrder(next);
                setPage(1);
                load(1, { order: next });
              }}
            />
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
                  {statusFilters.map((f) => (
                    <button
                      key={f.id || 'all-status'}
                      type="button"
                      role="menuitem"
                      className={`mac-filter-menu-item${statusFilter === f.id ? ' mac-filter-menu-item-active' : ''}`}
                      onClick={() => {
                        setStatusFilter(f.id);
                        setPage(1);
                        load(1, { status: f.id });
                      }}
                    >
                      <span>{f.label}</span>
                      {statusFilter === f.id && <Check size={13} strokeWidth={2.5} className="mac-filter-menu-check" />}
                    </button>
                  ))}
                  <div className="mac-filter-menu-sep" />
                  <p className="mac-filter-menu-section">{t('actions.payment')}</p>
                  {payFilters.map((f) => (
                    <button
                      key={f.id || 'all-pay'}
                      type="button"
                      role="menuitem"
                      className={`mac-filter-menu-item${payFilter === f.id ? ' mac-filter-menu-item-active' : ''}`}
                      onClick={() => {
                        setPayFilter(f.id);
                        setPage(1);
                        load(1, { pay: f.id });
                      }}
                    >
                      <span>{f.label}</span>
                      {payFilter === f.id && <Check size={13} strokeWidth={2.5} className="mac-filter-menu-check" />}
                    </button>
                  ))}
                  <div className="mac-filter-menu-sep" />
                  <p className="mac-filter-menu-section">{t('fields.paymentMode')}</p>
                  {modeFilters.map((f) => (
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
                  <p className="mac-filter-menu-section">{t('fields.salePaymentPlan')}</p>
                  {planFilters.map((f) => (
                    <button
                      key={f.id || 'all-plan'}
                      type="button"
                      role="menuitem"
                      className={`mac-filter-menu-item${planFilter === f.id ? ' mac-filter-menu-item-active' : ''}`}
                      onClick={() => {
                        setPlanFilter(f.id);
                        setPage(1);
                        load(1, { plan: f.id });
                      }}
                    >
                      <span>{f.label}</span>
                      {planFilter === f.id && <Check size={13} strokeWidth={2.5} className="mac-filter-menu-check" />}
                    </button>
                  ))}
                  {hasActiveFilters && (
                    <>
                      <div className="mac-filter-menu-sep" />
                      <button
                        type="button"
                        className="mac-filter-menu-item mac-filter-menu-reset"
                        onClick={() => {
                          setStatusFilter('');
                          setPayFilter('');
                          setModeFilter('');
                          setPlanFilter('');
                          setClientFilter('');
                          setPropertyFilter('');
                          setProjectFilter('');
                          setQ('');
                          setPage(1);
                          load(1, { q: '', status: '', pay: '', mode: '', plan: '', clientId: '', propertyId: '', projectId: '' });
                          setShowFilters(false);
                        }}
                      >
                        Réinitialiser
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

      <SelectionBar selection={selection} onPrint={printList} />

      <Card padding={false}>
        {loading ? (
          <p className="p-6 text-[12px] text-gic-muted text-center">{t('common.loading')}</p>
        ) : items.length === 0 ? (
          <EmptyState title={t('msg.emptySales')} action={<Btn icon={Plus} onClick={() => openCreate()}>{t('actions.newSale')}</Btn>} />
        ) : (
          <TableWrap mac>
            <thead>
              <tr>
                <SelectAllTh selection={selection} rows={items} />
                {embedded && <Th mac>{t('columns.reference')}</Th>}
                <Th mac>{embedded ? t('columns.contractRef') : t('columns.ref')}</Th>
                <Th mac>{t('columns.client')}</Th>
                <Th mac>{t('columns.property')}</Th>
                <Th mac>{t('fields.project')}</Th>
                <Th mac>{t('columns.netPrice')}</Th>
                <Th mac>{t('columns.paid')}</Th>
                <Th mac>{t('columns.remaining')}</Th>
                <Th mac>{t('fields.salePaymentPlan')}</Th>
                <Th mac>{t('columns.status')}</Th>
                <Th mac className="mac-th-actions" aria-label={t('common.actions')} />
              </tr>
            </thead>
            <tbody>
              {items.map((s) => (
                <tr
                  key={s.id}
                  className="cursor-pointer"
                  onClick={() => (s.pending ? openCreate(s.property.id) : navigate(`/ventes/${s.id}`))}
                >
                  <SelectTd selection={selection} row={s} />
                  {embedded && (
                    <Td mac>
                      <Link to={`/biens/${s.property.id}`} className="mac-table-ref" onClick={(e) => e.stopPropagation()}>{s.property.reference}</Link>
                    </Td>
                  )}
                  <Td mac>
                    {s.pending || !s.reference ? (
                      <span className="text-gic-muted">—</span>
                    ) : (
                      <Link to={`/ventes/${s.id}`} className="mac-table-ref" onClick={(e) => e.stopPropagation()}>{s.reference}</Link>
                    )}
                  </Td>
                  <Td mac>
                    {s.pending || !s.client.id ? (
                      <button type="button" className="text-[12px] text-[#007aff] hover:underline" onClick={(e) => { e.stopPropagation(); openCreate(s.property.id); }}>
                        {t('fields.selectClient')}
                      </button>
                    ) : (
                      <PartyNames client={s.client} coClients={s.coClients} />
                    )}
                  </Td>
                  <Td mac className="mac-table-muted">
                    <Link to={`/biens/${s.property.id}`} className="hover:text-[#007aff]" onClick={(e) => e.stopPropagation()}>{s.property.name}</Link>
                  </Td>
                  <Td mac className="mac-table-muted">{s.property.project?.name || '—'}</Td>
                  <Td mac>{formatMad(s.netPrice)}</Td>
                  <Td mac className="text-gic-emerald">{formatMad(s.totalPaid)}</Td>
                  <Td mac className={s.remaining > 0 ? 'text-gic-coral font-medium' : ''}>{formatMad(s.remaining)}</Td>
                  <Td mac>
                    <span className={`mac-chip ${salePaymentPlan(s) === 'echeancier' ? 'mac-chip-blue' : 'mac-chip-gray'}`}>
                      {salePaymentPlan(s) === 'echeancier' ? t('tabs.paymentBySchedule') : t('tabs.paymentByAdvance')}
                    </span>
                  </Td>
                  <Td mac><StatusPill status={s.status} quiet /></Td>
                  <Td mac className="mac-td-actions">
                    <div className="mac-actions" onClick={(e) => e.stopPropagation()}>
                      <MacActionBtn icon={Eye} tone="blue" title={t('actions.fiche360')} onClick={() => navigate(s.pending ? `/biens/${s.property.id}` : `/ventes/${s.id}`)} />
                      <MacActionBtn icon={Pencil} tone="orange" title={s.pending ? t('actions.newSale') : t('common.edit')} onClick={() => (s.pending ? openCreate(s.property.id) : navigate(`/ventes/${s.id}`, { state: { edit: true } }))} />
                      {!s.pending && s.remaining > 0 && !['résiliée', 'annulée', 'soldée'].includes(s.status) && (
                        <MacActionBtn
                          icon={Wallet}
                          tone="green"
                          title={salePaymentPlan(s) === 'echeancier' ? t('tabs.paymentBySchedule') : t('tabs.paymentByAdvance')}
                          onClick={() => {
                            if (salePaymentPlan(s) === 'echeancier') {
                              navigate(`/ventes/${s.id}`, { state: { tab: 'echeancier' } });
                            } else {
                              setPayOpen(s.id);
                            }
                          }}
                        />
                      )}
                      {!s.pending && (
                      <MacActionBtn
                        icon={Printer}
                        tone="gray"
                        title={t('common.print')}
                        onClick={() => api(`/transactions/sales/${s.id}`).then(printSaleReceipt)}
                      />
                      )}
                      {!s.pending && !['résiliée', 'annulée', 'soldée'].includes(s.status) && (
                        <MacActionBtn
                          icon={Ban}
                          tone="red"
                          title={t('actions.resiliate')}
                          onClick={() => { setResiliateId(s.id); setResiliateMotif(''); }}
                        />
                      )}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
        <Pagination page={page} pages={pages} total={total} limit={PAGE_SIZE} onPage={(p) => load(p)} mac />
      </Card>

      <Modal open={open} size="lg" title={t('actions.newSale')} onClose={() => setOpen(false)}
        footer={<><Btn variant="secondary" onClick={() => setOpen(false)}>{t('common.cancel')}</Btn><Btn form="sale-form" type="submit">{t('common.add')}</Btn></>}
      >
        <form id="sale-form" onSubmit={save}>
          <SaleFormFields form={form} setForm={setForm} clients={clients} properties={properties} editMode={false} />
          {error && <p className="mt-3 text-[11px] text-gic-coral">{error}</p>}
        </form>
      </Modal>

      <Modal open={!!payOpen} title={t('actions.newPayment')} onClose={() => setPayOpen(null)}
        footer={<><Btn variant="secondary" onClick={() => setPayOpen(null)}>{t('common.cancel')}</Btn><Btn form="pay-form" type="submit">{t('common.validate')}</Btn></>}
      >
        <form id="pay-form" onSubmit={addPayment} className="grid gap-3">
          <Input label={t('fields.amountMadRequired')} required type="number" min="0" step="0.01" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} />
          <Input label={`${t('fields.paymentDate')} *`} required type="date" value={payForm.date} onChange={(e) => setPayForm({ ...payForm, date: e.target.value })} />
          <Select label={t('fields.nature')} value={payForm.nature} onChange={(e) => setPayForm({ ...payForm, nature: e.target.value })}>
            <option value="acompte">{t('fields.paymentNatureAdvance')}</option>
            <option value="echeance">{t('fields.paymentNatureInstallment')}</option>
            <option value="solde">{t('fields.paymentNatureBalance')}</option>
          </Select>
          <PaymentModeFields
            values={payForm}
            onChange={(patch) => setPayForm({ ...payForm, ...patch })}
          />
          <div>
            <label className="mb-1 block text-[11px] font-medium text-gic-muted">{t('fields.proofDocument')}</label>
            <DocumentFileActions
              accept=".pdf,.jpg,.jpeg,.png,.webp"
              onChange={(e) => setPayForm({ ...payForm, proof: e.target.files?.[0] || null })}
            />
          </div>
        </form>
      </Modal>

      <Modal open={!!resiliateId} title={t('actions.resiliate')} onClose={() => setResiliateId(null)}
        footer={<><Btn variant="secondary" onClick={() => setResiliateId(null)}>{t('common.cancel')}</Btn><Btn variant="danger" onClick={confirmResiliate} disabled={!resiliateMotif.trim()}>{t('actions.resiliate')}</Btn></>}
      >
        <p className="text-[12px] text-gic-muted mb-3">{t('msg.rentalTerminateHint')}</p>
        <textarea className="w-full h-24 rounded-xl border border-gic-border p-3 text-[12px]" placeholder={t('msg.resiliateMotifPlaceholder')} value={resiliateMotif} onChange={(e) => setResiliateMotif(e.target.value)} />
      </Modal>
    </div>
  );
}
