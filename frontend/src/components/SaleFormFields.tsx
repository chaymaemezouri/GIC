import { useEffect, useState } from 'react';
import { useI18n } from '../i18n/I18nContext';
import { occupancyForDeal, propertyDealOf } from '../lib/propertyDeal';
import { propertyHierarchyPath } from '../lib/propertyHierarchy';
import { fetchProjectList, fetchPropertyList, uploadDocument, uploadForm } from '../lib/api';
import { DocumentFileActions } from './DocumentScanner';
import { Input, MacSelect, Select, Textarea } from './ui';
import { ClientFormPicker } from './ClientFormPicker';

export type SaleFormData = {
  clientId: string;
  coClientId2: string;
  coClientId3: string;
  propertyId: string;
  salePrice: string;
  discount: string;
  advance: string;
  advancePaid: string;
  paymentPlan: 'avance' | 'echeancier';
  contractType: string;
  description: string;
  contractDate: string;
  status: string;
  sellerSignatureDate: string;
  sellerLegalizationNo: string;
  buyerSignatureDate: string;
  buyerLegalizationNo: string;
  propertyStatus: string;
  advanceMode: string;
  advanceBank: string;
  advanceProof: File | null;
  documents: File[];
};

export function emptySaleForm(): SaleFormData {
  return {
    clientId: '',
    coClientId2: '',
    coClientId3: '',
    propertyId: '',
    salePrice: '',
    discount: '0',
    advance: '0',
    advancePaid: '',
    paymentPlan: 'avance',
    contractType: 'compromis',
    description: '',
    contractDate: new Date().toISOString().slice(0, 10),
    status: 'en_cours',
    sellerSignatureDate: '',
    sellerLegalizationNo: '',
    buyerSignatureDate: '',
    buyerLegalizationNo: '',
    propertyStatus: 'vendu',
    advanceMode: 'especes',
    advanceBank: '',
    advanceProof: null,
    documents: [],
  };
}

function coId(row: Record<string, unknown>, index: number) {
  const list = Array.isArray(row.coClients) ? row.coClients as { id?: string }[] : [];
  return String(list[index]?.id || '');
}

function partyIds(f: { coClientId2: string; coClientId3: string; clientId: string }) {
  return [f.coClientId2, f.coClientId3].map((id) => id.trim()).filter((id, index, all) => id && id !== f.clientId && all.indexOf(id) === index);
}

function dateField(v: unknown) {
  if (!v) return '';
  return String(v).slice(0, 10);
}

export function saleToForm(s: Record<string, unknown>): SaleFormData {
  const payments = Array.isArray(s.payments)
    ? (s.payments as Array<{ nature?: string; operationType?: string; bank?: string }>)
    : [];
  const acompte = payments.find((p) => p.nature === 'acompte') || payments[0];
  return {
    clientId: String(s.clientId || ''),
    coClientId2: coId(s, 0),
    coClientId3: coId(s, 1),
    propertyId: String(s.propertyId || ''),
    salePrice: s.salePrice != null ? String(s.salePrice) : '',
    discount: s.discount != null ? String(s.discount) : '0',
    advance: s.advance != null ? String(s.advance) : '0',
    advancePaid: '',
    paymentPlan: s.paymentPlan === 'echeancier' || (Array.isArray(s.schedules) && (s.schedules as unknown[]).length > 0 && s.paymentPlan !== 'avance')
      ? 'echeancier'
      : 'avance',
    contractType: (s.contractType === 'promesse' ? 'reservation' : String(s.contractType || 'compromis')),
    description: String(s.description || ''),
    contractDate: dateField(s.contractDate) || new Date().toISOString().slice(0, 10),
    status: String(s.status || 'en_cours'),
    sellerSignatureDate: dateField(s.sellerSignatureDate),
    sellerLegalizationNo: String(s.sellerLegalizationNo || ''),
    buyerSignatureDate: dateField(s.buyerSignatureDate),
    buyerLegalizationNo: String(s.buyerLegalizationNo || ''),
    propertyStatus: occupancyForDeal('vente', (s.property as { status?: string } | undefined)?.status || 'vendu'),
    advanceMode: String(acompte?.operationType || 'especes'),
    advanceBank: String(acompte?.bank || ''),
    advanceProof: null,
    documents: [],
  };
}

