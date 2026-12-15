import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, Check, CheckCircle2, Download, Hammer, Pencil, Plus, Printer, SlidersHorizontal, Trash2, Upload } from 'lucide-react';
import { api, downloadCsv, downloadExcel, uploadForm, type PaginatedResponse } from '../lib/api';
import { printRows } from '../lib/listPrint';
import { appAlert, appConfirm } from '../lib/dialog';
import { useCreateQuery } from '../hooks/useCreateQuery';
import { useI18n } from '../i18n/I18nContext';
import { clampRib } from '../lib/rib';
import { BankField } from '../components/BankField';
import { IceField } from '../components/IceField';
import { PhoneField } from '../components/PhoneField';
import { RibField } from '../components/RibField';
import { Btn, EmptyState, Input, KpiCard, MacActionBtn, MacSearch, MacSelect, Modal, PageHeader, TableWrap, Td, Textarea, Th } from '../components/ui';

type Entreprise = {
  id: string;
  reference: string;
  companyName: string;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  ice?: string | null;
  bankName?: string | null;
  rib?: string | null;
  remark?: string | null;
  isActive?: boolean;
  engagements?: number;
  finished?: number;
};

type Stats = { total: number; active: number; engaged: number; finished: number; open: number };

const emptyForm = () => ({ companyName: '', phone: '', email: '', address: '', ice: '', bankName: '', rib: '', remark: '' });

