import { PrintChoiceModal } from '../components/PrintChoiceModal';
import { printFieldGrid, printTable, type PrintSection } from '../lib/printBlocks';
import { alertCinDuplicate, appAlert } from '../lib/dialog';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Pencil, Trash2, History, Key, Printer, ShoppingCart, Truck, Plus, Mail, Phone, FileText, Hash, Calendar, MapPin, Building2, CreditCard, Info as InfoIcon, MessageCircle, Wallet, Scale } from 'lucide-react';
import { BankAccountField } from '../components/BankAccountField';
import { api, fetchChantierList, formatDate, formatDateTime, formatMad, openPrintUrl } from '../lib/api';
import { PrintHistory, isPrintLog } from '../components/PrintHistory';
import { PURCHASE_PAYMENT_MODES } from '../lib/purchases';
import { Btn, Card, Input, KpiCard, MacActionBtn, Modal, Select, TableWrap, Td, Th, PageBackLink } from '../components/ui';
import DetailSectionNav, { DetailShell } from '../components/DetailSectionNav';
import { useI18n } from '../i18n/I18nContext';import { EntityDocChecklist } from '../components/EntityDocChecklist';


import { SupplierFormFields, supplierToForm, type SupplierFormData } from '../components/SupplierFormFields';
import { PurchaseFormFields, emptyPurchaseForm, purchaseFormToBody, validatePurchaseForm, type PurchaseFormData } from '../components/PurchaseFormFields';
import { PurchasePaymentPill, PurchaseStatusPill } from '../components/PurchaseBadges';
import ConversationsPanel from '../components/ConversationsPanel';

type Tab = 'achats' | 'balance' | 'infos' | 'documents' | 'echanges' | 'historique';

type SupplierAccount = {
  ordered: number;
  paid: number;
  received: number;
  remaining: number;
  toReceive: number;
  payments: Array<{ id: string; date: string; amount: number; mode?: string | null; kind?: string | null; reference?: string | null; purchaseId: string; purchaseReference: string; designation: string }>;
  deliveries: Array<{ id: string; date: string; number?: string | null; amount: number; products?: string; purchaseId: string; purchaseReference: string; designation: string }>;
  balance?: Array<{ id: string; date: string; kind: 'achat' | 'paiement'; purchaseId: string; purchaseReference: string; designation: string; operationNo?: string | null; mode?: string | null; debit: number; credit: number; remaining?: number; status?: string; lines?: { quantity: number; unitPrice: number; unit?: string | null }[] }>;
  debit?: number;
  credit?: number;
  solde?: number;
};

type SupplierDocBundle = {
  uploaded: Array<{ id: string; name: string; category?: string | null; path: string; createdAt: string }>;
  generated: Array<{ id: string; docType: string; reference?: string | null; createdAt: string; purchaseId?: string | null }>;
  purchaseFiles: Array<{ id: string; name: string; category?: string | null; path: string; entityId?: string | null; createdAt: string }>;
};

const PORTAL_DOC_LABELS_KEYS: Record<string, string> = {
  devis: 'fields.quote',
  facture: 'fields.invoice',
  bon_livraison: 'fields.deliveryNote',
};

const DOC_TYPE_LABEL_KEYS: Record<string, string> = {
  devis: 'fields.quote',
  facture: 'fields.invoice',
  recu: 'fields.receiptShort',
  bon_commande: 'fields.purchaseOrderShort',
  bon_livraison: 'fields.deliveryNote',
  bon_caisse: 'fields.cashVoucher',
};