export function saleFormToCreateBody(f: SaleFormData) {
  return {
    clientId: f.clientId,
    propertyId: f.propertyId,
    salePrice: f.salePrice,
    discount: f.discount,
    advance: f.advance,
    paymentPlan: f.paymentPlan === 'echeancier' ? 'echeancier' : 'avance',
    contractType: f.contractType,
    description: f.description || null,
    coClientIds: partyIds(f),
    contractDate: f.contractDate || null,
    sellerSignatureDate: f.sellerSignatureDate || null,
    sellerLegalizationNo: f.sellerLegalizationNo || null,
    buyerSignatureDate: f.buyerSignatureDate || null,
    buyerLegalizationNo: f.buyerLegalizationNo || null,
    propertyStatus: occupancyForDeal('vente', f.propertyStatus || 'vendu'),
  };
}

export function saleFormToUpdateBody(f: SaleFormData) {
  return {
    description: f.description || null,
    coClientIds: partyIds(f),
    contractType: f.contractType,
    paymentPlan: f.paymentPlan === 'echeancier' ? 'echeancier' : 'avance',
    contractDate: f.contractDate || null,
    status: f.status,
    sellerSignatureDate: f.sellerSignatureDate || null,
    sellerLegalizationNo: f.sellerLegalizationNo || null,
    buyerSignatureDate: f.buyerSignatureDate || null,
    buyerLegalizationNo: f.buyerLegalizationNo || null,
    propertyStatus: occupancyForDeal('vente', f.propertyStatus || 'vendu'),
  };
}

export async function attachSaleCreateFiles(
  saleId: string,
  advancePaymentId: string | null | undefined,
  f: SaleFormData,
) {
  for (const file of f.documents) {
    await uploadDocument(file, {
      name: file.name,
      category: 'vente',
      entityType: 'Sale',
      entityId: saleId,
      saleId,
    });
  }
  if (f.advanceProof && advancePaymentId) {
    const fd = new FormData();
    fd.append('proof', f.advanceProof);
    await uploadForm(`/transactions/payments/${advancePaymentId}`, fd, 'PUT');
  }
}

export type SalePropertyOption = {
  id: string;
  reference: string;
  name: string;
  status: string;
  type?: string;
  paymentPlan?: string | null;
  price?: number | null;
  projectId?: string | null;
  project?: { id?: string; name?: string | null } | null;
  floor?: Parameters<typeof propertyHierarchyPath>[0];
};

function propertyOptionLabel(property: SalePropertyOption) {
  const hierarchy = propertyHierarchyPath(property.floor);
  return hierarchy ? `${property.name} — ${hierarchy}` : property.name;
}

