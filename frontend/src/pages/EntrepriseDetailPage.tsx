import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Building2, FileText, Hash, History, Mail, MapPin, Pencil, Phone, Printer, Trash2, Wallet } from 'lucide-react';
import { api, formatDateTime, formatMad } from '../lib/api';
import { BankAccountField } from '../components/BankAccountField';
import { printRows } from '../lib/listPrint';
import { appAlert, appConfirm } from '../lib/dialog';
import {
  Btn, Card, Input, KpiCard, MacActionBtn, Modal, PageBackLink, Select, TableWrap, Td, Textarea, Th,
} from '../components/ui';
import DetailSectionNav, { DetailShell } from '../components/DetailSectionNav';
import { EntityDocChecklist } from '../components/EntityDocChecklist';
import { PrintHistory, isPrintLog } from '../components/PrintHistory';
import {
  isStOpen, stScopeLine, SubcontractContractView, SubcontractPaymentsTable,
  type StFollow, type Subcontractor,
} from '../components/ChantierExtraPanels';
import { useI18n } from '../i18n/I18nContext';
import { BankField } from '../components/BankField';
import { IceField } from '../components/IceField';
import { PhoneField } from '../components/PhoneField';
import { RibField } from '../components/RibField';
import { clampRib } from '../lib/rib';

type EntrepriseDetail = {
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
  subcontractors?: Subcontractor[];
  totals?: { count: number; amount: number; paid: number; remaining: number; sites?: number };
};

const emptyForm = () => ({ companyName: '', phone: '', email: '', address: '', ice: '', bankName: '', rib: '', remark: '' });

type HistoryRow = {
  id: string;
  action: string;
  details?: string | null;
  createdAt: string;
  user?: { firstName?: string; lastName?: string } | null;
};