export default function FournisseurDetailPage() {
  const { t } = useI18n();
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [supplier, setSupplier] = useState<any>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [printOpen, setPrintOpen] = useState(false);
  const [docBundle, setDocBundle] = useState<SupplierDocBundle>({ uploaded: [], generated: [], purchaseFiles: [] });
  const [docReload] = useState(0);
  const [tab, setTab] = useState<Tab>('achats');
  const [account, setAccount] = useState<SupplierAccount | null>(null);
  const [error, setError] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteMotif, setDeleteMotif] = useState('');
  const [portalOpen, setPortalOpen] = useState(false);
  const [portalPwd, setPortalPwd] = useState('');
  const [purchaseOpen, setPurchaseOpen] = useState(false);
  const [purchaseForm, setPurchaseForm] = useState<PurchaseFormData>(emptyPurchaseForm());
  const [purchaseError, setPurchaseError] = useState('');
  const [chantiers, setChantiers] = useState<{ id: string; name: string; project?: { id: string; name: string } | null }[]>([]);
  const [families, setFamilies] = useState<any[]>([]);
  const [chantierTranches, setChantierTranches] = useState<{ id: string; name: string }[]>([]);
  const [form, setForm] = useState<SupplierFormData>({
    companyName: '', contactName: '', phone1: '', phone2: '', email: '', cin: '', ice: '', source: '',
    address: '', bankName: '', rib: '', remark: '', isActive: 'true',
  });

  function load() {
    if (!id) return;
    setError('');
    api(`/achats/suppliers/${id}`).then(setSupplier).catch((err) => setError(err instanceof Error ? err.message : t('common.error')));
  }

  function loadHistory() {
    if (!id) return;
    api(`/achats/suppliers/${id}/history`).then(setHistory).catch(() => setHistory([]));
  }

  function loadDocuments() {
    if (!id) return;
    api<SupplierDocBundle>(`/achats/suppliers/${id}/documents`).then(setDocBundle).catch(() => setDocBundle({ uploaded: [], generated: [], purchaseFiles: [] }));
  }

  useEffect(() => {
    const asked = (location.state as { tab?: Tab } | null)?.tab;
    if (asked) setTab(asked);
  }, [location.state]);

  useEffect(() => {
    load();
    loadDocuments();
    fetchChantierList<{ id: string; name: string }>().then(setChantiers).catch(() => {});
    api('/achats/families').then(setFamilies).catch(() => {});
  }, [id]);

  useEffect(() => {
    if (!purchaseForm.chantierId) {
      setChantierTranches([]);
      return;
    }
    api<{ id: string; name: string }[]>(`/chantiers/${purchaseForm.chantierId}/tranches`)
      .then(setChantierTranches)
      .catch(() => setChantierTranches([]));
  }, [purchaseForm.chantierId]);

  useEffect(() => {
    if (tab === 'historique') loadHistory();
    if (tab === 'documents') loadDocuments();
    if (tab === 'balance' && id) {
      api<SupplierAccount>(`/achats/suppliers/${id}/account`).then(setAccount).catch(() => setAccount(null));
    }
  }, [tab, id]);

  function openEdit() {
    if (!supplier) return;
    setForm(supplierToForm(supplier));
    setEditOpen(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api(`/achats/suppliers/${id}`, {
        method: 'PUT',
        body: JSON.stringify({
          companyName: form.companyName,
          contactName: form.contactName || null,
          phone1: form.phone1 || null,
          phone2: form.phone2 || null,
          email: form.email || null,
          cin: form.cin || null,
          ice: form.ice || null,
          source: form.source || null,
          address: form.address || null,
          bankName: form.bankName || null,
          rib: form.rib || null,
          remark: form.remark || null,
          isActive: form.isActive === 'true',
        }),
      });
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
      await api(`/achats/suppliers/${id}`, { method: 'DELETE', body: JSON.stringify({ motif: deleteMotif }) });
      navigate('/fournisseurs');
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function setPortalPassword(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api(`/achats/suppliers/${id}/portal-password`, {
        method: 'POST',
        body: JSON.stringify({ password: portalPwd }),
      });
      setPortalOpen(false);
      setPortalPwd('');
      load();
      await appAlert(t('msg.portalAccessActivated'));
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }


  function openPurchaseCreate() {
    if (!supplier) return;
    setPurchaseForm({ ...emptyPurchaseForm(), supplierId: supplier.id });
    setPurchaseError('');
    setPurchaseOpen(true);
  }

  async function savePurchase(e: React.FormEvent) {
    e.preventDefault();
    if (!supplier) return;
    setPurchaseError('');
    const invalid = validatePurchaseForm(purchaseForm, t);
    if (invalid) {
      setPurchaseError(invalid);
      return;
    }
    try {
      const created = await api<{ id: string }>('/achats/purchases', {
        method: 'POST',
        body: JSON.stringify({ ...purchaseFormToBody(purchaseForm), supplierId: supplier.id }),
      });
      setPurchaseOpen(false);
      load();
      navigate(`/achats/${created.id}`);
    } catch (err) {
      setPurchaseError(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function openPrint() {
    if (!supplier) return;
    loadHistory();
    loadDocuments();
    if (id) api<SupplierAccount>(`/achats/suppliers/${id}/account`).then(setAccount).catch(() => {});
    setPrintOpen(true);
  }

  if (!supplier && !error) return <p className="text-[12px] text-gic-muted p-6">{t('common.loading')}</p>;

  if (error && !supplier) {
    return (
      <Card className="border-gic-coral/40">
        <p className="text-[12px] text-gic-coral">{error}</p>
        <PageBackLink fallbackTo="/fournisseurs" className="mt-2" />
      </Card>
    );
  }

  const purchases = supplier.purchases || [];
  const purchaseTotal = purchases.reduce((s: number, p: any) => s + Number(p.totalPrice || 0), 0);
  const docCount = docBundle.uploaded.length + docBundle.generated.length + docBundle.purchaseFiles.length;

  return (
    <div className="space-y-0">
      <div className="mac-detail-hero">
        <PageBackLink fallbackTo="/fournisseurs" />
        <div className="mac-detail-hero-main">
          <div className="mac-detail-photo">
            <div className="mac-detail-photo-fallback text-[#7c3aed]">
              <Truck size={28} strokeWidth={1.5} />
            </div>
          </div>
          <div className="min-w-0">
            <p className="mac-detail-eyebrow">{t('detail.supplier360')}</p>
            <h1 className="mac-detail-name truncate">{supplier.companyName}</h1>
            <p className="mac-detail-meta">
              {supplier.reference}
              {supplier.source ? ` · ${supplier.source}` : ''}
              {!supplier.isActive && t('msg.inactiveSuffix')}
              {t('msg.sinceDate', { date: formatDate(supplier.createdAt) })}
            </p>
            <div className="flex flex-wrap gap-3 mt-2 text-[11px] text-gic-muted">
              {supplier.contactName && (
                <span className="flex items-center gap-1">
                  <Building2 size={12} /> {supplier.contactName}
                </span>
              )}
              {supplier.email && (
                <a href={`mailto:${supplier.email}`} className="flex items-center gap-1 hover:text-[#007aff]">
                  <Mail size={12} /> {supplier.email}
                </a>
              )}
              {supplier.phone1 && (
                <a href={`tel:${supplier.phone1}`} className="flex items-center gap-1 hover:text-[#007aff]">
                  <Phone size={12} /> {supplier.phone1}
                </a>
              )}
            </div>
          </div>
        </div>
        <div className="mac-page-actions">
          {supplier.email && (
            <Btn icon={Key} onClick={() => { setPortalOpen(true); setPortalPwd(''); }}>
              {supplier.hasPortal ? t('actions.renewPortal') : t('actions.activatePortal')}
            </Btn>
          )}
          <Btn variant="secondary" icon={Printer} onClick={openPrint}>{t('common.print')}</Btn>
          <div className="mac-action-group ml-0.5">
            <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={openEdit} />
            <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => { setDeleteOpen(true); setDeleteMotif(''); }} />
          </div>
                 </div>
      </div>

      <div className="mac-kpi-grid mb-4">
        <KpiCard title={t('tabs.purchases')} value={supplier._count?.purchases ?? purchases.length} icon={ShoppingCart} tone="violet" />
        <KpiCard title={t('msg.volumeTotal')} value={formatMad(purchaseTotal)} icon={ShoppingCart} tone="coral" compact />
        <KpiCard
          title={t('fields.portal')}
          value={supplier.hasPortal ? t('msg.portalActive') : t('msg.portalNotConfigured')}
          icon={Key}
          tone={supplier.hasPortal ? 'emerald' : 'amber'}
        />
      </div>

      <DetailShell
        nav={
          <DetailSectionNav
            active={tab}
            onChange={(id) => setTab(id as Tab)}
            ariaLabel={t('detail.sectionsSupplierAria')}
            items={[
              { id: 'achats', label: t('tabs.purchases'), icon: ShoppingCart, badge: purchases.length },
              { id: 'balance', label: t('supplierAccount.balance'), icon: Scale },
              { id: 'infos', label: t('tabs.informations'), icon: InfoIcon },
              { id: 'documents', label: t('tabs.documents'), icon: FileText, badge: docCount },
              { id: 'echanges', label: t('tabs.exchanges'), icon: MessageCircle },
              { id: 'historique', label: t('tabs.history'), icon: History },
            ]}
          />
        }
      >

        {tab === 'infos' && (
          <div className="grid sm:grid-cols-2 gap-4 text-[12px] mt-1">
            <Info icon={Hash} label={t('fields.reference')} value={supplier.reference} />
            <Info icon={Building2} label={t('fields.companyName')} value={supplier.companyName} />
            <Info icon={Building2} label={t('fields.contactPerson')} value={supplier.contactName || '—'} />
            <Info icon={Mail} label={t('fields.email')} value={supplier.email || '—'} link={supplier.email ? `mailto:${supplier.email}` : undefined} />
            <Info icon={Phone} label={t('fields.phone1')} value={supplier.phone1 || '—'} link={supplier.phone1 ? `tel:${supplier.phone1}` : undefined} />
            <Info icon={Phone} label={t('fields.phone2')} value={supplier.phone2 || '—'} link={supplier.phone2 ? `tel:${supplier.phone2}` : undefined} />
            <Info icon={Hash} label={t('fields.if')} value={supplier.cin || '—'} />
            <Info icon={Hash} label={t('fields.ice')} value={supplier.ice || '—'} />
            <Info icon={Building2} label={t('fields.source')} value={supplier.source || '—'} />
            <Info icon={CreditCard} label={t('fields.bank')} value={supplier.bankName || '—'} />
            <Info icon={CreditCard} label={t('fields.rib')} value={supplier.rib || '—'} />
            <Info icon={MapPin} label={t('fields.address')} value={supplier.address || '—'} className="sm:col-span-2" />
            <Info icon={FileText} label={t('fields.remark')} value={supplier.remark || '—'} className="sm:col-span-2" />
            <Info icon={Building2} label={t('fields.status')} value={supplier.isActive ? t('status.active') : t('status.inactive')} />
            <Info icon={Calendar} label={t('fields.createdAt')} value={formatDate(supplier.createdAt)} />
            <Info icon={Calendar} label={t('fields.updatedAt')} value={formatDate(supplier.updatedAt)} />
          </div>
        )}

        {tab === 'achats' && (
          <div className="mt-1">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
              <p className="text-[12px] text-gic-muted">
                {t('msg.purchasesCountAmount', { count: purchases.length, amount: formatMad(purchaseTotal) })}
              </p>
              <div className="flex flex-wrap gap-2">
                <Btn icon={Plus} size="sm" onClick={openPurchaseCreate}>{t('actions.newPurchase')}</Btn>
                <Link to={`/achats?supplierId=${supplier.id}`}><Btn variant="secondary" size="sm">{t('actions.viewInPurchases')}</Btn></Link>
              </div>
            </div>
            {purchases.length === 0 ? (
              <div className="py-6 text-center">
                <p className="text-[12px] text-gic-muted">{t('msg.emptyPurchasesSupplier')}</p>
                <Btn icon={Plus} size="sm" className="mt-3" onClick={openPurchaseCreate}>{t('actions.newPurchase')}</Btn>
              </div>
            ) : (
              <TableWrap mac>
                <thead>
                  <tr>
                    <Th mac>{t('columns.ref')}</Th>
                    <Th mac>{t('columns.date')}</Th>
                    <Th mac>{t('columns.designation')}</Th>
                    <Th mac>{t('columns.chantier')}</Th>
                    <Th mac>{t('columns.amount')}</Th>
                    <Th mac>{t('purchase.list.payment')}</Th>
                    <Th mac>{t('columns.status')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {purchases.map((p: any) => (
                    <tr key={p.id} className="cursor-pointer" onClick={() => navigate(`/achats/${p.id}`)}>
                      <Td mac className="font-medium text-[#007aff]">{p.reference}</Td>
                      <Td mac className="text-[11px] mac-table-muted">{formatDate(p.date)}</Td>
                      <Td mac>{p.designation}</Td>
                      <Td mac className="mac-table-muted">
                        {p.chantier ? (
                          <Link to={`/chantiers/${p.chantier.id}`} className="hover:text-[#007aff]" onClick={(e) => e.stopPropagation()}>
                            {p.chantier.name}
                          </Link>
                        ) : '—'}
                      </Td>
                      <Td mac>{formatMad(p.totalPrice)}</Td>
                      <Td mac>{p.paymentStatus ? <PurchasePaymentPill status={p.paymentStatus} /> : '—'}</Td>
                      <Td mac><PurchaseStatusPill status={p.status} /></Td>
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            )}
          </div>
        )}

        {tab === 'balance' && (
          <SupplierBalance
            account={account}
            onOpen={(purchaseId) => navigate(`/achats/${purchaseId}`)}
            onPaid={() => {
              load();
              if (id) api<SupplierAccount>(`/achats/suppliers/${id}/account`).then(setAccount).catch(() => setAccount(null));
            }}
          />
        )}

        {tab === 'documents' && (
          <div className="space-y-5 mt-1">
            {id && (
              <EntityDocChecklist
                entityType="supplier"
                entityId={id}
                extra={{ supplierId: id }}
                reloadToken={docReload}
                onChanged={loadDocuments}
              />
            )}
            <p className="text-[12px] text-gic-muted">{t('msg.documentsSupplierHint')}</p>

            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-gic-muted mb-2">{t('actions.generateDocument')}</p>
              <div className="flex flex-wrap gap-2">
                {Object.entries(DOC_TYPE_LABEL_KEYS).map(([type, key]) => (
                  <Btn key={type} variant="secondary" size="sm" icon={Printer} onClick={() => { if (id) openPrintUrl(`/achats/suppliers/${id}/print/${type}`, { title: type, targets: [{ entity: 'Supplier', id }] }); }}>
                    {t(key)}
                  </Btn>
                ))}
              </div>
            </div>

            {docBundle.purchaseFiles.length > 0 && (
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-gic-muted mb-2">{t('msg.documentsPortalPurchases')}</p>
                <div className="space-y-2">
                  {docBundle.purchaseFiles.map((d) => (
                    <DocRow
                      key={d.id}
                      name={d.name}
                      meta={PORTAL_DOC_LABELS_KEYS[d.category || ''] ? t(PORTAL_DOC_LABELS_KEYS[d.category || '']) : d.category || t('fields.file')}
                      date={d.createdAt}
                      href={d.path}
                    />
                  ))}
                </div>
              </div>
            )}

            {docBundle.generated.length > 0 && (
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-gic-muted mb-2">{t('detail.generatedDocs')}</p>
                <div className="space-y-2">
                  {docBundle.generated.map((d) => (
                    <DocRow
                      key={d.id}
                      name={DOC_TYPE_LABEL_KEYS[d.docType] ? t(DOC_TYPE_LABEL_KEYS[d.docType]) : d.docType}
                      meta={d.reference || '—'}
                      date={d.createdAt}
                      onOpen={() => { if (id) openPrintUrl(`/achats/suppliers/${id}/print/${d.docType}${d.purchaseId ? `?purchaseId=${d.purchaseId}` : ''}`, { title: d.docType, targets: [{ entity: 'Supplier', id }, ...(d.purchaseId ? [{ entity: 'Purchase', id: d.purchaseId }] : [])] }); }}
                    />
                  ))}
                </div>
              </div>
            )}

            {docCount === 0 && (
              <p className="text-[12px] text-gic-muted py-6 text-center">{t('msg.noDocumentsSupplier')}</p>
            )}
          </div>
        )}

        {tab === 'echanges' && (
          <ConversationsPanel
            entityType="Supplier"
            entityId={supplier.id}
            defaultEmail={supplier.email || undefined}
            defaultPhone={supplier.phone1 || undefined}
          />
        )}

        {tab === 'historique' && (
          <>
            <PrintHistory rows={history} entity="Supplier" entityId={id} onRefresh={loadHistory} />
          {history.filter((h) => !isPrintLog(h)).length === 0 ? (
            <p className="text-[12px] text-gic-muted py-6 text-center">{t('msg.emptyHistory')}</p>
          ) : (
            <TableWrap mac className="mt-1">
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
                    <Td mac className="text-[11px]">{formatDateTime(h.createdAt)}</Td>
                    <Td mac className="capitalize">{h.action}</Td>
                    <Td mac className="mac-table-muted text-[11px]">
                      {h.user ? `${h.user.firstName} ${h.user.lastName}` : '—'}
                    </Td>
                    <Td mac className="mac-table-muted text-[11px]">{h.details || '—'}</Td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
          </>
        )}
            </DetailShell>

      <Modal
        open={purchaseOpen}
        size="xl"
        title={t('detail.newPurchaseFor', { name: supplier.companyName })}
        onClose={() => setPurchaseOpen(false)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setPurchaseOpen(false)}>{t('common.cancel')}</Btn>
            <Btn form="supplier-purchase-form" type="submit">{t('msg.createPurchase')}</Btn>
          </>
        }
      >
        <form id="supplier-purchase-form" onSubmit={savePurchase}>
          <PurchaseFormFields
            form={purchaseForm}
            setForm={setPurchaseForm}
            suppliers={[{ id: supplier.id, reference: supplier.reference, companyName: supplier.companyName }]}
            chantiers={chantiers}
            families={families}
            tranches={chantierTranches}
            lockSupplier={supplier.id}
            lockedSupplierName={`${supplier.reference} — ${supplier.companyName}`}
            hideAdvance
          />
          {purchaseError && <p className="mt-3 text-[11px] text-gic-coral">{purchaseError}</p>}
        </form>
      </Modal>

      <Modal open={editOpen} size="lg" title={t('actions.editSupplier')} onClose={() => setEditOpen(false)}
        footer={<><Btn variant="secondary" onClick={() => setEditOpen(false)}>{t('common.cancel')}</Btn><Btn form="edit-supplier-form" type="submit">{t('common.save')}</Btn></>}
      >
        <form id="edit-supplier-form" onSubmit={save}>
          <SupplierFormFields form={form} setForm={setForm} />
        </form>
      </Modal>

      <Modal open={portalOpen} title={t('actions.supplierPortalAccess')} onClose={() => setPortalOpen(false)}
        footer={<><Btn variant="secondary" onClick={() => setPortalOpen(false)}>{t('common.cancel')}</Btn><Btn form="portal-detail-form" type="submit">{t('common.save')}</Btn></>}
      >
        <form id="portal-detail-form" onSubmit={setPortalPassword}>
          <p className="text-[12px] text-gic-muted mb-3">{t('msg.portalLoginHint')}</p>
          <Input label={t('fields.passwordMin6')} type="password" required minLength={6} value={portalPwd} onChange={(e) => setPortalPwd(e.target.value)} />
        </form>
      </Modal>

      <Modal open={deleteOpen} title={t('actions.deleteSupplier')} onClose={() => setDeleteOpen(false)}
        footer={<><Btn variant="secondary" onClick={() => setDeleteOpen(false)}>{t('common.cancel')}</Btn><Btn variant="danger" onClick={confirmDelete} disabled={!deleteMotif.trim()}>{t('common.delete')}</Btn></>}
      >
        <p className="text-[12px] text-gic-muted mb-3">{t('msg.supplierDeleteBlocked')}</p>
        <textarea className="w-full h-24 rounded-xl border border-gic-border p-3 text-[12px]" placeholder={t('msg.motifShortPlaceholder')} value={deleteMotif} onChange={(e) => setDeleteMotif(e.target.value)} />
      </Modal>
      <PrintChoiceModal
        open={printOpen}
        title={supplier.companyName}
        targets={id ? [{ entity: 'Supplier', id }] : undefined}
        sections={supplierPrintSections()}
        onClose={() => setPrintOpen(false)}
      />
    </div>
  );

  function supplierPrintSections(): PrintSection[] {
    if (!supplier) return [];
    const yesNo = (value: unknown) => (value ? t('common.yes') : t('common.no'));
    const when = (value: unknown) => (value ? formatDate(value as string) : '—');
    const lines = (count: number) => t('msg.printLines', { count });
    const empty = t('msg.noData');
    const purchases = supplier.purchases || [];
    const docs = [
      ...(docBundle.uploaded || []),
      ...(docBundle.generated || []),
      ...(docBundle.purchaseFiles || []),
    ];
    return [
      {
        id: 'infos',
        label: t('tabs.informations'),
        hint: t('msg.printAllFields'),
        html: printFieldGrid([
          [t('fields.reference'), supplier.reference],
          [t('columns.companyName'), supplier.companyName],
          [t('columns.contact'), supplier.contactName],
          [t('fields.phone1'), supplier.phone1],
          [t('fields.phone2'), supplier.phone2],
          [t('fields.email'), supplier.email],
          [t('fields.if'), supplier.cin],
          [t('fields.ice'), supplier.ice],
          [t('fields.address'), supplier.address],
          [t('fields.source'), supplier.source],
          [t('fields.bank'), supplier.bankName],
          [t('fields.rib'), supplier.rib],
          [t('fields.remark'), supplier.remark],
          [t('fields.status'), supplier.isActive ? t('status.active') : t('status.inactive')],
          [t('columns.portal'), supplier.hasPortal ? t('status.active') : t('common.no')],
          [t('status.active'), yesNo(supplier.isActive)],
          [t('fields.createdAt'), when(supplier.createdAt)],
          [t('fields.updatedAt'), when(supplier.updatedAt)],
        ]),
      },
      {
        id: 'achats',
        label: t('tabs.purchases'),
        hint: lines(purchases.length),
        html: printTable(
          [t('columns.ref'), t('columns.date'), t('columns.designation'), t('columns.chantier'), t('columns.amount'), t('columns.status')],
          purchases.map((p: any) => [p.reference, when(p.date), p.designation, p.chantier?.name, formatMad(p.totalPrice), p.status]),
          empty,
        ),
      },
      {
        id: 'balance',
        label: t('supplierAccount.balance'),
        hint: lines(account?.balance?.length || 0),
        html: printTable(
          [t('columns.date'), t('supplierAccount.operation'), t('columns.ref'), t('columns.designation'), t('fields.quantity'), t('fields.unitPrice'), t('supplierAccount.debit'), t('supplierAccount.credit'), t('supplierAccount.solde')],
          balanceRows(account).map((row) => [
            when(row.date),
            row.kind === 'achat' ? t('supplierAccount.purchaseLine') : (paymentDesignation(row, t) || t('supplierAccount.paymentLine')),
            row.purchaseReference,
            row.kind === 'paiement' ? (paymentDesignation(row, t) || '') : row.designation,
            row.kind === 'achat' ? figureText(row.lines, 'quantity') : '',
            row.kind === 'achat' ? figureText(row.lines, 'price') : '',
            row.debit ? formatMad(row.debit) : '',
            row.credit ? formatMad(row.credit) : '',
            formatMad(row.solde),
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
          docs.map((d: any) => [d.name || d.docType || d.reference, d.category, when(d.createdAt)]),
          empty,
        ),
      },
      {
        id: 'historique',
        label: t('tabs.history'),
        hint: lines(history.length),
        html: printTable(
          [t('columns.date'), t('columns.action'), t('columns.details'), t('columns.user')],
          history.map((h) => [formatDateTime(h.createdAt), h.action, h.details, h.user ? `${h.user.firstName || ''} ${h.user.lastName || ''}`.trim() : '']),
          empty,
        ),
      },
    ];
  }
}

function paymentDesignation(
  row: { mode?: string | null; operationNo?: string | null },
  t: (key: string) => string,
) {
  const mode = row.mode ? t(`purchase.mode.${row.mode}`) : '';
  return [mode, row.operationNo].filter(Boolean).join(' · ');
}

type QtyLine = { quantity: number; unitPrice: number; unit?: string | null };

function formatQty(value: number) {
  return Number(value || 0).toLocaleString('fr-FR', { maximumFractionDigits: 3 });
}

function figureText(lines: QtyLine[] | undefined, mode: 'quantity' | 'price') {
  if (!lines?.length) return '';
  return lines.map((line) => (
    mode === 'quantity'
      ? `${formatQty(line.quantity)}${line.unit ? ` ${line.unit}` : ''}`
      : formatMad(line.unitPrice)
  )).join(' · ');
}

function FigureLines({ lines, mode }: { lines?: QtyLine[]; mode: 'quantity' | 'price' }) {
  if (!lines?.length) return <>—</>;
  return (
    <div>
      {lines.map((line, index) => (
        <p key={index}>{mode === 'quantity' ? `${formatQty(line.quantity)}${line.unit ? ` ${line.unit}` : ''}` : formatMad(line.unitPrice)}</p>
      ))}
    </div>
  );
}

function balanceRows(account: SupplierAccount | null) {
  let solde = 0;
  return (account?.balance || []).map((row) => {
    solde = Math.round((solde + Number(row.credit || 0) - Number(row.debit || 0)) * 100) / 100;
    return { ...row, solde };
  });
}

const OPEN_PURCHASE = new Set(['elabore', 'soumis', 'livre', 'valide']);

function SupplierBalance({
  account,
  onOpen,
  onPaid,
}: {
  account: SupplierAccount | null;
  onOpen: (purchaseId: string) => void;
  onPaid: () => void;
}) {
  const { t } = useI18n();
  const rows = balanceRows(account);
  const [payRow, setPayRow] = useState<(typeof rows)[number] | null>(null);
  const [payForm, setPayForm] = useState({ amount: '', date: '', mode: 'virement', cashAccountId: '', operationNo: '' });
  const [payError, setPayError] = useState('');
  const [paying, setPaying] = useState(false);
  const debit = account?.debit || 0;
  const credit = account?.credit || 0;
  const solde = account?.solde || 0;

  return (
    <div className="mt-1 space-y-4">
      <div className="mac-kpi-grid">
        <KpiCard title={t('supplierAccount.debit')} value={formatMad(debit)} icon={Wallet} tone="coral" compact />
        <KpiCard title={t('supplierAccount.credit')} value={formatMad(credit)} icon={ShoppingCart} tone="violet" compact />
        <KpiCard title={t('supplierAccount.solde')} value={formatMad(solde)} icon={Scale} tone={solde > 0 ? 'amber' : 'emerald'} compact />
      </div>
      <p className="text-[12px] text-gic-muted">{t('supplierAccount.balanceHint')}</p>
      {rows.length === 0 ? (
        <p className="text-[12px] text-gic-muted">{t('supplierAccount.emptyBalance')}</p>
      ) : (
        <TableWrap mac>
          <thead>
            <tr>
              <Th mac>{t('columns.date')}</Th>
              <Th mac>{t('supplierAccount.operation')}</Th>
              <Th mac>{t('columns.ref')}</Th>
              <Th mac>{t('columns.designation')}</Th>
              <Th mac>{t('fields.quantity')}</Th>
              <Th mac>{t('fields.unitPrice')}</Th>
              <Th mac className="text-right">{t('supplierAccount.debit')}</Th>
              <Th mac className="text-right">{t('supplierAccount.credit')}</Th>
              <Th mac className="text-right">{t('supplierAccount.solde')}</Th>
              <Th mac />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => {
              const final = index === rows.length - 1;
              return (
                <tr key={row.id} className={row.kind === 'achat' ? 'cursor-pointer' : ''} onClick={() => { if (row.kind === 'achat' && row.purchaseId) onOpen(row.purchaseId); }}>
                  <Td mac>{formatDate(row.date)}</Td>
                  <Td mac>{row.kind === 'achat' ? t('supplierAccount.purchaseLine') : t('supplierAccount.paymentLine')}</Td>
                  <Td mac className="text-[#007aff]">{row.purchaseReference}</Td>
                  <Td mac>{row.kind === 'paiement' ? (paymentDesignation(row, t) || '—') : row.designation}</Td>
                  <Td mac>{row.kind === 'achat' ? <FigureLines lines={row.lines} mode="quantity" /> : '—'}</Td>
                  <Td mac>{row.kind === 'achat' ? <FigureLines lines={row.lines} mode="price" /> : '—'}</Td>
                  <Td mac className="text-right">{row.debit ? formatMad(row.debit) : '—'}</Td>
                  <Td mac className="text-right">{row.credit ? formatMad(row.credit) : '—'}</Td>
                  <Td mac className="text-right">
                    {final ? (
                      <span className="mac-chip mac-chip-blue">{formatMad(row.solde)}</span>
                    ) : (
                      formatMad(row.solde)
                    )}
                  </Td>
                  <Td mac>
                    {row.kind === 'achat' && OPEN_PURCHASE.has(String(row.status || '')) && Number(row.remaining || 0) > 0 && (
                      <Btn
                        size="sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          setPayError('');
                          setPayRow(row);
                          setPayForm({
                            amount: String(row.remaining),
                            date: '',
                            mode: 'virement',
                            cashAccountId: '',
                            operationNo: '',
                          });
                        }}
                      >
                        {t('supplierAccount.pay')}
                      </Btn>
                    )}
                  </Td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <Td mac colSpan={6} className="font-medium">{t('supplierAccount.finalBalance')}</Td>
              <Td mac className="text-right">{formatMad(debit)}</Td>
              <Td mac className="text-right">{formatMad(credit)}</Td>
              <Td mac className="text-right">
                <span className="mac-chip mac-chip-blue">{formatMad(solde)}</span>
              </Td>
              <Td mac />
            </tr>
          </tfoot>
        </TableWrap>
      )}
      <Modal
        open={!!payRow}
        title={payRow ? `${t('supplierAccount.payTitle')} — ${payRow.purchaseReference}` : t('supplierAccount.payTitle')}
        onClose={() => setPayRow(null)}
        footer={<><Btn variant="secondary" onClick={() => setPayRow(null)}>{t('common.cancel')}</Btn><Btn form="supplier-pay-form" type="submit" disabled={paying}>{t('supplierAccount.pay')}</Btn></>}
      >
        {payRow && (
          <form id="supplier-pay-form" className="grid gap-3 sm:grid-cols-2" onSubmit={async (e) => {
            e.preventDefault();
            const amount = Number(payForm.amount);
            if (!(amount > 0)) return;
            if (!payForm.date) {
              setPayError('La date du paiement est obligatoire');
              return;
            }
            if (!payForm.cashAccountId) {
              setPayError(t('fields.selectBankAccount'));
              return;
            }
            setPaying(true);
            setPayError('');
            try {
              await api(`/achats/purchases/${payRow.purchaseId}/payments`, {
                method: 'POST',
                body: JSON.stringify({
                  amount,
                  date: payForm.date,
                  mode: payForm.mode,
                  cashAccountId: payForm.cashAccountId,
                  reference: payForm.operationNo.trim() || null,
                  kind: Math.abs(amount - Number(payRow.remaining || 0)) <= 0.01 ? 'solde' : 'complement',
                }),
              });
              setPayRow(null);
              onPaid();
            } catch (err) {
              setPayError(err instanceof Error ? err.message : t('common.error'));
            } finally {
              setPaying(false);
            }
          }}
          >
            <Input label={`${t('common.amount')} *`} type="number" min="0.01" step="0.01" max={payRow.remaining} value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} required />
            <Input label={`${t('fields.paymentDate')} *`} required type="date" value={payForm.date} onChange={(e) => setPayForm({ ...payForm, date: e.target.value })} />
            <BankAccountField value={payForm.cashAccountId} onChange={(cashAccountId) => setPayForm({ ...payForm, cashAccountId })} />
            <Select label={`${t('fields.mode')} *`} value={payForm.mode} onChange={(e) => setPayForm({ ...payForm, mode: e.target.value })}>
              {PURCHASE_PAYMENT_MODES.map((mode) => (
                <option key={mode} value={mode}>{t(`purchase.mode.${mode}`)}</option>
              ))}
            </Select>
            <Input label={t('fields.operationNo')} value={payForm.operationNo} onChange={(e) => setPayForm({ ...payForm, operationNo: e.target.value })} />
            <p className="sm:col-span-2 text-[11px] text-gic-muted">{t('purchase.payments.remainingHint', { amount: formatMad(payRow.remaining || 0) })}</p>
            {payError && <p className="sm:col-span-2 text-[11px] text-gic-coral">{payError}</p>}
          </form>
        )}
      </Modal>
    </div>
  );
}

function Info({
  icon: Icon,
  label,
  value,
  link,
  className = '',
}: {
  icon: typeof Hash;
  label: string;
  value: string;
  link?: string;
  className?: string;
}) {
  return (
    <div className={className}>
      <p className="text-[10px] text-gic-muted uppercase flex items-center gap-1 mb-0.5">
        <Icon size={11} className="opacity-60" /> {label}
      </p>
      {link ? (
        <a href={link} className="font-medium text-[#007aff] hover:underline">{value}</a>
      ) : (
        <p className="font-medium text-gic-ink">{value}</p>
      )}
    </div>
  );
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