export function SaleFormFields({
  form,
  setForm,
  properties,
  editMode,
  lockPropertyId,
  lockedPropertyLabel,
  fixedProjectId,
  fixedProjectName,
}: {
  form: SaleFormData;
  setForm: (f: SaleFormData) => void;
  clients: { id: string; reference: string; firstName: string; lastName: string }[];
  properties: SalePropertyOption[];
  editMode?: boolean;
  lockPropertyId?: string;
  lockedPropertyLabel?: string;
  /** Projet déjà connu (fiche projet) : la liste des biens reste celle de ce projet. */
  fixedProjectId?: string;
  fixedProjectName?: string;
}) {
  const { t } = useI18n();
  const [projectId, setProjectId] = useState(fixedProjectId || '');
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [projectProperties, setProjectProperties] = useState<SalePropertyOption[] | null>(null);

  useEffect(() => {
    if (fixedProjectId) setProjectId(fixedProjectId);
  }, [fixedProjectId]);

  useEffect(() => {
    if (editMode) return;
    fetchProjectList<{ id: string; name: string }>({ limit: 500, sort: 'name' })
      .then((rows) => setProjects([...rows].sort((a, b) => a.name.localeCompare(b.name, 'fr'))))
      .catch(() => setProjects([]));
  }, [editMode]);

  useEffect(() => {
    if (editMode || !projectId) {
      setProjectProperties(null);
      return;
    }
    let cancelled = false;
    fetchPropertyList<SalePropertyOption>({ projectId, limit: 500, sort: 'name' })
      .then((rows) => { if (!cancelled) setProjectProperties(rows); })
      .catch(() => { if (!cancelled) setProjectProperties([]); });
    return () => { cancelled = true; };
  }, [editMode, projectId]);

  const projectChoices = projects.some((project) => project.id === projectId) || !projectId
    ? projects
    : [{ id: projectId, name: fixedProjectName || projectId }, ...projects];

  function chooseProject(next: string) {
    if (fixedProjectId) return;
    setProjectId(next);
    if (form.propertyId) setForm({ ...form, propertyId: '' });
  }

  function applyPropertyDefaults(propertyId: string) {
    const source = projectProperties || properties;
    const p = source.find((x) => x.id === propertyId) || properties.find((x) => x.id === propertyId);
    setForm({
      ...form,
      propertyId,
      paymentPlan: p?.paymentPlan === 'echeancier' ? 'echeancier' : 'avance',
      ...(p?.price != null && !form.salePrice ? { salePrice: String(p.price) } : {}),
    });
  }

  const catalog = (projectId && projectProperties ? projectProperties : properties).filter((p) => {
    if (!(p.status === 'disponible' || p.status === 'réservé' || p.id === form.propertyId)) return false;
    if (propertyDealOf(p) !== 'vente') return false;
    const owner = p.projectId || p.project?.id || '';
    return !projectId || !owner || owner === projectId;
  });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {!editMode && (
        <>
          <div className="sm:col-span-2">
            <ClientFormPicker
              label={`${t('fields.buyer')} *`}
              required
              value={form.clientId}
              onChange={(clientId) => setForm({
                ...form,
                clientId,
                coClientId2: form.coClientId2 === clientId ? '' : form.coClientId2,
                coClientId3: form.coClientId3 === clientId ? '' : form.coClientId3,
              })}
            />
          </div>
          <Select
            className="sm:col-span-2"
            label={`${t('fields.project')} *`}
            searchable={false}
            required={!lockPropertyId}
            disabled={!!fixedProjectId}
            value={projectId}
            onChange={(e) => chooseProject(e.target.value)}
          >
            <option value="">{t('fields.selectProject')}</option>
            {projectChoices.map((project) => (
              <option key={project.id} value={project.id}>{project.name}</option>
            ))}
          </Select>
          {lockPropertyId ? (
            <div className="sm:col-span-2">
              <p className="mb-1 text-[11px] font-medium text-gic-muted">{t('fields.property')}</p>
              <p className="rounded-xl border border-gic-border bg-gray-50/80 px-3 py-2 text-[12px] font-medium">{lockedPropertyLabel || '—'}</p>
            </div>
          ) : (
            <MacSelect
              className="sm:col-span-2 mac-select-field"
              label={`${t('fields.property')} *`}
              required
              searchable
              menuZIndex={280}
              placeholder={projectId ? t('fields.selectProperty') : t('fields.selectProject')}
              value={form.propertyId}
              onChange={applyPropertyDefaults}
              options={[...(projectId ? catalog : [])]
                .sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }))
                .map((p) => ({
                value: p.id,
                label: propertyOptionLabel(p),
                keywords: [p.reference, propertyHierarchyPath(p.floor)].filter(Boolean).join(' '),
              }))}
            />
          )}
        </>
      )}
      <div className="sm:col-span-2">
        <ClientFormPicker
          label={t('fields.coBuyerOptional', { n: '2' })}
          value={form.coClientId2}
          excludeIds={[form.clientId, form.coClientId3]}
          onChange={(coClientId2) => setForm({
            ...form,
            coClientId2: coClientId2 === form.clientId ? '' : coClientId2,
            coClientId3: form.coClientId3 === coClientId2 ? '' : form.coClientId3,
          })}
        />
      </div>
      <div className="sm:col-span-2">
        <ClientFormPicker
          label={t('fields.coBuyerOptional', { n: '3' })}
          value={form.coClientId3}
          excludeIds={[form.clientId, form.coClientId2]}
          onChange={(coClientId3) => setForm({
            ...form,
            coClientId3: coClientId3 === form.clientId ? '' : coClientId3,
            coClientId2: form.coClientId2 === coClientId3 ? '' : form.coClientId2,
          })}
        />
      </div>
      <p className="sm:col-span-2 -mt-1 text-[11px] text-gic-muted">{t('fields.partyHintSale')}</p>
      <Input label={`${t('fields.salePriceMad')} *`} required type="number" min="0" value={form.salePrice} onChange={(e) => setForm({ ...form, salePrice: e.target.value })} disabled={editMode} />
      <Input label={t('fields.discountMad')} type="number" min="0" value={form.discount} onChange={(e) => setForm({ ...form, discount: e.target.value })} disabled={editMode} />
      <Select
        className="sm:col-span-2"
        label={`${t('fields.salePaymentPlan')} *`}
        required
        value={form.paymentPlan}
        onChange={(e) => setForm({ ...form, paymentPlan: e.target.value === 'echeancier' ? 'echeancier' : 'avance' })}
      >
        <option value="avance">{t('tabs.paymentByAdvance')}</option>
        <option value="echeancier">{t('tabs.paymentBySchedule')}</option>
      </Select>
      <p className="sm:col-span-2 -mt-1 text-[11px] text-gic-muted">
        {form.paymentPlan === 'echeancier' ? t('fields.salePaymentPlanScheduleHint') : t('fields.salePaymentPlanAdvanceHint')}
      </p>
      {form.paymentPlan === 'avance' && (
        <>
          <Input label={t('fields.advanceMad')} type="number" min="0" value={form.advance} onChange={(e) => setForm({ ...form, advance: e.target.value })} disabled={editMode} />
          {!editMode && (
            <p className="sm:col-span-2 -mt-1 text-[11px] text-gic-muted">{t('fields.advancePaidLater')}</p>
          )}
        </>
      )}
      {!editMode && (
        <div className="sm:col-span-2">
          <label className="mb-1 block text-[11px] font-medium text-gic-muted">{t('fields.saleDocuments')}</label>
          <p className="mb-1.5 text-[11px] text-gic-muted">{t('fields.saleDocumentsHint')}</p>
          <DocumentFileActions
            multiple
            accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx"
            inputClassName="min-w-[12rem] flex-1 text-[12px] file:mr-2 file:rounded-full file:border-0 file:bg-white file:px-3 file:py-1.5 file:text-[12px] file:font-medium file:border file:border-gic-border"
            onChange={(e) => setForm({ ...form, documents: Array.from(e.target.files || []) })}
          />
          {form.documents.length > 0 && (
            <p className="mt-1 text-[11px] text-gic-muted">{form.documents.map((f) => f.name).join(', ')}</p>
          )}
        </div>
      )}
      <Input label={t('fields.contractDate')} type="date" value={form.contractDate} onChange={(e) => setForm({ ...form, contractDate: e.target.value })} />
      <Select label={t('fields.contractType')} value={form.contractType} onChange={(e) => setForm({ ...form, contractType: e.target.value })}>
        <option value="compromis">{t('fields.compromis')}</option>
        <option value="reservation">{t('fields.reservation')}</option>
        <option value="acte">{t('fields.acteAuthentique')}</option>
      </Select>
      <Select label={t('fields.propertyStatus')} value={form.propertyStatus === 'loué' ? 'vendu' : form.propertyStatus} onChange={(e) => setForm({ ...form, propertyStatus: e.target.value })}>
        <option value="disponible">{t('status.available')}</option>
        <option value="réservé">{t('status.reserved')}</option>
        <option value="vendu">{t('status.sold')}</option>
      </Select>
      {editMode && (
        <Select label={t('fields.contractStatus')} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
          <option value="brouillon">{t('status.draft')}</option>
          <option value="signée">{t('fields.statusSigned')}</option>
          <option value="en_cours">{t('fields.statusInProgress')}</option>
          <option value="en_cours_paiement">{t('fields.statusPaymentInProgress')}</option>
          <option value="soldée">{t('fields.statusSettled')}</option>
          <option value="résiliée">{t('fields.statusResiliated')}</option>
          <option value="annulée">{t('fields.statusCancelled')}</option>
        </Select>
      )}
      <div className="sm:col-span-2">
        <Textarea
          label={t('fields.contractDescription')}
          rows={4}
          placeholder={t('fields.contractDescriptionPlaceholder')}
          value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
        />
      </div>
      <p className="sm:col-span-2 text-[10px] font-semibold uppercase text-gic-muted tracking-wide pt-1">{t('fields.sectionSignatures')}</p>
      <Input label={t('fields.sellerSignatureDate')} type="date" value={form.sellerSignatureDate} onChange={(e) => setForm({ ...form, sellerSignatureDate: e.target.value })} />
      <Input label={t('fields.sellerLegalizationNo')} value={form.sellerLegalizationNo} onChange={(e) => setForm({ ...form, sellerLegalizationNo: e.target.value })} />
      <Input label={t('fields.buyerSignatureDate')} type="date" value={form.buyerSignatureDate} onChange={(e) => setForm({ ...form, buyerSignatureDate: e.target.value })} />
      <Input label={t('fields.buyerLegalizationNo')} value={form.buyerLegalizationNo} onChange={(e) => setForm({ ...form, buyerLegalizationNo: e.target.value })} />
    </div>
  );
}
