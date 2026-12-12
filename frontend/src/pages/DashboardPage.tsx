import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  RefreshCw, RotateCcw, ChevronRight, Calendar, Printer, Phone,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, fetchProjectList, fetchChantierList, formatDate, formatMad } from '../lib/api';
import { escHtml } from '../lib/companyPrint';
import { requestPrintChoice } from '../components/PrintChoiceModal';
import { sectionsFromHeadings } from '../lib/printBlocks';
import { buildFiltersHtml, buildRowsTableHtml, printRows } from '../lib/listPrint';
import { useAuth } from '../context/AuthContext';
import { canAccessRoute } from '../lib/permissions';
import { Btn, Card, MacDateInput, MacSelect, SectionTitle, StatCell } from '../components/ui';
import { ClientClassPills } from '../components/ClientFormFields';
import { useI18n } from '../i18n/I18nContext';

type DashboardData = {
  immobilier: Record<string, number>;
  finance: Record<string, number>;
  chantier: Record<string, number>;
  entreprises?: { total: number; active: number; engaged: number; finished: number; open: number };
  alertes: Record<string, number>;
  todo?: Array<{ kind: string; title: string; detail: string; path: string }>;
  trends: { clientsLast30: number; clientsDeltaPct: number };
  recent: {
    calls: {
      id: string;
      kind: 'vente' | 'location';
      reference: string;
      path: string;
      property: string;
      project?: string;
      hierarchy?: string;
      dueDate: string;
      daysLate: number;
      scheduleCount: number;
      amount: number;
      clients: { id: string; firstName: string; lastName: string; phone1: string | null; phone2: string | null; email?: string | null; identityNumber?: string | null }[];
    }[];
    clients: {
      id: string;
      reference: string;
      firstName: string;
      lastName: string;
      email: string;
      isBuyer: boolean;
      isProspect: boolean;
      isTenant: boolean;
    }[];
  };
};

const EMPTY_FILTERS = { projectId: '', chantierId: '', dateFrom: '', dateTo: '' };

type CallRow = DashboardData['recent']['calls'][number];

type DashAppointment = {
  id: string;
  title: string;
  startsAt: string;
  status?: string | null;
  contactName?: string | null;
  place?: string | null;
};

function callNames(row: CallRow) {
  return row.clients.map((person) => `${person.firstName} ${person.lastName}`.trim()).filter(Boolean).join(', ');
}

function telHref(phone: string) {
  return `tel:${phone.replace(/[^\d+]/g, '')}`;
}

