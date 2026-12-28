import { PrintChoiceModal } from '../components/PrintChoiceModal';
import { printFieldGrid, printTable, type PrintSection } from '../lib/printBlocks';
import { printStandardTable } from '../lib/standardPrint';
import { alertCinDuplicate, appAlert } from '../lib/dialog';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Pencil, Trash2, Printer, Clock, Wallet, Mail, Phone, Calendar, MapPin, Hash, FileText, User, BadgeCheck, Info as InfoIcon, History, MessageCircle, Truck, Banknote } from 'lucide-react';
import { api, formatDate, formatDateTime, formatMad, openPrintUrl, uploadForm } from '../lib/api';
import { PrintHistory, isPrintLog } from '../components/PrintHistory';
import { Btn, Card, KpiCard, MacActionBtn, MacDateInput, Modal, StatusPill, TableWrap, Td, Th, PageBackLink } from '../components/ui';
import DetailSectionNav, { DetailShell } from '../components/DetailSectionNav';
import { useI18n } from '../i18n/I18nContext';import { EntityDocChecklist } from '../components/EntityDocChecklist';


import { WorkforceFormFields, emptyWorkforceForm, workforceToForm, type WorkforceFormData } from '../components/WorkforceFormFields';
import { uploadEntityPhoto } from '../components/FormPhotoField';
import MacProfilePhoto from '../components/MacProfilePhoto';
import ConversationsPanel from '../components/ConversationsPanel';
import DriverVehiclePanel from '../components/DriverVehiclePanel';
import WorkforcePaymentsPanel from '../components/WorkforcePaymentsPanel';
import {
  CHAUFFEUR_CATEGORY,
  workforceListPath,
  workforceDetailPathForCategory,
  type WorkforceScope,
} from '../lib/workforceScope';

type Tab = 'infos' | 'vehicules' | 'pointages' | 'salaire' | 'paiements' | 'documents' | 'echanges' | 'historique';

type WorkforceDocBundle = {
  uploaded: Array<{ id: string; name: string; category?: string | null; path: string; createdAt: string }>;
  generated: Array<{ id: string; docType: string; reference?: string | null; createdAt: string; data?: string | null }>;
};

const DOC_TYPE_KEYS: Record<string, string> = {
  attestation: 'msg.workAttestation',
  fiche_paie: 'msg.paySlip',
};

function defaultPeriodFrom() {
  const d = new Date();
  d.setDate(1);
  return d.toISOString().slice(0, 10);
}