export default function EntrepriseDetailPage() {
  const { t } = useI18n();
  const { id } = useParams();
  const navigate = useNavigate();
  const [item, setItem] = useState<EntrepriseDetail | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'contrats' | 'paiements' | 'infos' | 'documents' | 'historique'>('contrats');
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [docCount, setDocCount] = useState(0);
  const [editOpen, setEditOpen] = useState(false);
  const [form, setForm] = useState(emptyForm());
  const [detail, setDetail] = useState<Subcontractor | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [payBusy, setPayBusy] = useState(false);
  const [payForm, setPayForm] = useState({
    subId: '',
    amount: '',
    date: '',
    kind: 'avance',
    paymentMode: 'especes',
    reference: '',
    cashAccountId: '',
    phaseLabel: '',
  });

  function load() {
    if (!id) return;
    setError('');
    api<EntrepriseDetail>(`/entreprises/${id}`)
      .then((next) => {
        setItem(next);
        setDetail((current) => {
          if (!current) return null;
          return (next.subcontractors || []).find((row) => row.id === current.id) || current;
        });
      })
      .catch((err) => setError(err instanceof Error ? err.message : t('common.error')));
  }

  function loadHistory() {
    if (!id) return;
    api<HistoryRow[]>(`/entreprises/${id}/history`).then(setHistory).catch(() => setHistory([]));
  }

  function loadDocCount() {
    if (!id) return;
    api<{ items?: { id: string }[] } | { id: string }[]>(`/documents?entityType=entreprise&entityId=${encodeURIComponent(id)}&limit=100`)
      .then((value) => setDocCount(Array.isArray(value) ? value.length : (value.items || []).length))
      .catch(() => setDocCount(0));
  }

  useEffect(() => {
    setItem(null);
    setDetail(null);
    setHistory([]);
    setDocCount(0);
    load();
    loadDocCount();
  }, [id]);

  useEffect(() => {
    if (tab === 'historique') loadHistory();
    if (tab === 'documents') loadDocCount();
  }, [tab, id]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!id) return;
    try {
      await api(`/entreprises/${id}`, { method: 'PUT', body: JSON.stringify(form) });
      setEditOpen(false);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function remove() {
    if (!id || !await appConfirm(t('msg.confirmDelete'))) return;
    try {
      await api(`/entreprises/${id}`, { method: 'DELETE' });
      navigate('/entreprises');
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function setFollowProgress(follow: StFollow, percent: number) {
    if (!detail?.chantierId && !detail?.chantier?.id) return;
    const chantierId = detail.chantierId || detail.chantier?.id;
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
      setDetail({ ...updated, chantierId, chantier: detail.chantier });
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function addPayment(payload: { amount: number; kind: string; paymentMode: string; reference: string; cashAccountId: string; phaseLabel: string | null }) {
    if (!detail) return;
    const chantierId = detail.chantierId || detail.chantier?.id;
    if (!chantierId) return;
    try {
      const updated = await api<Subcontractor>(`/chantiers/${chantierId}/subcontractors/${detail.id}/payments`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setDetail({ ...updated, chantierId, chantier: detail.chantier });
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function resteOf(sub: Subcontractor) {
    return Math.round(Math.max(0, Number(sub.amount || 0) - Number(sub.paidAmount || 0)) * 100) / 100;
  }

  function openCompanyPayment() {
    const list = item?.subcontractors || [];
    const first = list.find((row) => resteOf(row) > 0) || list[0];
    setPayForm({
      subId: first?.id || '',
      amount: '',
      date: '',
      kind: 'avance',
      paymentMode: 'especes',
      reference: '',
      cashAccountId: '',
      phaseLabel: first?.follows?.[0]?.label || first?.phaseLabel || '',
    });
    setPayOpen(true);
  }

  function pickContract(subId: string) {
    const sub = (item?.subcontractors || []).find((row) => row.id === subId);
    setPayForm((current) => ({
      ...current,
      subId,
      phaseLabel: sub?.follows?.[0]?.label || sub?.phaseLabel || '',
      amount: current.kind === 'solde' && sub ? String(resteOf(sub) || '') : current.amount,
    }));
  }

  async function submitCompanyPayment(e: React.FormEvent) {
    e.preventDefault();
    const sub = (item?.subcontractors || []).find((row) => row.id === payForm.subId);
    const chantierId = sub?.chantierId || sub?.chantier?.id;
    const amount = payForm.kind === 'solde' && sub ? resteOf(sub) : Number(payForm.amount);
    if (!sub || !chantierId || !(amount > 0) || !payForm.date || !payForm.cashAccountId) return;
    setPayBusy(true);
    try {
      await api(`/chantiers/${chantierId}/subcontractors/${sub.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amount,
          date: payForm.date,
          kind: payForm.kind,
          paymentMode: payForm.paymentMode,
          reference: payForm.reference.trim(),
          cashAccountId: payForm.cashAccountId,
          phaseLabel: payForm.phaseLabel || null,
        }),
      });
      setPayOpen(false);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setPayBusy(false);
    }
  }

  const sites = useMemo(() => {
    const rows = item?.subcontractors || [];
    const map = new Map<string, { chantierId: string; name: string; items: Subcontractor[] }>();
    for (const row of rows) {
      const chantierId = row.chantierId || row.chantier?.id || '';
      const group = map.get(chantierId) || {
        chantierId,
        name: row.chantier?.name || chantierId,
        items: [],
      };
      group.items.push({ ...row, chantierId });
      map.set(chantierId, group);
    }
    return [...map.values()];
  }, [item]);

  if (error && !item) {
    return (
      <Card className="border-gic-coral/40">
        <p className="text-[12px] text-gic-coral">{error}</p>
        <PageBackLink fallbackTo="/entreprises" className="mt-2" />
      </Card>
    );
  }

  if (!item) {
    return <p className="p-6 text-[12px] text-gic-muted">{t('common.loading')}</p>;
  }

  const rows = item.subcontractors || [];
  const payRows = rows.flatMap((sub) => (sub.payments || []).map((pay) => ({
    ...pay,
    chantierId: sub.chantierId || sub.chantier?.id || '',
    subcontractorId: sub.id,
    chantierName: sub.chantier?.name,
    contractLabel: stScopeLine(sub, t('msg.wholeSite'), t('detail.subcontractWhole')),
  })));
  const payCount = payRows.length;
  const totals = item.totals || {
    count: rows.length,
    amount: 0,
    paid: 0,
    remaining: 0,
    sites: sites.length,
  };

  return (
    <div className="space-y-0">
      <div className="mac-detail-hero">
        <PageBackLink fallbackTo="/entreprises" />
        <div className="mac-detail-hero-main">
          <div className="mac-detail-photo">
            <div className="mac-detail-photo-fallback text-[#007aff]">
              <Building2 size={28} strokeWidth={1.5} />
            </div>
          </div>
          <div className="min-w-0">
            <p className="mac-detail-eyebrow">{t('detail.entreprise360')}</p>
            <h1 className="mac-detail-name truncate">{item.companyName}</h1>
            <p className="mac-detail-meta">
              {item.reference}
              {item.ice ? ` · ICE ${item.ice}` : ''}
              {!item.isActive ? t('msg.inactiveSuffix') : ''}
            </p>
            <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-gic-muted">
              {item.phone && (
                <a href={`tel:${item.phone}`} className="flex items-center gap-1 hover:text-[#007aff]">
                  <Phone size={12} /> {item.phone}
                </a>
              )}
              {item.email && (
                <a href={`mailto:${item.email}`} className="flex items-center gap-1 hover:text-[#007aff]">
                  <Mail size={12} /> {item.email}
                </a>
              )}
              {item.address && (
                <span className="flex items-center gap-1">
                  <MapPin size={12} /> {item.address}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="mac-page-actions">
          <div className="mac-action-group ml-0.5">
            <MacActionBtn
              icon={Printer}
              tone="gray"
              title={t('common.print')}
              onClick={() => printRows<Subcontractor>({
                title: item.companyName,
                subtitle: item.reference,
                filters: [
                  [t('fields.phone'), item.phone],
                  [t('fields.email'), item.email],
                  [t('fields.ice'), item.ice],
                  [t('fields.address'), item.address],
                ],
                columns: [
                  { label: t('fields.chantier'), value: (row) => row.chantier?.name },
                  { label: t('detail.stDetail'), value: (row) => stScopeLine(row, t('msg.wholeSite'), t('detail.subcontractWhole')) },
                  { label: t('fields.amount'), value: (row) => formatMad(row.amount || 0), align: 'right' },
                  { label: t('siteOps.paid'), value: (row) => formatMad(row.paidAmount || 0), align: 'right' },
                  { label: t('siteOps.moneyLeft'), value: (row) => formatMad(Math.max(0, Number(row.amount || 0) - Number(row.paidAmount || 0))), align: 'right' },
                  { label: t('columns.status'), value: (row) => (isStOpen(row) ? t('detail.stOpen') : t('detail.stDone')) },
                ],
                rows,
              })}
            />
            <MacActionBtn
              icon={Pencil}
              tone="orange"
              title={t('common.edit')}
              onClick={() => {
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
                setEditOpen(true);
              }}
            />
            <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={remove} />
          </div>
        </div>
      </div>

      {!detail && (
      <div className="mac-kpi-grid mac-kpi-grid-4 mb-4">
        <KpiCard title={t('pages.entrepriseSites')} value={String(totals.sites ?? sites.length)} icon={Building2} tone="teal" compact />
        <KpiCard title={t('pages.entrepriseSubcontracts')} value={String(totals.count)} icon={Building2} tone="violet" compact />
        <KpiCard title={t('siteOps.paid')} value={formatMad(totals.paid)} icon={Wallet} tone="emerald" compact />
        <KpiCard title={t('siteOps.moneyLeft')} value={formatMad(totals.remaining)} icon={Wallet} tone="coral" compact />
      </div>
      )}

      <DetailShell
        nav={
          <DetailSectionNav
            active={tab}
            onChange={(next) => setTab(next as 'contrats' | 'paiements' | 'infos' | 'documents' | 'historique')}
            ariaLabel={t('detail.sectionsEntrepriseAria')}
            items={[
              { id: 'contrats', label: t('pages.entrepriseSubcontracts'), icon: Building2, badge: totals.count },
              { id: 'paiements', label: t('detail.paymentsTitle'), icon: Wallet, badge: payCount },
              { id: 'infos', label: t('tabs.informations'), icon: Hash },
              { id: 'documents', label: t('tabs.documents'), icon: FileText, badge: docCount },
              { id: 'historique', label: t('tabs.history'), icon: History },
            ]}
          />
        }
      >
        {tab === 'paiements' && (
          <SubcontractPaymentsTable
            rows={payRows}
            showContract
            onChanged={() => load()}
            onAdd={rows.length ? openCompanyPayment : undefined}
          />
        )}

        {tab === 'infos' && (
          <div className="mac-section-card grid gap-4 text-[12px] sm:grid-cols-2">
            <div><p className="text-gic-muted">{t('columns.reference')}</p><p className="font-medium">{item.reference}</p></div>
            <div><p className="text-gic-muted">{t('fields.companyName')}</p><p className="font-medium">{item.companyName}</p></div>
            <div><p className="text-gic-muted">{t('fields.ice')}</p><p className="font-medium">{item.ice || '—'}</p></div>
            <div><p className="text-gic-muted">{t('fields.bank')}</p><p className="font-medium">{item.bankName || '—'}</p></div>
            <div><p className="text-gic-muted">{t('fields.rib')}</p><p className="font-medium">{item.rib || '—'}</p></div>
            <div><p className="text-gic-muted">{t('fields.phone')}</p><p className="font-medium">{item.phone || '—'}</p></div>
            <div><p className="text-gic-muted">{t('fields.email')}</p><p className="font-medium">{item.email || '—'}</p></div>
            <div className="sm:col-span-2"><p className="text-gic-muted">{t('fields.address')}</p><p className="font-medium">{item.address || '—'}</p></div>
            <div className="sm:col-span-2"><p className="text-gic-muted">{t('fields.remark')}</p><p className="font-medium">{item.remark || '—'}</p></div>
          </div>
        )}

        {tab === 'documents' && id && (
          <EntityDocChecklist
            entityType="entreprise"
            entityId={id}
            onChanged={loadDocCount}
          />
        )}

        {tab === 'historique' && (
          <>
            <PrintHistory rows={history} entity="Entreprise" entityId={id} onRefresh={loadHistory} />
            {history.filter((row) => !isPrintLog(row)).length === 0 ? (
              <p className="text-[12px] text-gic-muted py-6 text-center">{t('msg.emptyHistory')}</p>
            ) : (
              <div className="mac-section-card !p-0 overflow-hidden">
                {history.filter((row) => !isPrintLog(row)).map((row) => (
                  <div key={row.id} className="mac-row">
                    <div className="min-w-0">
                      <p className="mac-row-title capitalize">{row.action}</p>
                      {row.details && <p className="mac-row-subtitle">{row.details}</p>}
                    </div>
                    <div className="mac-row-meta shrink-0 text-right">
                      <p className="mac-row-meta-value">{formatDateTime(row.createdAt)}</p>
                      <p className="mac-row-subtitle !mt-0">{row.user ? `${row.user.firstName || ''} ${row.user.lastName || ''}`.trim() : t('common.system')}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {tab === 'contrats' && (
          <div className="space-y-3">
            {detail ? (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <Btn variant="secondary" onClick={() => setDetail(null)}>{t('detail.stBackToList')}</Btn>
                  {(detail.chantierId || detail.chantier?.id) && (
                    <Link
                      to={`/chantiers/${detail.chantierId || detail.chantier?.id}?tab=subcontractors`}
                      className="text-[12px] font-medium text-[#007aff] hover:underline"
                    >
                      {t('detail.stOpenSite')}
                    </Link>
                  )}
                </div>
                <div className="mac-section-card">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-[16px] font-semibold">{detail.companyName}</p>
                      <p className="text-[12px] text-gic-muted">
                        {detail.chantier?.name || '—'} · {stScopeLine(detail, t('msg.wholeSite'), t('detail.subcontractWhole'))}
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
                <SubcontractContractView
                  item={detail}
                  onSetProgress={setFollowProgress}
                  onAddPayment={addPayment}
                  onPaymentsChanged={(next) => {
                    const chantierId = detail.chantierId || detail.chantier?.id;
                    setDetail({ ...next, chantierId, chantier: detail.chantier });
                    load();
                  }}
                />
              </>
            ) : rows.length === 0 ? (
              <div className="mac-section-card py-10 text-center text-[12px] text-gic-muted">
                {t('msg.emptySubcontractors')}
              </div>
            ) : sites.map((site) => {
              const amount = site.items.reduce((s, i) => s + Number(i.amount || 0), 0);
              const paid = site.items.reduce((s, i) => s + Number(i.paidAmount || 0), 0);
              return (
                <div key={site.chantierId} className="mac-section-card !p-0 overflow-hidden">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-black/[0.06] px-4 py-3">
                    <Link to={`/chantiers/${site.chantierId}?tab=subcontractors`} className="text-[14px] font-semibold text-[#007aff] hover:underline">
                      {site.name}
                    </Link>
                    <div className="flex gap-1.5 text-[11px]">
                      <span className="mac-chip mac-chip-gray">{formatMad(amount)}</span>
                      <span className="mac-chip mac-chip-emerald">{formatMad(paid)}</span>
                    </div>
                  </div>
                  <TableWrap mac>
                    <thead>
                      <tr>
                        <Th mac>{t('detail.stContract')}</Th>
                        <Th mac>{t('fields.amount')}</Th>
                        <Th mac>{t('siteOps.progress')}</Th>
                        <Th mac>{t('siteOps.paid')}</Th>
                        <Th mac>{t('fields.status')}</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {site.items.map((row) => (
                        <tr key={row.id} className="cursor-pointer" onClick={() => setDetail(row)}>
                          <Td mac>
                            <span className="font-medium">{row.corpsEtat || row.phaseLabel || t('detail.stContract')}</span>
                            <span className="block text-[10px] text-gic-muted">
                              {stScopeLine(row, t('msg.wholeSite'), t('detail.subcontractWhole'))}
                            </span>
                          </Td>
                          <Td mac>{row.amount != null ? formatMad(row.amount) : '—'}</Td>
                          <Td mac>{Math.round(Number(row.progressPct || 0))} %</Td>
                          <Td mac>{formatMad(row.paidAmount || 0)}</Td>
                          <Td mac>
                            <span className={`mac-chip ${isStOpen(row) ? 'mac-chip-orange' : 'mac-chip-green'}`}>
                              {isStOpen(row) ? t('detail.stOpen') : t('detail.stDone')}
                            </span>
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
      </DetailShell>

      <Modal
        open={editOpen}
        title={t('pages.editEntreprise')}
        onClose={() => setEditOpen(false)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setEditOpen(false)}>{t('common.cancel')}</Btn>
            <Btn form="ent-edit-form" type="submit">{t('common.save')}</Btn>
          </>
        }
      >
        <form id="ent-edit-form" onSubmit={save} className="grid gap-3">
          <Input label={t('fields.companyRequired')} required value={form.companyName} onChange={(e) => setForm({ ...form, companyName: e.target.value })} />
          <PhoneField label={`${t('fields.phone')} *`} required value={form.phone} onChange={(phone) => setForm({ ...form, phone })} />
          <Input label={t('fields.email')} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <IceField label={t('fields.ice')} required={false} value={form.ice} onChange={(ice) => setForm({ ...form, ice })} />
          <BankField label={t('fields.bank')} value={form.bankName} onChange={(bankName) => setForm({ ...form, bankName })} />
          <RibField label={t('fields.rib')} value={form.rib} onChange={(rib) => setForm({ ...form, rib })} />
          <Input label={t('fields.address')} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
          <Textarea label={t('fields.remark')} value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} />
        </form>
      </Modal>

      <Modal
        open={payOpen}
        title={t('detail.stAddPayment')}
        onClose={() => { if (!payBusy) setPayOpen(false); }}
        footer={(
          <>
            <Btn variant="secondary" onClick={() => setPayOpen(false)} disabled={payBusy}>{t('common.cancel')}</Btn>
            <Btn form="ent-pay-form" type="submit" disabled={payBusy || !payForm.cashAccountId || !payForm.date}>{t('detail.stAddPayment')}</Btn>
          </>
        )}
      >
        {(() => {
          const paySub = (item.subcontractors || []).find((row) => row.id === payForm.subId) || null;
          const payReste = paySub ? resteOf(paySub) : 0;
          const payPhases = (paySub?.follows || []).map((row) => row.label).filter(Boolean);
          return (
            <form id="ent-pay-form" onSubmit={submitCompanyPayment} className="grid gap-3 sm:grid-cols-2">
              <p className="sm:col-span-2 text-[12px] text-gic-muted">{t('detail.stPayHint')}</p>
              <div className="sm:col-span-2">
                <Select
                  label={`${t('detail.stPayContract')} *`}
                  required
                  value={payForm.subId}
                  onChange={(e) => pickContract(e.target.value)}
                >
                  <option value="">{t('detail.stNone')}</option>
                  {(item.subcontractors || []).map((row) => (
                    <option key={row.id} value={row.id}>
                      {(row.chantier?.name || '—')} — {stScopeLine(row, t('msg.wholeSite'), t('detail.subcontractWhole'))}
                    </option>
                  ))}
                </Select>
                {paySub && (
                  <p className="mt-1 text-[11px] text-gic-muted">{t('detail.stAmountDue')} · {formatMad(payReste)}</p>
                )}
              </div>
              <BankAccountField value={payForm.cashAccountId} onChange={(cashAccountId) => setPayForm({ ...payForm, cashAccountId })} />
              <Input
                label={`${t('fields.amount')} *`}
                type="number"
                min="0.01"
                step="0.01"
                max={payReste > 0 ? payReste : undefined}
                required
                readOnly={payForm.kind === 'solde'}
                value={payForm.kind === 'solde' ? String(payReste || '') : payForm.amount}
                onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })}
              />
              <Input
                label={`${t('fields.paymentDate')} *`}
                type="date"
                required
                value={payForm.date}
                onChange={(e) => setPayForm({ ...payForm, date: e.target.value })}
              />
              <Select label={t('fields.mode')} value={payForm.paymentMode} onChange={(e) => setPayForm({ ...payForm, paymentMode: e.target.value })}>
                <option value="especes">{t('fields.modeCash')}</option>
                <option value="virement">{t('fields.modeTransfer')}</option>
                <option value="cheque">{t('fields.modeCheck')}</option>
                <option value="versement">{t('fields.modeVersement')}</option>
                <option value="carte">{t('fields.modeCard')}</option>
              </Select>
              <Select
                label={t('detail.stPayKind')}
                value={payForm.kind}
                onChange={(e) => {
                  const kind = e.target.value;
                  setPayForm({
                    ...payForm,
                    kind,
                    amount: kind === 'solde' ? String(payReste || '') : (payForm.kind === 'solde' ? '' : payForm.amount),
                  });
                }}
              >
                <option value="avance">{t('columns.advance')}</option>
                <option value="situation">{t('detail.stKindSituation')}</option>
                <option value="solde">{t('detail.stKindTotal')}</option>
              </Select>
              {payPhases.length > 1 && (
                <Select label={t('detail.stPhaseOn')} value={payForm.phaseLabel} onChange={(e) => setPayForm({ ...payForm, phaseLabel: e.target.value })}>
                  {payPhases.map((label) => <option key={label} value={label}>{label}</option>)}
                </Select>
              )}
              <Input label={t('fields.operationNo')} value={payForm.reference} onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })} />
            </form>
          );
        })()}
      </Modal>
    </div>
  );
}