export default function EntreprisesPage() {
  const { t } = useI18n();
  const [items, setItems] = useState<Entreprise[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm());
  const [q, setQ] = useState('');
  const [activeFilter, setActiveFilter] = useState('');
  const [engagedFilter, setEngagedFilter] = useState('');
  const [sort, setSort] = useState('companyName');
  const [order, setOrder] = useState<'asc' | 'desc'>('asc');
  const [showFilters, setShowFilters] = useState(false);
  const [stats, setStats] = useState<Stats>({ total: 0, active: 0, engaged: 0, finished: 0, open: 0 });
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<'csv' | 'xlsx'>('xlsx');
  const [importCsv, setImportCsv] = useState('');
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importResult, setImportResult] = useState<string | null>(null);

  function queryOf(overrides: { q?: string; active?: string; engaged?: string; sort?: string; order?: string } = {}) {
    const qs = new URLSearchParams();
    const search = overrides.q ?? q;
    const active = overrides.active ?? activeFilter;
    const engaged = overrides.engaged ?? engagedFilter;
    const sortBy = overrides.sort ?? sort;
    const sortOrder = overrides.order ?? order;
    if (search) qs.set('q', search);
    if (active) qs.set('active', active);
    if (engaged) qs.set('engaged', engaged);
    if (sortBy) qs.set('sort', sortBy);
    if (sortOrder) qs.set('order', sortOrder);
    return qs.toString();
  }

  function load(overrides: { q?: string; active?: string; engaged?: string; sort?: string; order?: string } = {}) {
    setLoading(true);
    const qs = queryOf(overrides);
    Promise.all([
      api<PaginatedResponse<Entreprise>>(`/entreprises?${qs}`),
      api<Stats>(`/entreprises/stats?${qs}`),
    ])
      .then(([res, nextStats]) => {
        setItems(res.items || []);
        setStats(nextStats);
      })
      .catch((err) => appAlert(err instanceof Error ? err.message : t('common.error')))
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);

  function openCreate() {
    setEditId(null);
    setForm(emptyForm());
    setOpen(true);
  }

  useCreateQuery(openCreate);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api(editId ? `/entreprises/${editId}` : '/entreprises', {
        method: editId ? 'PUT' : 'POST',
        body: JSON.stringify(form),
      });
      setOpen(false);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function remove(id: string) {
    if (!await appConfirm(t('msg.confirmDelete'))) return;
    try {
      await api(`/entreprises/${id}`, { method: 'DELETE' });
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function printList() {
    printRows<Entreprise>({
      title: t('nav.companies'),
      filters: [
        [t('listPrint.search'), q],
        [t('common.status'), activeFilter === 'true' ? t('kpi.active') : activeFilter === 'false' ? t('common.inactivePlural') : ''],
        [t('pages.entrepriseSubcontracts'), engagedFilters.find((item) => item.id === engagedFilter)?.label],
        [t('listPrint.sort'), sort !== 'companyName' || order !== 'asc' ? `${sortOptions.find((item) => item.value === sort)?.label || sort} (${order === 'asc' ? t('msg.ascending') : t('msg.descending')})` : ''],
      ],
      columns: [
        { label: t('columns.reference'), value: (row) => row.reference },
        { label: t('columns.companyName'), value: (row) => row.companyName },
        { label: t('fields.phone'), value: (row) => row.phone },
        { label: t('fields.email'), value: (row) => row.email },
        { label: t('fields.address'), value: (row) => row.address },
        { label: t('fields.ice'), value: (row) => row.ice },
        { label: t('fields.bank'), value: (row) => row.bankName },
        { label: t('fields.rib'), value: (row) => row.rib },
        { label: t('pages.entrepriseSubcontracts'), value: (row) => row.engagements ?? 0, align: 'center' },
        { label: t('pages.entreprisesFinished'), value: (row) => row.finished ?? 0, align: 'center' },
      ],
      rows: items,
    });
  }

  async function doImport(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (importMode === 'xlsx' && !importFile) {
        setImportResult(t('msg.importFileRequired'));
        return;
      }
      const res: { created: number; skipped: number; errors: string[] } = importMode === 'xlsx'
        ? await uploadForm('/entreprises/import/xlsx', (() => {
          const fd = new FormData();
          fd.append('file', importFile as File);
          return fd;
        })()) as { created: number; skipped: number; errors: string[] }
        : await api<{ created: number; skipped: number; errors: string[] }>('/entreprises/import/csv', {
          method: 'POST',
          body: JSON.stringify({ csv: importCsv }),
        });
      const detail = (res.errors || []).join(' · ');
      setImportResult(`${t('msg.createdSkipped', { created: res.created, skipped: res.skipped })}${detail ? ` — ${detail}` : ''}`);
      if (res.created > 0) {
        setQ('');
        setActiveFilter('');
        setEngagedFilter('');
        load({ q: '', active: '', engaged: '' });
      }
    } catch (err) {
      setImportResult(err instanceof Error ? err.message : t('msg.importError'));
    }
  }

  const sortOptions = [
    { value: 'companyName', label: t('msg.nameAZ') },
    { value: 'reference', label: t('fields.reference') },
    { value: 'engagements', label: t('pages.entrepriseSubcontracts') },
    { value: 'finished', label: t('pages.entreprisesFinished') },
  ];
  const statusFilters = [
    { id: '', label: t('common.all') },
    { id: 'true', label: t('kpi.active') },
    { id: 'false', label: t('common.inactivePlural') },
  ];
  const engagedFilters = [
    { id: '', label: t('common.all') },
    { id: 'true', label: t('pages.entreprisesEngaged') },
    { id: 'false', label: t('pages.entreprisesWithout') },
    { id: 'finished', label: t('pages.entreprisesFinished') },
    { id: 'open', label: t('pages.entreprisesOpen') },
  ];
  const hasActiveFilters = !!activeFilter || !!engagedFilter;

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('nav.companies')}
        subtitle={t('pages.entreprisesHint')}
        actions={
          <>
            <Btn variant="secondary" icon={Upload} onClick={() => { setImportOpen(true); setImportResult(null); }}>{t('common.importShort')}</Btn>
            <Btn variant="secondary" icon={Download} onClick={() => downloadCsv(`/entreprises/export/csv?${queryOf()}`, 'entreprises-gic.csv')}>{t('common.csv')}</Btn>
            <Btn variant="secondary" icon={Download} onClick={() => downloadExcel(`/entreprises/export/xlsx?${queryOf()}`, 'entreprises-gic.xlsx')}>{t('common.excel')}</Btn>
            <div className="mac-action-group">
              <MacActionBtn icon={Printer} tone="gray" title={t('common.print')} onClick={printList} />
            </div>
            <Btn icon={Plus} onClick={openCreate}>{t('common.add')}</Btn>
          </>
        }
      />
      <div className="mac-kpi-grid mac-kpi-grid-4">
        <KpiCard title={t('nav.companies')} value={stats.total} icon={Building2} tone="violet" delta={`${stats.active} ${t('kpi.active')}`} deltaTone="muted" />
        <KpiCard title={t('pages.entreprisesEngaged')} value={stats.engaged} icon={Hammer} tone="teal" />
        <KpiCard title={t('pages.entreprisesFinished')} value={stats.finished} icon={CheckCircle2} tone="emerald" />
        <KpiCard title={t('pages.entreprisesOpen')} value={stats.open} icon={Hammer} tone="amber" />
      </div>
      <div className={`mac-filters-panel${showFilters ? ' mac-filters-panel-open' : ''}`}>
        <div className="mac-filters-row">
          <div className="mac-filters-toolbar">
            <MacSearch
              value={q}
              onChange={setQ}
              onSubmit={() => load()}
              placeholder={t('msg.searchCompanyRefCin')}
            />
            <MacSelect
              value={sort}
              onChange={(value) => { setSort(value); load({ sort: value }); }}
              options={sortOptions}
              className="w-44 shrink-0"
            />
            <Btn
              variant="secondary"
              className="!px-2 !py-2 shrink-0"
              title={order === 'asc' ? t('msg.ascending') : t('msg.descending')}
              onClick={() => {
                const next = order === 'asc' ? 'desc' : 'asc';
                setOrder(next);
                load({ order: next });
              }}
            >
              {order === 'asc' ? 'A→Z' : 'Z→A'}
            </Btn>
            <div className="relative shrink-0 z-50">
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
                  {statusFilters.map((item) => (
                    <button
                      key={item.id || 'all-status'}
                      type="button"
                      role="menuitem"
                      className={`mac-filter-menu-item${activeFilter === item.id ? ' mac-filter-menu-item-active' : ''}`}
                      onClick={() => { setActiveFilter(item.id); load({ active: item.id }); }}
                    >
                      <span>{item.label}</span>
                      {activeFilter === item.id && <Check size={13} strokeWidth={2.5} className="mac-filter-menu-check" />}
                    </button>
                  ))}
                  <div className="mac-filter-menu-sep" />
                  <p className="mac-filter-menu-section">{t('pages.entrepriseSubcontracts')}</p>
                  {engagedFilters.map((item) => (
                    <button
                      key={item.id || 'all-engaged'}
                      type="button"
                      role="menuitem"
                      className={`mac-filter-menu-item${engagedFilter === item.id ? ' mac-filter-menu-item-active' : ''}`}
                      onClick={() => { setEngagedFilter(item.id); load({ engaged: item.id }); }}
                    >
                      <span>{item.label}</span>
                      {engagedFilter === item.id && <Check size={13} strokeWidth={2.5} className="mac-filter-menu-check" />}
                    </button>
                  ))}
                  {hasActiveFilters && (
                    <>
                      <div className="mac-filter-menu-sep" />
                      <button
                        type="button"
                        className="mac-filter-menu-item mac-filter-menu-reset"
                        onClick={() => {
                          setActiveFilter('');
                          setEngagedFilter('');
                          load({ active: '', engaged: '' });
                          setShowFilters(false);
                        }}
                      >
                        {t('common.resetFilters')}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
            <Btn variant="secondary" onClick={() => load()}>{t('common.filter')}</Btn>
          </div>
        </div>
      </div>
      {loading ? (
        <p className="text-[12px] text-gic-muted">{t('common.loading')}</p>
      ) : items.length === 0 ? (
        <EmptyState title={t('pages.entreprisesEmpty')} action={<Btn icon={Plus} onClick={openCreate}>{t('common.add')}</Btn>} />
      ) : (
        <TableWrap mac>
          <thead>
            <tr>
              <Th mac>{t('columns.reference')}</Th>
              <Th mac>{t('columns.companyName')}</Th>
              <Th mac>{t('fields.phone')}</Th>
              <Th mac>{t('fields.email')}</Th>
              <Th mac>{t('pages.entrepriseSubcontracts')}</Th>
              <Th mac>{t('pages.entreprisesFinished')}</Th>
              <Th mac className="mac-th-actions" />
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <Td mac className="mac-table-ref">{item.reference}</Td>
                <Td mac className="font-medium">
                  <Link to={`/entreprises/${item.id}`} className="text-[#007aff] hover:underline">{item.companyName}</Link>
                </Td>
                <Td mac>{item.phone || '—'}</Td>
                <Td mac>{item.email || '—'}</Td>
                <Td mac>{item.engagements ?? 0}</Td>
                <Td mac>{item.finished ?? 0}</Td>
                <Td mac className="mac-td-actions">
                  <div className="mac-actions">
                    <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => {
                      setEditId(item.id);
                      setForm({
                        companyName: item.companyName,
                        phone: item.phone || '',
                        email: item.email || '',
                        address: item.address || '',
                        ice: item.ice || '',
                        bankName: item.bankName || '',
                        rib: clampRib(item.rib || ''),
                        remark: item.remark || '',
                      });
                      setOpen(true);
                    }} />
                    <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => remove(item.id)} />
                  </div>
                </Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
      <Modal
        open={open}
        title={editId ? t('pages.editEntreprise') : t('pages.newEntreprise')}
        onClose={() => setOpen(false)}
        footer={<><Btn variant="secondary" onClick={() => setOpen(false)}>{t('common.cancel')}</Btn><Btn form="entreprise-form" type="submit">{t('common.save')}</Btn></>}
      >
        <form id="entreprise-form" onSubmit={save} className="grid gap-3 sm:grid-cols-2">
          <Input className="sm:col-span-2" label={t('fields.companyRequired')} required value={form.companyName} onChange={(e) => setForm({ ...form, companyName: e.target.value })} />
          <PhoneField label={`${t('fields.phone')} *`} required value={form.phone} onChange={(phone) => setForm({ ...form, phone })} />
          <Input label={t('fields.email')} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <Input className="sm:col-span-2" label={t('fields.address')} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          <IceField label={editId ? t('fields.ice') : `${t('fields.ice')} *`} required={!editId} value={form.ice} onChange={(ice) => setForm({ ...form, ice })} />
          <BankField label={t('fields.bank')} value={form.bankName} onChange={(bankName) => setForm({ ...form, bankName })} />
          <RibField label={t('fields.rib')} value={form.rib} onChange={(rib) => setForm({ ...form, rib })} />
          <Textarea className="sm:col-span-2" label={t('fields.remark')} value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} />
        </form>
      </Modal>
      <Modal
        open={importOpen}
        title={t('actions.importEntreprises')}
        onClose={() => setImportOpen(false)}
        footer={<Btn form="entreprise-import-form" type="submit">{t('actions.import')}</Btn>}
      >
        <form id="entreprise-import-form" onSubmit={doImport} className="space-y-3">
          <div className="flex gap-2">
            <Btn type="button" variant={importMode === 'csv' ? 'primary' : 'secondary'} onClick={() => setImportMode('csv')}>{t('common.csv')}</Btn>
            <Btn type="button" variant={importMode === 'xlsx' ? 'primary' : 'secondary'} onClick={() => setImportMode('xlsx')}>{t('common.excel')}</Btn>
          </div>
          {importMode === 'csv' ? (
            <>
              <p className="text-[11px] text-gic-muted">{t('msg.importFormatEntreprise')}</p>
              <textarea data-keep-case className="w-full h-32 rounded-xl border border-gic-border p-3 text-[12px]" value={importCsv} onChange={(e) => setImportCsv(e.target.value)} placeholder="Atlas BTP;0612345678;contact@atlas.ma;Casablanca;000000000000000" />
            </>
          ) : (
            <>
              <p className="text-[11px] text-gic-muted">{t('msg.importColumnsEntreprise')}</p>
              <input type="file" accept=".xlsx,.xls" className="text-[12px]" onChange={(e) => setImportFile(e.target.files?.[0] || null)} />
            </>
          )}
          {importResult && <p className="text-[11px] text-gic-ink">{importResult}</p>}
        </form>
      </Modal>
    </div>
  );
}