export default function WorkforceDetailPage({ mode = 'main_oeuvre' }: { mode?: WorkforceScope }) {
  const { t } = useI18n();
  const isChauffeur = mode === 'chauffeur';
  const listPath = workforceListPath(mode);
  const { id } = useParams();
  const navigate = useNavigate();
  const [worker, setWorker] = useState<any>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [docBundle, setDocBundle] = useState<WorkforceDocBundle>({ uploaded: [], generated: [] });
  const [docReload] = useState(0);
  const [salary, setSalary] = useState<any>(null);
  const [pointages, setPointages] = useState<any[]>([]);
  const [pointageFrom, setPointageFrom] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d.toISOString().slice(0, 10);
  });
  const [pointageTo, setPointageTo] = useState(new Date().toISOString().slice(0, 10));
  const [pointageLoading, setPointageLoading] = useState(false);
  const [paymentCount, setPaymentCount] = useState(0);
  const [paymentsPrint, setPaymentsPrint] = useState<Array<{ kind: string; amount: number; date?: string | null; mode?: string | null; remark?: string | null }>>([]);
  const [docPeriodFrom, setDocPeriodFrom] = useState(defaultPeriodFrom);
  const [docPeriodTo, setDocPeriodTo] = useState(new Date().toISOString().slice(0, 10));
  const [tab, setTab] = useState<Tab>('infos');
  const [printOpen, setPrintOpen] = useState(false);
  const [error, setError] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteMotif, setDeleteMotif] = useState('');
  const [form, setForm] = useState<WorkforceFormData>(emptyWorkforceForm());

  function load() {
    if (!id) return;
    setError('');
    api(`/chantiers/workforce/${id}`).then(setWorker).catch((err) => setError(err instanceof Error ? err.message : t('common.error')));
  }

  function loadHistory() {
    if (!id) return;
    api(`/chantiers/workforce/${id}/history`).then(setHistory).catch(() => setHistory([]));
  }

  function loadDocuments() {
    if (!id) return;
    api<WorkforceDocBundle>(`/chantiers/workforce/${id}/documents`)
      .then(setDocBundle)
      .catch(() => setDocBundle({ uploaded: [], generated: [] }));
  }

  function loadPointages() {
    if (!id) return;
    setPointageLoading(true);
    const qs = new URLSearchParams({
      workforceId: id,
      dateFrom: pointageFrom,
      dateTo: pointageTo,
      limit: '100',
      order: 'desc',
    });
    api<{ items: any[] }>(`/chantiers/pointage?${qs}`)
      .then((res) => setPointages(res.items))
      .catch(() => setPointages([]))
      .finally(() => setPointageLoading(false));
  }

  function loadSalary() {
    if (!id) return;
    api(`/chantiers/pointage/salary-summary?workforceId=${id}`).then(setSalary).catch(() => setSalary(null));
  }

  function loadPayments() {
    if (!id) return;
    api<{
      items: Array<{ amount: number; paidAt?: string | null; paymentMode?: string | null; remark?: string | null }>;
      advances?: Array<{ amount: number; date?: string | null; chantierName?: string | null; remark?: string | null }>;
    }>(`/chantiers/salaries/${id}/payments?all=1`)
      .then((res) => {
        const items = [
          ...(res.items || []).map((payment) => ({
            kind: t('siteOps.payEventPayment'),
            amount: payment.amount,
            date: payment.paidAt,
            mode: payment.paymentMode,
            remark: payment.remark,
          })),
          ...(res.advances || []).map((advance) => ({
            kind: t('siteOps.payEventAdvance'),
            amount: advance.amount,
            date: advance.date,
            mode: advance.chantierName,
            remark: advance.remark,
          })),
        ].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
        setPaymentsPrint(items);
        setPaymentCount(items.length);
      })
      .catch(() => {
        setPaymentsPrint([]);
        setPaymentCount(0);
      });
  }

  useEffect(() => {
    load();
    loadDocuments();
    loadPayments();
  }, [id]);

  useEffect(() => {
    if (tab === 'historique') loadHistory();
    if (tab === 'salaire') loadSalary();
    if (tab === 'documents') loadDocuments();
    if (tab === 'pointages') loadPointages();
  }, [tab, id, pointageFrom, pointageTo]);

  useEffect(() => {
    if (!worker || !id) return;
    const workerIsChauffeur = worker.category === CHAUFFEUR_CATEGORY;
    if (isChauffeur && !workerIsChauffeur) {
      navigate(workforceDetailPathForCategory(worker.category, id), { replace: true });
    } else if (!isChauffeur && workerIsChauffeur) {
      navigate(workforceDetailPathForCategory(worker.category, id), { replace: true });
    }
  }, [worker, id, isChauffeur, navigate]);

  function openEdit() {
    if (!worker) return;
    setForm(workforceToForm(worker));
    setEditOpen(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api(`/chantiers/workforce/${id}`, {
        method: 'PUT',
        body: JSON.stringify({
          firstName: form.firstName,
          lastName: form.lastName,
          cin: form.cin || null,
          birthDate: form.birthDate || null,
          address: form.address || null,
          phone1: form.phone1 || null,
          phone2: form.phone2 || null,
          email: form.email || null,
          category: isChauffeur ? CHAUFFEUR_CATEGORY : (form.category || null),
          groupe: form.groupe || null,
          workPassport: form.workPassport || null,
          hireDate: form.hireDate || null,
          contractType: form.contractType || null,
          salaryPeriod: form.salaryPeriod || 'jour',
          cnssNumber: form.cnssNumber || null,
          dailySalary: form.dailySalary || 0,
          monthlySalary: form.monthlySalary || 0,
          bankName: form.bankName || null,
          rib: form.rib || null,
          declared: form.declared === 'true',
          isActive: form.isActive === 'true',
        }),
      });
      await uploadEntityPhoto(`/chantiers/workforce/${id}/photo`, form.photoFile);
      setEditOpen(false);
      load();
    } catch (err) {
      if (!(await alertCinDuplicate(err))) {
        await appAlert(err instanceof Error ? err.message : t('common.error'));
      }
    }
  }

  async function confirmDelete() {
    if (!deleteMotif.trim()) return;
    try {
      await api(`/chantiers/workforce/${id}`, { method: 'DELETE', body: JSON.stringify({ motif: deleteMotif }) });
      navigate(listPath);
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function onPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !id) return;
    try {
      const fd = new FormData();
      fd.append('file', file);
      await uploadForm(`/chantiers/workforce/${id}/photo`, fd);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('msg.uploadError'));
    } finally {
      e.target.value = '';
    }
  }


  function openPrint() {
    if (!worker) return;
    loadPointages();
    loadHistory();
    loadSalary();
    loadDocuments();
    loadPayments();
    setPrintOpen(true);
  }

  function printAffectation() {
    if (!worker) return;
    const rows = (worker.assignments || []).map((a: { tranche?: string | null; functionRole?: string | null; chantier?: { name: string } }) => [
      a.chantier?.name || '—',
      a.tranche || t('siteOps.currentPlace'),
      a.functionRole || worker.category || '—',
    ]);
    printStandardTable(
      t('siteOps.bonAffectation'),
      `${worker.firstName} ${worker.lastName} · ${worker.cin || worker.reference || ''}`,
      [t('fields.chantier'), t('fields.tranche'), t('fields.function')],
      rows,
      id ? [{ entity: 'Workforce', id }] : undefined,
    );
  }

  function printTransfert() {
    if (!worker) return;
    const rows = (worker.assignments || []).map((a: { tranche?: string | null; chantier?: { name: string } }) => [
      a.chantier?.name || '—',
      a.tranche || '—',
      '',
      '',
    ]);
    printStandardTable(
      t('siteOps.bonTransfert'),
      `${worker.firstName} ${worker.lastName}`,
      [t('siteOps.currentPlace'), t('fields.tranche'), t('siteOps.destination'), t('fields.date')],
      rows,
      id ? [{ entity: 'Workforce', id }] : undefined,
    );
  }

  if (!worker && !error) return <p className="text-[12px] text-gic-muted p-6">{t('common.loading')}</p>;

  if (error && !worker) {
    return (
      <Card className="border-gic-coral/40">
        <p className="text-[12px] text-gic-coral">{error}</p>
        <PageBackLink fallbackTo={listPath} className="mt-2" />
      </Card>
    );
  }

  const pointageCount = worker._count?.pointages ?? worker.pointages?.length ?? 0;
  const vehicleAssignmentCount = worker.vehicleAssignments?.length ?? 0;
  const currentVehicle = (worker.vehicleAssignments || []).find((a: { endDate?: string | null }) => !a.endDate)?.engin;
  const docCount = docBundle.uploaded.length + docBundle.generated.length;

  function printFichePaie() {
    if (!id) return;
    const qs = new URLSearchParams({ dateFrom: docPeriodFrom, dateTo: docPeriodTo });
    openPrintUrl(`/chantiers/workforce/${id}/print/fiche_paie?${qs}`, { title: 'Fiche de paie', targets: [{ entity: 'Workforce', id }] });
    setTimeout(loadDocuments, 500);
  }

  function openGeneratedDoc(d: WorkforceDocBundle['generated'][0]) {
    if (!id) return;
    let qs = '';
    if (d.docType === 'fiche_paie' && d.data) {
      try {
        const parsed = JSON.parse(d.data);
        const p = new URLSearchParams();
        if (parsed.dateFrom) p.set('dateFrom', parsed.dateFrom);
        if (parsed.dateTo) p.set('dateTo', parsed.dateTo);
        if (p.toString()) qs = `?${p}`;
      } catch {
        /* ignore */
      }
    }
    openPrintUrl(`/chantiers/workforce/${id}/print/${d.docType}${qs}`, { title: d.docType, targets: [{ entity: 'Workforce', id }] });
  }

  return (
    <div className="space-y-0">
      <div className="mac-detail-hero">
        <PageBackLink fallbackTo={listPath} />
        <div className="mac-detail-hero-main">
          <MacProfilePhoto
            photo={worker.photo}
            firstName={worker.firstName}
            lastName={worker.lastName}
            editable
            onFileChange={onPhoto}
          />
          <div className="min-w-0">
            <p className="mac-detail-eyebrow">{t('detail.workforce360')}</p>
            <h1 className="mac-detail-name truncate">{worker.firstName} {worker.lastName}</h1>
            <p className="mac-detail-meta">
              {worker.reference || '—'}
              {' · '}{worker.category || (isChauffeur ? t('msg.driverCategory') : t('msg.workerCategory'))}
              {worker.groupe ? ` · ${worker.groupe}` : ''}
              {!worker.isActive && t('msg.inactiveSuffix')}
              {worker.declared && t('msg.cnssDeclaredMeta')}
              {t('msg.sinceDate', { date: formatDate(worker.createdAt) })}
            </p>
            <div className="flex flex-wrap gap-3 mt-2 text-[11px] text-gic-muted">
              {worker.phone1 && (
                <a href={`tel:${worker.phone1}`} className="flex items-center gap-1 hover:text-[#007aff]">
                  <Phone size={12} /> {worker.phone1}
                </a>
              )}
              {worker.email && (
                <a href={`mailto:${worker.email}`} className="flex items-center gap-1 hover:text-[#007aff]">
                  <Mail size={12} /> {worker.email}
                </a>
              )}
              {worker.cin && (
                <span className="flex items-center gap-1">
                  <Hash size={12} /> {worker.cin}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="mac-page-actions">
          {worker.salaryPeriod !== 'mois' && (
            <Link to={`/pointage?workforceId=${id}`}>
              <Btn variant="secondary" icon={Clock}>{t('tabs.attendance')}</Btn>
            </Link>
          )}
          {(worker.assignments || []).length > 0 && (
            <>
              <Btn variant="secondary" icon={Printer} onClick={printAffectation}>{t('siteOps.bonAffectation')}</Btn>
              <Btn variant="secondary" icon={Printer} onClick={printTransfert}>{t('siteOps.bonTransfert')}</Btn>
            </>
          )}
          <Btn variant="secondary" icon={Printer} onClick={openPrint}>{t('common.print')}</Btn>
          <div className="mac-action-group ml-0.5">
            <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={openEdit} />
            <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => { setDeleteOpen(true); setDeleteMotif(''); }} />
          </div>
                 </div>
      </div>

      <div className="mac-kpi-grid mb-4">
        <KpiCard
          title={worker.salaryPeriod === 'mois' ? t('fields.monthlySalaryMad') : t('fields.dailySalaryMad')}
          value={formatMad(worker.salaryPeriod === 'mois' ? (worker.monthlySalary || 0) : worker.dailySalary)}
          icon={Wallet}
          tone="coral"
          compact
        />
        <KpiCard title={t('fields.payMode')} value={worker.salaryPeriod === 'mois' ? t('fields.payMonthly') : t('fields.payDaily')} icon={FileText} tone="violet" />
        <KpiCard title={t('tabs.attendances')} value={pointageCount} icon={Clock} tone="emerald" />
        {isChauffeur && (
          <KpiCard
            title={t('driverMgmt.currentVehicle')}
            value={currentVehicle ? (currentVehicle.matricule || [currentVehicle.brand, currentVehicle.genre].filter(Boolean).join(' ') || '—') : '—'}
            icon={Truck}
            tone="teal"
            compact
          />
        )}
      </div>

      <DetailShell
        nav={
          <DetailSectionNav
            active={tab}
            onChange={(id) => setTab(id as Tab)}
            ariaLabel={t('detail.sectionsWorkforceAria')}
            groups={[
              {
                id: 'identite',
                label: t('tabs.identity'),
                items: [
                  { id: 'infos', label: t('tabs.informations'), icon: InfoIcon },
                ],
              },
              {
                id: 'activite',
                label: t('tabs.activity'),
                items: [
                  ...(isChauffeur
                    ? [{ id: 'vehicules', label: t('driverMgmt.vehiclesTab'), icon: Truck, badge: vehicleAssignmentCount }]
                    : []),
                  { id: 'pointages', label: t('tabs.attendances'), icon: Clock, badge: pointageCount },
                  { id: 'salaire', label: t('tabs.salary'), icon: Wallet },
                  { id: 'paiements', label: t('tabs.payments'), icon: Banknote, badge: paymentCount },
                ],
              },
              {
                id: 'docs',
                label: t('tabs.documentsExchanges'),
                items: [
                  { id: 'documents', label: t('tabs.documents'), icon: FileText, badge: docCount },
                  { id: 'echanges', label: t('tabs.exchanges'), icon: MessageCircle },
                ],
              },
              {
                id: 'suivi',
                label: t('tabs.followUp'),
                items: [
                  { id: 'historique', label: t('tabs.history'), icon: History },
                ],
              },
            ]}
          />
        }
      >

        {tab === 'infos' && (
          <div className="mt-1">
          {(worker.assignments || []).length > 0 && (
            <div className="flex flex-wrap gap-2 mb-3">
              {worker.assignments.map((a: { id: string; tranche?: string | null; chantier?: { id: string; name: string } }) => (
                <Link key={a.id} to={a.chantier ? `/chantiers/${a.chantier.id}?tab=ouvriers` : '/main-oeuvre'} className="mac-chip mac-chip-blue">
                  {a.chantier?.name || '—'}{a.tranche ? ` — ${a.tranche}` : ''}
                </Link>
              ))}
            </div>
          )}
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4 text-[12px]">
            <Info icon={Hash} label={t('fields.reference')} value={worker.reference || '—'} />
            <Info icon={Hash} label={t('fields.cin')} value={worker.cin || '—'} />
            <Info icon={Calendar} label={t('fields.birthDate')} value={formatDate(worker.birthDate)} />
            <Info icon={Calendar} label={t('fields.hireDate')} value={formatDate(worker.hireDate)} />
            <Info icon={Phone} label={t('fields.phone1')} value={worker.phone1 || '—'} link={worker.phone1 ? `tel:${worker.phone1}` : undefined} />
            <Info icon={Phone} label={t('fields.phone2')} value={worker.phone2 || '—'} link={worker.phone2 ? `tel:${worker.phone2}` : undefined} />
            <Info icon={Mail} label={t('fields.email')} value={worker.email || '—'} link={worker.email ? `mailto:${worker.email}` : undefined} />
            <Info icon={User} label={t('fields.category')} value={worker.category || '—'} />
            <Info icon={User} label={t('fields.group')} value={worker.groupe || '—'} />
            <Info icon={FileText} label={t('fields.workPassport')} value={worker.workPassport || '—'} />
            <Info icon={Wallet} label={t('fields.payMode')} value={worker.salaryPeriod === 'mois' ? t('fields.payMonthly') : t('fields.payDaily')} />
            <Info
              icon={Wallet}
              label={worker.salaryPeriod === 'mois' ? t('fields.monthlySalary') : t('fields.dailySalaryMad')}
              value={formatMad(worker.salaryPeriod === 'mois' ? (worker.monthlySalary || 0) : worker.dailySalary)}
            />
            <Info icon={BadgeCheck} label={t('fields.bank')} value={worker.bankName || '—'} />
            <Info icon={BadgeCheck} label={t('fields.rib')} value={worker.rib || '—'} />
            <Info icon={BadgeCheck} label={t('fields.cnssNumber')} value={worker.cnssNumber || '—'} />
            <Info icon={BadgeCheck} label={t('fields.cnssDeclaration')} value={worker.declared ? t('msg.declaredShort') : t('msg.notDeclaredShort')} />
            <Info icon={User} label={t('fields.status')} value={<StatusPill status={worker.isActive ? 'actif' : 'inactif'} quiet />} />
            {worker.address && (
              <Info icon={MapPin} label={t('fields.address')} value={worker.address} className="sm:col-span-2 lg:col-span-3" />
            )}
          </div>
          </div>
        )}

        {tab === 'vehicules' && isChauffeur && (
          <DriverVehiclePanel mode="driver" entityId={worker.id} initial={worker.vehicleAssignments} onChanged={load} />
        )}

        {tab === 'pointages' && (
          <div className="mt-1">
            <div className="flex flex-wrap justify-between items-end gap-3 mb-3">
              <div className="flex flex-wrap items-end gap-2">
                <MacDateInput label={t('fields.from')} value={pointageFrom} onChange={setPointageFrom}  onSubmit={loadPointages}/>
                <MacDateInput label={t('fields.to')} value={pointageTo} onChange={setPointageTo}  onSubmit={loadPointages}/>
                <MacDateInput
                  label={t('pointageMgmt.preciseDate')}
                  value={pointageFrom && pointageFrom === pointageTo ? pointageFrom : ''}
                  onChange={(value) => { setPointageFrom(value); setPointageTo(value); }}
                  onSubmit={loadPointages}
                />
                <Btn variant="secondary" onClick={loadPointages}>{t('common.filter')}</Btn>
              </div>
              <Link to={`/pointage?workforceId=${id}`}>
                <Btn variant="secondary" icon={Clock}>{t('actions.goAttendance')}</Btn>
              </Link>
            </div>
            {pointageLoading ? (
              <p className="text-[12px] text-gic-muted py-4">{t('common.loading')}</p>
            ) : pointages.length === 0 ? (
              <div className="py-4 text-center">
                <p className="text-[12px] text-gic-muted">{t('msg.emptyPointageOnPeriod')}</p>
                <Link to={`/pointage?workforceId=${id}`} className="inline-block mt-3">
                  <Btn icon={Clock}>{t('actions.goAttendance')}</Btn>
                </Link>
              </div>
            ) : (
              <TableWrap mac>
                <thead>
                  <tr>
                    <Th mac>{t('columns.date')}</Th>
                    <Th mac>{t('columns.chantier')}</Th>
                    <Th mac>{t('columns.days')}</Th>
                    <Th mac>{t('columns.hours')}</Th>
                    <Th mac>{t('columns.totalDays')}</Th>
                    <Th mac>{t('columns.validated')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {pointages.map((p: any) => (
                    <tr key={p.id}>
                      <Td mac className="mac-table-muted">{formatDate(p.date)}</Td>
                      <Td mac>
                        {p.chantier ? (
                          <Link to={`/chantiers/${p.chantier.id}`} className="mac-table-ref">{p.chantier.name}</Link>
                        ) : '—'}
                      </Td>
                      <Td mac>{p.dayValue}</Td>
                      <Td mac>{p.hours}h</Td>
                      <Td mac>{p.totalDay?.toFixed(2)}</Td>
                      <Td mac>
                        {p.validated ? <span className="mac-chip mac-chip-emerald">{t('status.validated')}</span> : '—'}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            )}
          </div>
        )}

        {tab === 'salaire' && (
          <div className="mt-1">
            <div className="flex items-center gap-2 mb-4">
              <Wallet size={16} />
              <h2 className="text-sm font-semibold">{t('detail.salaryCalc')}</h2>
            </div>
            {!salary ? (
              <p className="text-[12px] text-gic-muted">{t('msg.emptyValidatedAttendance')}</p>
            ) : (
              <>
                <div className="mac-kpi-grid mac-kpi-grid-4 mb-4">
                  <KpiCard title={t('msg.equivalentDays')} value={salary.totalDays.toFixed(2)} icon={Clock} tone="violet" />
                  <KpiCard title={t('columns.bonuses')} value={formatMad(salary.bonuses)} icon={Wallet} tone="amber" />
                  <KpiCard title={t('columns.netDue')} value={formatMad(salary.net)} icon={Wallet} tone="coral" compact />
                </div>
              </>
            )}
            <div className="flex flex-wrap items-center gap-3 mt-3">
              <Btn variant="secondary" icon={Banknote} onClick={() => setTab('paiements')}>{t('tabs.payments')}</Btn>
              <Link to="/salaires" className="inline-block text-[11px] text-gic-violet hover:underline">
                {t('msg.seeSalariesModule')}
              </Link>
            </div>
          </div>
        )}

        {tab === 'paiements' && id && (
          <WorkforcePaymentsPanel
            workforceId={id}
            workerName={`${worker.firstName} ${worker.lastName}`}
            onCount={setPaymentCount}
          />
        )}

        {tab === 'historique' && (
          <div className="mt-1">
            <PrintHistory rows={history} entity="Workforce" entityId={id} onRefresh={loadHistory} />
            {history.filter((h) => !isPrintLog(h)).length === 0 ? (
              <p className="text-[12px] text-gic-muted py-4">{t('msg.emptyHistory')}</p>
            ) : (
              <TableWrap mac>
                <thead>
                  <tr>
                    <Th mac>{t('columns.date')}</Th>
                    <Th mac>{t('columns.action')}</Th>
                    <Th mac>{t('columns.user')}</Th>
                    <Th mac>{t('columns.details')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {history.filter((h) => !isPrintLog(h)).map((h) => (
                    <tr key={h.id}>
                      <Td mac className="mac-table-muted">{formatDateTime(h.createdAt)}</Td>
                      <Td mac className="capitalize">{h.action}</Td>
                      <Td mac className="mac-table-muted">
                        {h.user ? `${h.user.firstName} ${h.user.lastName}` : '—'}
                      </Td>
                      <Td mac className="mac-table-muted">{h.details || '—'}</Td>
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            )}
          </div>
        )}

        {tab === 'documents' && (
          <div className="space-y-5 mt-1">
            {id && (
              <EntityDocChecklist
                entityType="workforce"
                entityId={id}
                reloadToken={docReload}
                onChanged={loadDocuments}
              />
            )}
            <p className="text-[12px] text-gic-muted">{t('msg.documentsInternalGenerated')}</p>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-gic-muted mb-2">{t('actions.generateDocument')}</p>
              <div className="flex flex-wrap items-end gap-2">
                <Btn variant="secondary" size="sm" icon={Printer} onClick={() => { if (id) openPrintUrl(`/chantiers/workforce/${id}/print/attestation`, { title: 'Attestation', targets: [{ entity: 'Workforce', id }] }); setTimeout(loadDocuments, 500); }}>
                  {t('msg.workAttestation')}
                </Btn>
                <MacDateInput label={t('fields.from')} value={docPeriodFrom} onChange={setDocPeriodFrom} />
                <MacDateInput label={t('fields.to')} value={docPeriodTo} onChange={setDocPeriodTo} />
                <Btn variant="secondary" size="sm" icon={Printer} onClick={printFichePaie}>
                  {t('msg.paySlip')}
                </Btn>
              </div>
            </div>

            {docBundle.generated.length > 0 && (
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-gic-muted mb-2">{t('detail.generatedDocs')}</p>
                <div className="space-y-2">
                  {docBundle.generated.map((d) => (
                    <DocRow
                      key={d.id}
                      name={DOC_TYPE_KEYS[d.docType] ? t(DOC_TYPE_KEYS[d.docType]) : d.docType}
                      meta={d.reference || '—'}
                      date={d.createdAt}
                      onOpen={() => openGeneratedDoc(d)}
                    />
                  ))}
                </div>
              </div>
            )}

            {docCount === 0 && (
              <p className="text-[12px] text-gic-muted py-4 text-center">{t('msg.emptyDocuments')}</p>
            )}
          </div>
        )}

        {tab === 'echanges' && (
          <ConversationsPanel
            entityType="Workforce"
            entityId={worker.id}
            defaultEmail={worker.email || undefined}
            defaultPhone={worker.phone1 || undefined}
          />
        )}

            </DetailShell>

      <Modal open={editOpen} size="lg" title={t('actions.editWorker')} onClose={() => setEditOpen(false)}
        footer={<><Btn variant="secondary" onClick={() => setEditOpen(false)}>{t('common.cancel')}</Btn><Btn form="edit-worker-form" type="submit">{t('common.save')}</Btn></>}
      >
        <form id="edit-worker-form" onSubmit={save}>
          <WorkforceFormFields form={form} setForm={setForm} categories={isChauffeur ? [CHAUFFEUR_CATEGORY] : undefined} hideCategory={isChauffeur} />
        </form>
      </Modal>

      <Modal open={deleteOpen} title={t('actions.deleteWorker')} onClose={() => setDeleteOpen(false)}
        footer={<><Btn variant="secondary" onClick={() => setDeleteOpen(false)}>{t('common.cancel')}</Btn><Btn variant="danger" onClick={confirmDelete} disabled={!deleteMotif.trim()}>{t('common.delete')}</Btn></>}
      >
        <p className="text-[12px] text-gic-muted mb-3">{t('msg.deletionBlockedWorker')}</p>
        <textarea className="w-full h-24 rounded-xl border border-gic-border p-3 text-[12px]" placeholder={t('msg.motifPlaceholder')} value={deleteMotif} onChange={(e) => setDeleteMotif(e.target.value)} />
      </Modal>
      <PrintChoiceModal
        open={printOpen}
        title={`${worker.firstName} ${worker.lastName}`}
        targets={id ? [{ entity: 'Workforce', id }] : undefined}
        sections={workerPrintSections()}
        onClose={() => setPrintOpen(false)}
      />
    </div>
  );

  function workerPrintSections(): PrintSection[] {
    const yesNo = (value: unknown) => (value ? t('common.yes') : t('common.no'));
    const when = (value: unknown) => (value ? formatDate(value as string) : '—');
    const lines = (count: number) => t('msg.printLines', { count });
    const empty = t('msg.noData');
    const assignments = worker.assignments || [];
    const vehicles = worker.vehicleAssignments || [];
    const rows = pointages.length ? pointages : (worker.pointages || []);
    const docs = [...(docBundle.uploaded || []), ...(docBundle.generated || [])];
    return [
      {
        id: 'infos',
        label: t('tabs.informations'),
        hint: t('msg.printAllFields'),
        html: printFieldGrid([
          [t('fields.reference'), worker.reference],
          [t('fields.firstName'), worker.firstName],
          [t('fields.lastName'), worker.lastName],
          [t('fields.cin'), worker.cin],
          [t('fields.birthDate'), when(worker.birthDate)],
          [t('fields.hireDate'), when(worker.hireDate)],
          [t('fields.phone1'), worker.phone1],
          [t('fields.phone2'), worker.phone2],
          [t('fields.email'), worker.email],
          [t('fields.address'), worker.address],
          [t('fields.category'), worker.category],
          [t('fields.group'), worker.groupe],
          [t('fields.workPassport'), worker.workPassport],
          [t('fields.contractType'), worker.contractType],
          [t('fields.payMode'), worker.salaryPeriod === 'mois' ? t('fields.payMonthly') : t('fields.payDaily')],
          [t('fields.dailySalary'), formatMad(worker.dailySalary || 0)],
          [t('fields.monthlySalary'), formatMad(worker.monthlySalary || 0)],
          [t('fields.bank'), worker.bankName],
          [t('fields.rib'), worker.rib],
          [t('fields.cnssNumber'), worker.cnssNumber],
          [t('fields.cnssDeclaration'), worker.declared ? t('msg.declaredShort') : t('msg.notDeclaredShort')],
          [t('fields.status'), worker.isActive ? t('status.active') : t('status.inactive')],
          [t('status.active'), yesNo(worker.isActive)],
          [t('fields.createdAt'), when(worker.createdAt)],
          [t('fields.updatedAt'), when(worker.updatedAt)],
        ]),
      },
      {
        id: 'affectations',
        label: t('tabs.assignments'),
        hint: lines(assignments.length),
        html: printTable(
          [t('fields.chantier'), t('fields.tranche'), t('fields.function'), t('fields.startDate'), t('fields.endDate')],
          assignments.map((a: any) => [a.chantier?.name, a.tranche, a.functionRole, when(a.startDate), when(a.endDate)]),
          empty,
        ),
      },
      {
        id: 'vehicules',
        label: t('driverMgmt.vehiclesTab'),
        hint: lines(vehicles.length),
        html: printTable(
          [t('columns.engin'), t('columns.brandGenre'), t('fields.startDate'), t('fields.endDate'), t('fields.remark')],
          vehicles.map((a: any) => [a.engin?.matricule, `${a.engin?.brand || ''} ${a.engin?.genre || ''}`.trim(), when(a.startDate), when(a.endDate), a.remark]),
          empty,
        ),
      },
      {
        id: 'pointages',
        label: t('tabs.attendances'),
        hint: lines(rows.length),
        html: printTable(
          [t('columns.date'), t('columns.chantier'), t('columns.days'), t('columns.hours'), t('columns.totalDays'), t('columns.validated')],
          rows.map((p: any) => [when(p.date), p.chantier?.name, p.dayValue, p.hours, p.totalDay, p.validated ? t('common.yes') : t('common.no')]),
          empty,
        ),
      },
      {
        id: 'salaire',
        label: t('tabs.salary'),
        html: printFieldGrid([
          [t('msg.equivalentDays'), salary?.totalDays ?? ''],
          [t('fields.dailySalary'), salary ? formatMad(salary.dailySalary) : ''],
          [t('columns.bonuses'), salary ? formatMad(salary.bonuses) : ''],
          [t('columns.advances'), salary ? formatMad(salary.advances) : ''],
          [t('columns.netDue'), salary ? formatMad(salary.net) : ''],
        ]),
      },
      {
        id: 'paiements',
        label: t('tabs.payments'),
        hint: lines(paymentsPrint.length),
        html: printTable(
          [t('columns.date'), t('columns.type'), t('columns.amount'), t('fields.mode'), t('fields.remark')],
          paymentsPrint.map((payment) => [
            payment.date ? formatDate(payment.date) : '—',
            payment.kind,
            formatMad(payment.amount),
            payment.mode || '—',
            payment.remark || '—',
          ]),
          empty,
        ),
      },
      {
        id: 'documents',
        label: t('tabs.documents'),
        hint: lines(docs.length),
        html: printTable(
          [t('columns.name'), t('columns.category'), t('columns.date')],
          docs.map((d: any) => [d.name || (DOC_TYPE_KEYS[d.docType] ? t(DOC_TYPE_KEYS[d.docType]) : d.docType), d.category || d.reference, when(d.createdAt)]),
          empty,
        ),
      },
      {
        id: 'historique',
        label: t('tabs.history'),
        hint: lines(history.length),
        html: printTable(
          [t('columns.date'), t('columns.action'), t('columns.details'), t('columns.user')],
          history.map((h) => [formatDateTime(h.createdAt), h.action, h.details, h.user ? `${h.user.firstName} ${h.user.lastName}` : '']),
          empty,
        ),
      },
    ];
  }
}

function DocRow({
  name,
  meta,
  date,
  href,
  onDelete,
  onOpen,
}: {
  name: string;
  meta: string;
  date: string;
  href?: string;
  onDelete?: () => void;
  onOpen?: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-3 rounded-xl bg-black/[0.03] px-3 py-2.5">
      <FileText size={16} className="text-[#007aff] shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-medium text-gic-ink truncate">{name}</p>
        <p className="text-[10px] text-gic-muted">{meta} · {formatDate(date)}</p>
      </div>
      {href && (
        <a href={href} target="_blank" rel="noreferrer" className="text-[11px] text-[#007aff] hover:underline shrink-0">
          {t('actions.open')}
        </a>
      )}
      {onOpen && (
        <button type="button" onClick={onOpen} className="text-[11px] text-[#007aff] hover:underline shrink-0">
          {t('actions.open')}
        </button>
      )}
      {onDelete && (
        <button type="button" onClick={onDelete} className="text-[11px] text-gic-coral hover:underline shrink-0">
          {t('common.delete')}
        </button>
      )}
    </div>
  );
}

function Info({
  label,
  value,
  icon: Icon,
  link,
  className,
}: {
  label: string;
  value: React.ReactNode;
  icon?: React.ComponentType<{ size?: number; strokeWidth?: number }>;
  link?: string;
  className?: string;
}) {
  const content = link ? (
    <a href={link} className="font-medium hover:text-[#007aff]">{value}</a>
  ) : (
    <div className="font-medium">{value}</div>
  );
  return (
    <div className={className}>
      <p className="text-[10px] text-gic-muted uppercase flex items-center gap-1">
        {Icon && <Icon size={11} strokeWidth={2} />}
        {label}
      </p>
      {content}
    </div>
  );
}