function formatDateLocalized(lang: string) {
  return new Date().toLocaleDateString(lang === 'ar' ? 'ar-MA' : lang === 'en' ? 'en-GB' : 'fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export default function DashboardPage() {
  const { user } = useAuth();
  const { t, lang } = useI18n();
  const [data, setData] = useState<DashboardData | null>(null);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [chantiers, setChantiers] = useState<{ id: string; name: string }[]>([]);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [appointments, setAppointments] = useState<DashAppointment[]>([]);

  const loadDashboard = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    setError('');
    const qs = new URLSearchParams();
    if (filters.projectId) qs.set('projectId', filters.projectId);
    if (filters.chantierId) qs.set('chantierId', filters.chantierId);
    if (filters.dateFrom) qs.set('dateFrom', filters.dateFrom);
    if (filters.dateTo) qs.set('dateTo', filters.dateTo);
    try {
      const res = await api<DashboardData>(`/dashboard?${qs}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('msg.serverError'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [filters, t]);

  useEffect(() => {
    fetchProjectList<{ id: string; name: string }>().then(setProjects).catch(() => {});
    fetchChantierList<{ id: string; name: string }>().then(setChantiers).catch(() => {});
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    if (user && !canAccessRoute(user.role, '/rendez-vous', user.accessModules)) {
      setAppointments([]);
      return;
    }
    api<DashAppointment[]>('/documents/appointments')
      .then((rows) => {
        const start = new Date();
        start.setHours(0, 0, 0, 0);
        const upcoming = (Array.isArray(rows) ? rows : [])
          .filter((row) => row.status !== 'annule' && new Date(row.startsAt).getTime() >= start.getTime())
          .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
          .slice(0, 8);
        setAppointments(upcoming);
      })
      .catch(() => setAppointments([]));
  }, [user]);

  const clientDelta = data?.trends
    ? data.trends.clientsLast30 === 0
      ? t('dashboard.noNewClients')
      : data.trends.clientsDeltaPct > 0
        ? `+${data.trends.clientsDeltaPct}%`
        : `${data.trends.clientsLast30} ${t('dashboard.thisMonth')}`
    : undefined;

  const clientDeltaTone =
    data?.trends?.clientsLast30 ? 'emerald' : 'muted';

  const calls = data?.recent.calls ?? [];
  const recentClients = data?.recent.clients ?? [];
  const hasActiveFilters =
    !!filters.projectId || !!filters.chantierId || !!filters.dateFrom || !!filters.dateTo;
  const alertItems = [
    { label: t('nav.receipts'), value: data?.alertes.paiementsASuivre, to: '/ventes' },
    { label: t('nav.purchases'), value: data?.alertes.achatsAction, to: '/achats' },
    { label: t('nav.maintenance'), value: data?.alertes.enginsMaintenance, to: '/engins' },
    { label: t('nav.documents'), value: data?.alertes.documentsExpirant, to: '/documents?alert=expiring' },
    { label: t('docs.lateDossiers'), value: data?.alertes.documentsEnRetard, to: '/documents?alert=late' },
  ].filter((a) => (a.value ?? 0) > 0 && (!user || canAccessRoute(user.role, a.to.split('?')[0], user.accessModules)));
  const todoItems = (data?.todo || []).filter((item) => !user || canAccessRoute(user.role, item.path.split('?')[0], user.accessModules));
  const todoKind = (kind: string) => {
    if (kind === 'paper') return t('dashboard.todoPaper');
    if (kind === 'payment') return t('dashboard.todoPayment');
    if (kind === 'delivery') return t('dashboard.todoDelivery');
    if (kind === 'missing') return t('dashboard.todoMissing');
    return t('dashboard.todoDocument');
  };

  function callColumns() {
    return [
      { label: t('columns.type'), value: (row: CallRow) => (row.kind === 'location' ? t('dashboard.rentalKind') : t('dashboard.saleKind')) },
      { label: t('fields.property'), value: (row: CallRow) => row.property },
      { label: t('fields.project'), value: (row: CallRow) => row.project || '' },
      { label: t('fields.hierarchy'), value: (row: CallRow) => row.hierarchy || '' },
      { label: t('fields.client'), value: (row: CallRow) => callNames(row) },
      { label: t('fields.phone1'), value: (row: CallRow) => row.clients.map((person) => (person.phone1 || '').trim()).filter(Boolean).join(' · ') },
      { label: t('fields.phone2'), value: (row: CallRow) => row.clients.map((person) => (person.phone2 || '').trim()).filter(Boolean).join(' · ') },
      { label: t('columns.email'), value: (row: CallRow) => row.clients.map((person) => (person.email || '').trim()).filter(Boolean).join(' · ') },
      { label: t('columns.cin'), value: (row: CallRow) => row.clients.map((person) => (person.identityNumber || '').trim()).filter(Boolean).join(' · ') },
      { label: t('fields.dueDate'), value: (row: CallRow) => formatDate(row.dueDate) },
      { label: t('dashboard.late'), value: (row: CallRow) => t('dashboard.daysLate', { count: row.daysLate }) },
      { label: t('dashboard.overdueAmount'), value: (row: CallRow) => formatMad(row.amount), align: 'right' as const },
    ];
  }

  function printCalls() {
    printRows({
      title: t('dashboard.latePaymentList'),
      subtitle: formatDateLocalized(lang),
      rows: calls,
      columns: callColumns(),
    });
  }

  function printDashboard() {
    if (!data) return;
    const grid = (rows: [string, unknown][]) => `<div class="grid">${rows
      .map(([k, v]) => `<p><span class="k">${escHtml(k)} :</span> ${escHtml(v ?? '—')}</p>`)
      .join('')}</div>`;
    const period = filters.dateFrom || filters.dateTo
      ? `${filters.dateFrom ? formatDate(filters.dateFrom) : '…'} → ${filters.dateTo ? formatDate(filters.dateTo) : '…'}`
      : '';
    const bodyHtml = `${buildFiltersHtml([
      [t('fields.project'), filters.projectId && projects.find((p) => p.id === filters.projectId)?.name],
      [t('fields.chantier'), filters.chantierId && chantiers.find((c) => c.id === filters.chantierId)?.name],
      [t('listPrint.period'), period],
    ])}
      ${grid([
        [t('nav.clients'), `${data.immobilier.clients ?? 0}${clientDelta ? ` (${clientDelta})` : ''}`],
        [t('dashboard.availableProperties'), `${data.immobilier.disponibles ?? 0} (${data.immobilier.reserves ?? 0} ${t('dashboard.reserved')})`],
        [t('dashboard.activeProjects'), `${data.immobilier.projectsEncore ?? 0} (${data.immobilier.projectsValides ?? 0} ${t('dashboard.validated')})`],
        [t('dashboard.activeSites'), `${data.chantier.actifs ?? 0} (${data.chantier.avancement ?? 0}% ${t('dashboard.progressPct')})`],
        [t('dashboard.engagedCompanies'), `${data.entreprises?.engaged ?? 0} (${t('dashboard.finishedEngagements', { count: data.entreprises?.finished ?? 0 })})`],
      ])}
      <h2>${escHtml(t('dashboard.alerts'))}</h2>
      ${alertItems.length ? grid(alertItems.map((a) => [a.label, a.value])) : `<p class="muted">${escHtml(t('dashboard.noAlerts'))}</p>`}
      <h2>${escHtml(`${t('dashboard.summary')} — ${t('nav.group.finance')}`)}</h2>
      ${grid([
        [t('dashboard.totalSales'), formatMad(data.finance.ventesTotal)],
        [t('dashboard.toCollect'), formatMad(data.finance.reste)],
        [t('dashboard.balanceSolde'), formatMad(data.finance.solde)],
        [t('dashboard.sitePurchases'), formatMad(data.finance.achats)],
      ])}
      <h2>${escHtml(`${t('dashboard.summary')} — ${t('nav.group.realEstate')}`)}</h2>
      ${grid([
        [t('nav.projects'), data.immobilier.projects],
        [t('dashboard.soldProperties'), data.immobilier.vendus],
        [t('dashboard.activeRentals'), data.immobilier.rentals],
        [t('dashboard.prospects'), data.immobilier.prospects],
      ])}
      <h2>${escHtml(`${t('dashboard.summary')} — ${t('nav.sites')}`)}</h2>
      ${grid([
        [t('dashboard.workers'), data.chantier.ouvriers],
        [t('dashboard.avgProgress'), `${data.chantier.avancement ?? 0} %`],
        [t('nav.equipment'), data.chantier.engins],
        [t('dashboard.inMaintenance'), data.chantier.enginsMaintenance],
        [t('dashboard.engagedCompanies'), data.entreprises?.engaged ?? 0],
        [t('pages.entreprisesFinished'), data.entreprises?.finished ?? 0],
        [t('pages.entreprisesOpen'), data.entreprises?.open ?? 0],
      ])}
      <h2>${escHtml(t('dashboard.today'))}</h2>
      ${calls.length ? buildRowsTableHtml<DashboardData['recent']['calls'][number]>(callColumns(), calls) : `<p class="muted">${escHtml(t('dashboard.callEmpty'))}</p>`}
      <h2>${escHtml(t('dashboard.lastClients'))}</h2>
      ${recentClients.length ? buildRowsTableHtml<DashboardData['recent']['clients'][number]>([
        { label: t('common.reference'), value: (c) => c.reference },
        { label: t('common.name'), value: (c) => `${c.firstName} ${c.lastName}` },
        { label: t('common.email'), value: (c) => c.email },
        { label: t('common.type'), value: (c) => [c.isProspect && t('fields.prospect'), c.isBuyer && t('fields.buyer'), c.isTenant && t('fields.tenant')].filter(Boolean).join(', ') },
      ], recentClients) : `<p class="muted">${escHtml(t('dashboard.noClients'))}</p>`}`;
    requestPrintChoice({
      title: t('pages.dashboard'),
      subtitle: formatDateLocalized(lang),
      sections: sectionsFromHeadings(bodyHtml),
    });
  }

  return (
    <div className="mac-dash space-y-6 w-full">
      <div className="mac-dash-toolbar">
        <div>
          <h1 className="mac-dash-title">{t('pages.dashboard')}</h1>
          <p className="mac-dash-date">{formatDateLocalized(lang)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 relative z-[1]">
          <Btn
            variant="secondary"
            icon={Calendar}
            title={t('common.filters')}
            aria-label={t('common.filters')}
            className="!px-2 !py-2"
            onClick={() => setShowFilters((v) => !v)}
          />
          <Btn
            variant="secondary"
            icon={RefreshCw}
            title={t('common.refresh')}
            aria-label={t('common.refresh')}
            className={`!px-2 !py-2 ${refreshing ? '[&_svg]:animate-spin' : ''}`}
            onClick={() => loadDashboard(true)}
            disabled={refreshing}
          />
          <Btn
            variant="secondary"
            icon={Printer}
            title={t('common.print')}
            aria-label={t('common.print')}
            className="!px-2 !py-2"
            onClick={printDashboard}
            disabled={!data}
          />
        </div>
      </div>
      {showFilters && (
        <div className="mac-toolbar">
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 flex-1 min-w-0">
            <MacSelect
              label={t('fields.project')}
              searchable={false}
              value={filters.projectId}
              onChange={(projectId) => setFilters({ ...filters, projectId })}
              options={[
                { value: '', label: t('fields.allProjects') },
                ...projects.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
            <MacSelect
              label={t('fields.chantier')}
              value={filters.chantierId}
              onChange={(chantierId) => setFilters({ ...filters, chantierId })}
              options={[
                { value: '', label: t('fields.allSites') },
                ...chantiers.map((c) => ({ value: c.id, label: c.name })),
              ]}
            />
            <MacDateInput
              label={t('fields.startDate')}
              value={filters.dateFrom}
              onChange={(dateFrom) => setFilters({ ...filters, dateFrom })}
            />
            <MacDateInput
              label={t('fields.endDate')}
              value={filters.dateTo}
              onChange={(dateTo) => setFilters({ ...filters, dateTo })}
            />
          </div>
          <Btn
            variant="secondary"
            icon={RotateCcw}
            title={t('common.resetFilters')}
            aria-label={t('common.resetFilters')}
            className="!px-2 !py-2 shrink-0"
            onClick={() => setFilters(EMPTY_FILTERS)}
            disabled={!hasActiveFilters}
          />
        </div>
      )}

      {error && (
        <Card className="border-gic-coral/30 bg-gic-coral-soft/20 !p-4">
          <p className="text-[12px] text-gic-coral font-medium">{error}</p>
          <Btn variant="secondary" className="mt-2" onClick={() => loadDashboard()}>{t('common.retry')}</Btn>
        </Card>
      )}

      <section>
        <div className="mac-stat-bar">
          <Link to="/clients">
            <StatCell
              title={t('nav.clients')}
              value={loading ? '…' : (data?.immobilier.clients ?? '—')}
              delta={clientDelta}
              deltaTone={clientDeltaTone}
            />
          </Link>
          <Link to="/biens">
            <StatCell
              title={t('dashboard.availableProperties')}
              value={loading ? '…' : (data?.immobilier.disponibles ?? '—')}
              delta={data ? `${data.immobilier.reserves ?? 0} ${t('dashboard.reserved')}` : undefined}
              deltaTone="muted"
            />
          </Link>
          <Link to="/projets">
            <StatCell
              title={t('dashboard.activeProjects')}
              value={loading ? '…' : (data?.immobilier.projectsEncore ?? '—')}
              delta={data ? `${data.immobilier.projectsValides ?? 0} ${t('dashboard.validated')}` : undefined}
              deltaTone="muted"
            />
          </Link>
          <Link to="/chantiers">
            <StatCell
              title={t('dashboard.activeSites')}
              value={loading ? '…' : (data?.chantier.actifs ?? '—')}
              delta={data ? `${data.chantier.avancement ?? 0}% ${t('dashboard.progressPct')}` : undefined}
              deltaTone="muted"
            />
          </Link>
          <Link to="/entreprises">
            <StatCell
              title={t('dashboard.engagedCompanies')}
              value={loading ? '…' : (data?.entreprises?.engaged ?? '—')}
              delta={data ? t('dashboard.finishedEngagements', { count: data.entreprises?.finished ?? 0 }) : undefined}
              deltaTone="muted"
            />
          </Link>
        </div>
      </section>

      <section>
        <SectionTitle>{t('dashboard.recentActivity')}</SectionTitle>
        <div className="grid lg:grid-cols-3 gap-4">
          <Card padding={false} className="lg:col-span-2">
            <div className="mac-panel-header">
              <h3 className="mac-panel-title">{t('dashboard.today')}</h3>
              <div className="flex items-center gap-2">
                {!loading && <span className="text-[11px] text-gic-muted">{t('dashboard.callCount', { count: calls.length })}</span>}
                <Btn variant="secondary" size="sm" icon={Printer} onClick={printCalls} disabled={loading || calls.length === 0}>
                  {t('dashboard.printCalls')}
                </Btn>
              </div>
            </div>
            <p className="px-4 pt-2 text-[11px] text-gic-muted">{t('dashboard.callHint')}</p>
            <div className="max-h-[28rem] overflow-auto">
            {loading && <p className="text-[12px] text-gic-muted py-8 text-center">{t('common.loading')}</p>}
            {!loading && calls.length === 0 && (
              <p className="text-[12px] text-gic-muted py-8 text-center">{t('dashboard.callEmpty')}</p>
            )}
            {calls.map((row) => (
                <div key={`${row.kind}-${row.id}`} className="mac-row">
                  <div className="min-w-0">
                    <Link to={row.path} className="mac-row-title truncate hover:underline">
                      {row.property || row.reference}
                    </Link>
                    {(row.project || row.hierarchy) ? (
                      <p className="truncate text-[11px] text-gic-muted">{[row.project, row.hierarchy].filter(Boolean).join(' · ')}</p>
                    ) : null}
                    <p className="mac-row-subtitle truncate">
                      {row.kind === 'location' ? t('dashboard.rentalKind') : t('dashboard.saleKind')}
                      {' · '}
                      {callNames(row) || '—'}
                    </p>
                    <p className="mt-0.5 flex flex-col gap-0.5 text-[11px]">
                      {row.clients.length === 0 && <span className="text-gic-muted">{t('dashboard.noPhone')}</span>}
                      {row.clients.map((person) => (
                        <span key={person.id} className="flex flex-wrap gap-x-3 gap-y-0.5">
                          <span className="text-gic-muted">{[person.firstName, person.lastName].filter(Boolean).join(' ')}</span>
                          {person.phone1?.trim() ? (
                            <a href={telHref(person.phone1)} className="inline-flex items-center gap-1 text-gic-violet hover:underline">
                              <Phone size={11} />
                              {t('fields.phone1')} : {person.phone1.trim()}
                            </a>
                          ) : (
                            <span className="text-gic-muted">{t('fields.phone1')} : —</span>
                          )}
                          {person.phone2?.trim() ? (
                            <a href={telHref(person.phone2)} className="inline-flex items-center gap-1 text-gic-violet hover:underline">
                              <Phone size={11} />
                              {t('fields.phone2')} : {person.phone2.trim()}
                            </a>
                          ) : (
                            <span className="text-gic-muted">{t('fields.phone2')} : —</span>
                          )}
                        </span>
                      ))}
                    </p>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <div className="mac-row-meta hidden sm:block text-right">
                      <p className="mac-row-meta-value text-gic-coral">{t('dashboard.daysLate', { count: row.daysLate })}</p>
                      <p className="text-[11px] text-gic-muted">
                        {formatMad(row.amount)} · {formatDate(row.dueDate)}
                        {row.scheduleCount > 1 ? ` · ${t('dashboard.scheduleCount', { count: row.scheduleCount })}` : ''}
                      </p>
                    </div>
                    <Link to={row.path} aria-label={row.property}>
                      <ChevronRight size={14} strokeWidth={2} className="mac-row-chevron" />
                    </Link>
                  </div>
                </div>
            ))}
            </div>
          </Card>

          <div className="space-y-4">
          <Card padding={false}>
            <div className="mac-panel-header">
              <h3 className="mac-panel-title">{t('dashboard.appointments')}</h3>
              <Link to="/rendez-vous" className="mac-panel-action">{t('actions.open')}</Link>
            </div>
            <div className="max-h-80 overflow-auto">
              {appointments.length === 0 && (
                <p className="text-[12px] text-gic-muted py-6 text-center">{t('dashboard.noAppointments')}</p>
              )}
              {appointments.map((row) => {
                const when = new Date(row.startsAt);
                const time = when.toLocaleTimeString(lang === 'ar' ? 'ar-MA' : lang === 'en' ? 'en-GB' : 'fr-FR', { hour: '2-digit', minute: '2-digit' });
                return (
                  <Link key={row.id} to="/rendez-vous" className="mac-row">
                    <div className="min-w-0">
                      <p className="mac-row-title truncate">{row.title}</p>
                      <p className="mac-row-subtitle truncate">
                        {[row.contactName, row.place].filter(Boolean).join(' · ') || '—'}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="mac-row-meta-value">{time}</p>
                      <p className="text-[11px] text-gic-muted">{formatDate(row.startsAt)}</p>
                    </div>
                  </Link>
                );
              })}
            </div>
          </Card>

          <Card padding={false}>
            <div className="mac-panel-header">
              <h3 className="mac-panel-title mac-panel-title-amber">{t('dashboard.alerts')}</h3>
            </div>
            {loading && <p className="text-[12px] text-gic-muted py-6 text-center">{t('common.loading')}</p>}
            {!loading && (() => {
              if (alertItems.length === 0) {
                return <p className="text-[12px] text-gic-muted py-6 text-center">{t('dashboard.noAlerts')}</p>;
              }
              return alertItems.map((a) => (
                <Link key={a.label} to={a.to} className="mac-row">
                  <span className="mac-row-title">{a.label}</span>
                  <div className="flex items-center gap-1.5">
                    <span className="mac-row-count">{a.value}</span>
                    <ChevronRight size={14} strokeWidth={2} className="mac-row-chevron" />
                  </div>
                </Link>
              ));
            })()}
          </Card>
          </div>
        </div>
      </section>

      {/* Synthèse */}
      <section>
        <SectionTitle>{t('dashboard.summary')}</SectionTitle>
        <div className="grid lg:grid-cols-3 gap-4">
          <SynthGroup title={t('nav.group.finance')} to="/balance" tone="green">
            <SynthRow label={t('dashboard.totalSales')} value={formatMad(data?.finance.ventesTotal)} />
            <SynthRow label={t('dashboard.toCollect')} value={formatMad(data?.finance.reste)} highlight={!!data?.finance.reste} />
            <SynthRow label={t('dashboard.balanceSolde')} value={formatMad(data?.finance.solde)} />
            <SynthRow label={t('dashboard.sitePurchases')} value={formatMad(data?.finance.achats)} />
          </SynthGroup>
          <SynthGroup title={t('nav.group.realEstate')} to="/projets" tone="teal">
            <SynthRow label={t('nav.projects')} value={data?.immobilier.projects ?? '—'} />
            <SynthRow label={t('dashboard.soldProperties')} value={data?.immobilier.vendus ?? '—'} />
            <SynthRow label={t('dashboard.activeRentals')} value={data?.immobilier.rentals ?? '—'} />
            <SynthRow label={t('dashboard.prospects')} value={data?.immobilier.prospects ?? '—'} />
          </SynthGroup>
          <SynthGroup title={t('nav.sites')} to="/chantiers" tone="orange">
            <SynthRow label={t('dashboard.workers')} value={data?.chantier.ouvriers ?? '—'} />
            <SynthRow label={t('dashboard.avgProgress')} value={`${data?.chantier.avancement ?? 0} %`} />
            <SynthRow label={t('nav.equipment')} value={data?.chantier.engins ?? '—'} />
            <SynthRow label={t('dashboard.inMaintenance')} value={data?.chantier.enginsMaintenance ?? '—'} highlight={!!data?.chantier.enginsMaintenance} />
            <SynthRow label={t('dashboard.engagedCompanies')} value={data?.entreprises?.engaged ?? '—'} />
            <SynthRow label={t('pages.entreprisesFinished')} value={data?.entreprises?.finished ?? '—'} />
            <SynthRow label={t('pages.entreprisesOpen')} value={data?.entreprises?.open ?? '—'} />
          </SynthGroup>
        </div>
      </section>

      <section>
        <SectionTitle>{t('dashboard.lastClients')}</SectionTitle>
        <Card padding={false}>
          <table className="mac-table">
            <thead>
              <tr>
                <th>{t('common.reference')}</th>
                <th>{t('common.name')}</th>
                <th className="hidden md:table-cell">{t('common.email')}</th>
                <th>{t('common.type')}</th>
                <th className="w-16" />
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr><td colSpan={5} className="!text-center mac-table-muted !py-8">{t('common.loading')}</td></tr>
              )}
              {!loading && recentClients.length === 0 && (
                <tr><td colSpan={5} className="!text-center mac-table-muted !py-8">{t('dashboard.noClients')}</td></tr>
              )}
              {recentClients.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link to={`/clients/${c.id}`} className="mac-table-ref">{c.reference}</Link>
                  </td>
                  <td className="font-medium">{c.firstName} {c.lastName}</td>
                  <td className="mac-table-muted hidden md:table-cell">{c.email || '—'}</td>
                  <td>
                    <ClientClassPills isBuyer={c.isBuyer} isProspect={c.isProspect} isTenant={c.isTenant} />
                  </td>
                  <td className="text-right">
                    <Link to={`/clients/${c.id}`} className="mac-table-action">{t('common.sheet')}</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </section>

      <section>
        <SectionTitle>{t('dashboard.otherToday')}</SectionTitle>
        <Card padding={false}>
          {loading && <p className="text-[12px] text-gic-muted py-6 text-center">{t('common.loading')}</p>}
          {!loading && todoItems.length === 0 && (
            <p className="text-[12px] text-gic-muted py-6 text-center">{t('dashboard.todayEmpty')}</p>
          )}
          {!loading && todoItems.map((item, index) => (
            <Link key={`${item.path}-${item.title}-${index}`} to={item.path} className="mac-row">
              <div className="min-w-0">
                <p className="mac-row-title truncate">{item.title}</p>
                <p className="mac-row-subtitle truncate">{todoKind(item.kind)} · {item.detail}</p>
              </div>
              <ChevronRight size={14} strokeWidth={2} className="mac-row-chevron shrink-0" />
            </Link>
          ))}
        </Card>
      </section>
    </div>
  );
}

function SynthGroup({
  title,
  to,
  children,
  tone,
}: {
  title: string;
  to: string;
  children: ReactNode;
  tone?: 'amber' | 'green' | 'teal' | 'orange';
}) {
  const { t } = useI18n();
  return (
    <Card padding={false}>
      <div className="mac-panel-header">
        <h3 className={`mac-panel-title${tone ? ` mac-panel-title-${tone}` : ''}`}>{title}</h3>
        <Link to={to} className="mac-panel-action">{t('actions.open')}</Link>
      </div>
      <div>{children}</div>
    </Card>
  );
}

function SynthRow({ label, value, highlight }: { label: string; value: string | number | undefined; highlight?: boolean }) {
  return (
    <div className="mac-row">
      <span className="mac-row-subtitle !mt-0 !text-[13px]">{label}</span>
      <span className={`text-[13px] tabular-nums ${highlight ? 'mac-status-danger' : 'text-gic-ink'}`}>{value ?? '—'}</span>
    </div>
  );
}
