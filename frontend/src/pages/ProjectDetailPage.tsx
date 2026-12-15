import { printFieldGrid, printTable, type PrintSection } from '../lib/printBlocks';
import { printRows } from '../lib/listPrint';
import { appAlert, appConfirm } from '../lib/dialog';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Plus, Building2, Pencil, Trash2, Printer, Home, Layers, History, Eye, TrendingUp, KeyRound, FileText, ExternalLink, Upload, MapPin, Image, HardHat, Camera, Wallet, Images, LayoutGrid, PanelTop, Info, MessageCircle, CheckCircle2, XCircle, CircleDashed, GripVertical } from 'lucide-react';
import { api, formatDate, formatDateTime, formatMad, uploadForm, uploadDocument } from '../lib/api';
import { PlaceMapLinks } from '../components/PlaceMapFields';
import { Btn, PageBackLink, Card, Input, KpiCard, MacActionBtn, Modal, StatusPill, TableWrap, Td, Textarea, Th } from '../components/ui';
import { PrintChoiceModal } from '../components/PrintChoiceModal';
import { PrintHistory, isPrintLog } from '../components/PrintHistory';
import DetailSectionNav, { DetailShell } from '../components/DetailSectionNav';
import { useI18n } from '../i18n/I18nContext';
import { partyLabel } from '../components/PartyNames';
import { DocumentFileActions } from '../components/DocumentScanner';
import { DocumentAddButton } from '../components/DocumentAddButton';
import { DocumentExpiryField } from '../components/DocumentExpiryField';
import { fileUrl, photoSrc } from '../lib/photoUrl';
import { requestPdfPreview } from '../components/PdfPreview';
import { ZoomImage } from '../components/PhotoLightbox';
import { occupancyStatusOf, openDealStatus, propertyDealLocked, propertyDealOf } from '../lib/propertyDeal';
import { propertyHierarchyPath } from '../lib/propertyHierarchy';
import {
  buildProjectDocChecklist,
  newCustomChecklistKey,
  parseDocChecklist,
  serializeDocChecklist,
  type DocChecklistConfig,
  type ProjectDocStatus,
  type ProjectDocumentRow,
} from '../lib/projectDocuments';

import {
  ProjectFormFields, emptyProjectForm, projectToForm, projectFormToBody,
  projectOwnershipLabel, clientOptionLabel, type ProjectFormData,
} from '../components/ProjectFormFields';
import {
  BienFormFields, bienFormIssueKey, emptyBienForm, bienToForm, flattenProjectFloors,
  type BienFormData, type FloorOption,
} from '../components/BienFormFields';
import { ChantierFormFields, emptyChantierForm, type ChantierFormData, type ChefOption } from '../components/ChantierFormFields';
import { omitPhotoFields, uploadEntityPhoto } from '../components/FormPhotoField';
import ConversationsPanel from '../components/ConversationsPanel';
import { SaleFormFields, emptySaleForm, saleFormToCreateBody, saleFormToUpdateBody, attachSaleCreateFiles, type SaleFormData } from '../components/SaleFormFields';
import { RentalFormFields, emptyRentalForm, rentalFormToBody, type RentalFormData } from '../components/RentalFormFields';
import VentesPage from './VentesPage';
import LocationsPage from './LocationsPage';

type Tab = 'infos' | 'galerie' | 'structure' | 'biens' | 'chantiers' | 'ventes' | 'locations' | 'documents' | 'echanges' | 'historique';

function docStateLabel(t: (k: string) => string, state: ProjectDocStatus) {
  if (state === 'valid') return t('projectDocs.stateValid');
  if (state === 'invalid') return t('projectDocs.stateInvalid');
  if (state === 'pending') return t('projectDocs.statePending');
  return t('projectDocs.stateMissing');
}

function docStateClass(state: ProjectDocStatus) {
  if (state === 'valid') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (state === 'invalid') return 'bg-red-50 text-red-700 border-red-200';
  if (state === 'pending') return 'bg-amber-50 text-amber-700 border-amber-200';
  return 'bg-gray-50 text-gic-muted border-gic-border';
}

type TrancheDraft = {
  name: string;
  blocCount: string;
  floorCount: string;
  apartmentCount: string;
  surface: string;
  maxHeight: string;
  remark: string;
};

function countLevels(lots: Array<{
  floors?: Array<{
    properties?: Array<{ surface?: number | null }>;
    _count?: { properties?: number };
  }>;
}> = []) {
  let floors = 0;
  let apartments = 0;
  let surface = 0;
  let withSurface = 0;
  for (const lot of lots) {
    for (const floor of lot.floors || []) {
      floors += 1;
      const properties = floor.properties || [];
      apartments += properties.length || floor._count?.properties || 0;
      for (const property of properties) {
        const value = Number(property.surface);
        if (Number.isFinite(value) && value > 0) {
          surface += value;
          withSurface += 1;
        }
      }
    }
  }
  return { floors, apartments, surface, withSurface };
}

function countLot(lot: {
  surface?: number | null;
  floors?: Array<{
    properties?: Array<{ surface?: number | null }>;
    _count?: { properties?: number };
  }>;
}) {
  const stats = countLevels([lot]);
  return {
    floors: stats.floors,
    apartments: stats.apartments,
    surface: stats.withSurface > 0 ? Math.round(stats.surface * 100) / 100 : lot.surface ?? null,
  };
}

function countFloor(floor: {
  surface?: number | null;
  properties?: Array<{ surface?: number | null }>;
  _count?: { properties?: number };
}) {
  const properties = floor.properties || [];
  let surface = 0;
  let withSurface = 0;
  for (const property of properties) {
    const value = Number(property.surface);
    if (Number.isFinite(value) && value > 0) {
      surface += value;
      withSurface += 1;
    }
  }
  return {
    apartments: properties.length || floor._count?.properties || 0,
    surface: withSurface > 0 ? Math.round(surface * 100) / 100 : floor.surface ?? null,
  };
}

function countBloc(bloc: {
  surface?: number | null;
  lots?: Array<{
    floors?: Array<{
      properties?: Array<{ surface?: number | null }>;
      _count?: { properties?: number };
    }>;
  }>;
}) {
  const stats = countLevels(bloc.lots || []);
  return {
    lots: (bloc.lots || []).length,
    floors: stats.floors,
    apartments: stats.apartments,
    surface: stats.withSurface > 0 ? Math.round(stats.surface * 100) / 100 : bloc.surface ?? null,
  };
}

function countTranche(tranche: {
  surface?: number | null;
  blocs?: Array<{
    lots?: Array<{
      floors?: Array<{
        properties?: Array<{ surface?: number | null }>;
        _count?: { properties?: number };
      }>;
    }>;
  }>;
}) {
  let floors = 0;
  let apartments = 0;
  let surface = 0;
  let withSurface = 0;
  for (const bloc of tranche.blocs || []) {
    const stats = countLevels(bloc.lots || []);
    floors += stats.floors;
    apartments += stats.apartments;
    surface += stats.surface;
    withSurface += stats.withSurface;
  }
  return {
    blocs: (tranche.blocs || []).length,
    floors,
    apartments,
    surface: withSurface > 0 ? Math.round(surface * 100) / 100 : tranche.surface ?? null,
  };
}

function emptyTrancheDraft(): TrancheDraft {
  return { name: '', blocCount: '', floorCount: '', apartmentCount: '', surface: '', maxHeight: '', remark: '' };
}

function trancheToDraft(tranche: {
  name?: string;
  blocCount?: number | null;
  floorCount?: number | null;
  apartmentCount?: number | null;
  surface?: number | null;
  maxHeight?: number | null;
  remark?: string | null;
}): TrancheDraft {
  const text = (value: unknown) => (value == null || value === '' ? '' : String(value));
  return {
    name: String(tranche.name || ''),
    blocCount: text(tranche.blocCount),
    floorCount: text(tranche.floorCount),
    apartmentCount: text(tranche.apartmentCount),
    surface: text(tranche.surface),
    maxHeight: text(tranche.maxHeight),
    remark: String(tranche.remark || ''),
  };
}

function levelToDraft(row: { name?: string; surface?: number | null; maxHeight?: number | null; remark?: string | null }): TrancheDraft {
  const draft = trancheToDraft(row);
  return { ...emptyTrancheDraft(), name: draft.name, surface: draft.surface, maxHeight: draft.maxHeight, remark: draft.remark };
}

export default function ProjectDetailPage() {
  const { t } = useI18n();
  const { id } = useParams();
  const navigate = useNavigate();
  const [project, setProject] = useState<any>(null);
  const [locations, setLocations] = useState<{ id: string; name: string }[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [sales, setSales] = useState<any[]>([]);
  const [rentals, setRentals] = useState<any[]>([]);
  const [documents, setDocuments] = useState<ProjectDocumentRow[]>([]);
  const [checklistConfig, setChecklistConfig] = useState<DocChecklistConfig>({ custom: [], labels: {} });
  const [docUploading, setDocUploading] = useState(false);
  const [docUploadingKey, setDocUploadingKey] = useState<string | null>(null);
  const docUploadLock = useRef(false);
  const [renameDoc, setRenameDoc] = useState<{ id: string; name: string; expiresAt: string } | null>(null);
  const [pendingDoc, setPendingDoc] = useState<{ file: File; category: string } | null>(null);
  const [pendingExpiry, setPendingExpiry] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);
  const [checklistItemModal, setChecklistItemModal] = useState<null | {
    mode: 'add' | 'rename';
    key?: string;
    label: string;
    required: boolean;
    custom: boolean;
  }>(null);
  const [checklistSaving, setChecklistSaving] = useState(false);
  const [galleryUploading, setGalleryUploading] = useState(false);
  const [tab, setTab] = useState<Tab>('infos');
  const [error, setError] = useState('');
  const [modal, setModal] = useState<{ type: string; parentId?: string; editId?: string; editName?: string } | null>(null);
  const [trancheDraft, setTrancheDraft] = useState<TrancheDraft>(emptyTrancheDraft());
  const [trancheInfoId, setTrancheInfoId] = useState<string | null>(null);
  const [dragStruct, setDragStruct] = useState<{ kind: string; id: string } | null>(null);
  const [dragOverStruct, setDragOverStruct] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteMotif, setDeleteMotif] = useState('');
  const [propertyDeleteId, setPropertyDeleteId] = useState<string | null>(null);
  const [propertyDeleteMotif, setPropertyDeleteMotif] = useState('');
  const [printOpen, setPrintOpen] = useState(false);
  const [form, setForm] = useState<ProjectFormData>(emptyProjectForm());
  const [bienOpen, setBienOpen] = useState(false);
  const [editBienId, setEditBienId] = useState<string | null>(null);
  const [bienForm, setBienForm] = useState<BienFormData>(emptyBienForm());
  const [bienError, setBienError] = useState('');
  const [bienFloors, setBienFloors] = useState<FloorOption[]>([]);
  const [bienFloorLock, setBienFloorLock] = useState<{ id: string; label: string } | null>(null);
  const [chantierOpen, setChantierOpen] = useState(false);
  const [chantierForm, setChantierForm] = useState<ChantierFormData>(emptyChantierForm());
  const [chefs, setChefs] = useState<ChefOption[]>([]);
  const [saleModalOpen, setSaleModalOpen] = useState(false);
  const [saleDetail, setSaleDetail] = useState<any>(null);
  const [saleDetailLoading] = useState(false);
  const [rentalModalOpen, setRentalModalOpen] = useState(false);
  const [rentalDetail, setRentalDetail] = useState<any>(null);
  const [rentalDetailLoading] = useState(false);
  const [saleFormOpen, setSaleFormOpen] = useState(false);
  const [saleForm, setSaleForm] = useState<SaleFormData>(emptySaleForm());
  const [saleFormError, setSaleFormError] = useState('');
  const [saleLock, setSaleLock] = useState<{ id: string; label: string } | null>(null);
  const [editSaleId, setEditSaleId] = useState<string | null>(null);
  const [rentalFormOpen, setRentalFormOpen] = useState(false);
  const [rentalForm, setRentalForm] = useState<RentalFormData>(emptyRentalForm());
  const [rentalFormError, setRentalFormError] = useState('');
  const [rentalLock, setRentalLock] = useState<{ id: string; label: string } | null>(null);
  const [editRentalId, setEditRentalId] = useState<string | null>(null);

  function load() {
    if (!id) return;
    setError('');
    api(`/immobilier/projects/${id}/tree`)
      .then(setProject)
      .catch((err) => setError(err instanceof Error ? err.message : t('common.error')));
  }

  useEffect(() => {
    if (!trancheInfoId) return;
    function onPointer(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.mac-tranche-pop') || target?.closest('.mac-tranche-open')) return;
      setTrancheInfoId(null);
    }
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [trancheInfoId]);

  function loadHistory() {
    if (!id) return;
    api(`/immobilier/projects/${id}/history`).then(setHistory).catch(() => setHistory([]));
  }

  useEffect(() => {
    load();
    api('/immobilier/locations').then(setLocations);
    api<ChefOption[]>('/chantiers/chefs').then(setChefs).catch(() => {});
  }, [id]);

  function loadDeals() {
    if (!id) return;
    api(`/immobilier/projects/${id}/sales`).then(setSales).catch(() => setSales([]));
    api(`/immobilier/projects/${id}/rentals`).then(setRentals).catch(() => setRentals([]));
  }

  useEffect(() => {
    if (!id) return;
    loadDeals();
    reloadDocuments();
  }, [id]);

  useEffect(() => {
    if (tab === 'historique') loadHistory();
    if (tab === 'documents' && id) reloadDocuments();
  }, [tab, id]);

  async function reloadDocuments() {
    if (!id) return;
    try {
      const res = await api<{ documents: ProjectDocumentRow[]; docChecklist?: string | null } | ProjectDocumentRow[]>(
        `/immobilier/projects/${id}/documents`,
      );
      if (Array.isArray(res)) {
        setDocuments(res);
      } else {
        setDocuments(res.documents || []);
        setChecklistConfig(parseDocChecklist(res.docChecklist));
      }
    } catch {
      setDocuments([]);
    }
  }

  async function saveChecklistConfig(next: DocChecklistConfig) {
    if (!id) return;
    setChecklistSaving(true);
    try {
      const updated = await api<{ docChecklist?: string | null }>(`/immobilier/projects/${id}/doc-checklist`, {
        method: 'PUT',
        body: JSON.stringify(next),
      });
      setChecklistConfig(parseDocChecklist(updated.docChecklist ?? serializeDocChecklist(next)));
      setChecklistItemModal(null);
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setChecklistSaving(false);
    }
  }

  async function submitChecklistItem(e: React.FormEvent) {
    e.preventDefault();
    if (!checklistItemModal) return;
    const label = checklistItemModal.label.trim();
    if (!label) {
      await appAlert(t('common.required'));
      return;
    }
    if (checklistItemModal.mode === 'add') {
      const key = newCustomChecklistKey();
      await saveChecklistConfig({
        ...checklistConfig,
        custom: [...checklistConfig.custom, { key, label, required: checklistItemModal.required }],
      });
      return;
    }
    const key = checklistItemModal.key;
    if (!key) return;
    if (checklistItemModal.custom) {
      await saveChecklistConfig({
        ...checklistConfig,
        custom: checklistConfig.custom.map((item) =>
          item.key === key ? { ...item, label, required: checklistItemModal.required } : item,
        ),
      });
    } else {
      await saveChecklistConfig({
        ...checklistConfig,
        labels: { ...checklistConfig.labels, [key]: label },
      });
    }
  }


  async function onGalleryUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files;
    if (!files?.length || !id) return;
    setGalleryUploading(true);
    try {
      const fd = new FormData();
      for (const f of files) fd.append('files', f);
      await uploadForm(`/immobilier/projects/${id}/images`, fd);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('msg.uploadError'));
    } finally {
      setGalleryUploading(false);
      e.target.value = '';
    }
  }

  async function deleteGalleryImage(imageId: string) {
    if (!id || !await appConfirm(t('msg.confirmDeleteImage'))) return;
    try {
      await api(`/immobilier/projects/${id}/images/${imageId}`, { method: 'DELETE' });
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function setCoverImage(imageId: string) {
    if (!id) return;
    try {
      await api(`/immobilier/projects/${id}/images/${imageId}/cover`, { method: 'POST' });
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function onDocUpload(e: React.ChangeEvent<HTMLInputElement>, category = 'projet') {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !id) return;
    setPendingDoc({ file, category });
    setPendingExpiry('');
  }

  async function savePendingDoc() {
    if (!pendingDoc || !id || docUploadLock.current) return;
    docUploadLock.current = true;
    setDocUploading(true);
    setDocUploadingKey(pendingDoc.category);
    try {
      await uploadDocument(pendingDoc.file, {
        name: pendingDoc.file.name,
        category: pendingDoc.category,
        entityType: 'Project',
        entityId: id,
        ...(pendingExpiry ? { expiresAt: pendingExpiry } : {}),
      });
      setPendingDoc(null);
      setPendingExpiry('');
      await reloadDocuments();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('msg.uploadError'));
    } finally {
      docUploadLock.current = false;
      setDocUploading(false);
      setDocUploadingKey(null);
    }
  }

  async function setDocumentStatus(docId: string, status: 'pending' | 'valid' | 'invalid') {
    try {
      await api(`/documents/${docId}`, { method: 'PUT', body: JSON.stringify({ status }) });
      await reloadDocuments();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function deleteDocument(docId: string) {
    if (!await appConfirm(t('projectDocs.confirmDelete'))) return;
    try {
      await api(`/documents/${docId}`, { method: 'DELETE' });
      await reloadDocuments();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function saveRenameDocument(e: React.FormEvent) {
    e.preventDefault();
    if (!renameDoc?.id) return;
    const name = renameDoc.name.trim();
    if (!name) {
      await appAlert(t('common.required'));
      return;
    }
    setRenameSaving(true);
    try {
      await api(`/documents/${renameDoc.id}`, {
        method: 'PUT',
        body: JSON.stringify({ name, expiresAt: renameDoc.expiresAt || null }),
      });
      setRenameDoc(null);
      await reloadDocuments();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setRenameSaving(false);
    }
  }

  function renderDocFileActions(doc: ProjectDocumentRow, state: ProjectDocStatus) {
    return (
      <div className="inline-flex items-center gap-0.5 shrink-0">
        <MacActionBtn
          icon={Eye}
          tone="blue"
          title={t('common.view')}
          onClick={() => requestPdfPreview(fileUrl(doc.path), false, doc.name)}
        />
        <MacActionBtn
          icon={Pencil}
          tone="orange"
          title={t('common.edit')}
          onClick={() => setRenameDoc({ id: doc.id, name: doc.name, expiresAt: doc.expiresAt ? doc.expiresAt.slice(0, 10) : '' })}
        />
        <MacActionBtn
          icon={Trash2}
          tone="red"
          title={t('projectDocs.delete')}
          onClick={() => deleteDocument(doc.id)}
        />
        {state !== 'valid' && (
          <MacActionBtn
            icon={CheckCircle2}
            tone="green"
            title={t('projectDocs.markValid')}
            onClick={() => setDocumentStatus(doc.id, 'valid')}
          />
        )}
      </div>
    );
  }

  const projectDocBundle = useMemo(
    () => buildProjectDocChecklist(documents, checklistConfig, (key) => t(key)),
    [documents, checklistConfig, t],
  );

  useEffect(() => {
    if (!id) return;
    setBienFloors(flattenProjectFloors(project || {}, t));
  }, [project, id, t]);

  function openCreateChantier() {
    if (!id || !project) return;
    setChantierForm({
      ...emptyChantierForm(),
      name: project.name,
      address: project.address || project.city || '',
      coordX: project.coordX || '',
      coordY: project.coordY || '',
      projectId: id,
      status: 'actif',
    });
    setChantierOpen(true);
  }

  async function saveChantier(e: React.FormEvent) {
    e.preventDefault();
    if (!id) return;
    try {
      const body = {
        name: chantierForm.name,
        address: chantierForm.address || null,
        coordX: chantierForm.coordX || null,
        coordY: chantierForm.coordY || null,
        startDate: chantierForm.startDate || null,
        endDate: chantierForm.endDate || null,
        managerName: chantierForm.managerName || null,
        managerStaffId: chantierForm.managerStaffId || null,
        workerCount: Number(chantierForm.workerCount || 0),
        remark: chantierForm.remark || null,
        status: chantierForm.status,
        projectId: id,
        budgetAchats: chantierForm.budgetAchats ? Number(chantierForm.budgetAchats) : null,
      };
      const created = await api<{ id: string }>('/chantiers', { method: 'POST', body: JSON.stringify(body) });
      await uploadEntityPhoto(`/chantiers/${created.id}/photo`, chantierForm.photoFile);
      setChantierOpen(false);
      load();
      navigate(`/chantiers/${created.id}`);
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function openCreateBien() {
    if (!id) return;
    setEditBienId(null);
    setBienFloorLock(null);
    setBienForm({ ...emptyBienForm(), projectId: id });
    setBienError('');
    setBienOpen(true);
    setTab('biens');
  }

  function openCreateBienOnFloor(floorId: string, floorLabel: string) {
    if (!id) return;
    setEditBienId(null);
    setBienFloorLock({ id: floorId, label: floorLabel });
    setBienForm({ ...emptyBienForm(), projectId: id, floorId });
    setBienError('');
    setBienOpen(true);
  }

  function openEditBien(propertyId: string, options?: { keepTab?: boolean }) {
    api(`/immobilier/properties/${propertyId}`).then((full) => {
      if (propertyDealLocked(full)) {
        appAlert(t('msg.propertyLocked'));
        return;
      }
      setEditBienId(propertyId);
      setBienFloorLock(null);
      const isRent = propertyDealOf(full) === 'location';
      const deals = (isRent ? rentals : sales) as Array<{ status?: string; client?: { id?: string }; property?: { id: string } }>;
      const linked = deals.filter((d) => d.property?.id === propertyId);
      const deal = linked.find((d) => !['résiliée', 'annulée', 'terminée'].includes(String(d.status || ''))) || linked[0];
      setBienForm({ ...bienToForm(full), clientId: deal?.client?.id || '' });
      setBienError('');
      setBienOpen(true);
      if (!options?.keepTab) setTab('biens');
    });
  }

  async function saveBien(e: React.FormEvent) {
    e.preventDefault();
    if (!id) return;
    const issue = bienFormIssueKey({ ...bienForm, projectId: id });
    if (issue) {
      setBienError(t(issue));
      return;
    }
    setBienError('');
    try {
      const fields = omitPhotoFields(bienForm);
      const body = {
        ...fields,
        projectId: id,
        surface: fields.surface ? Number(fields.surface) : null,
        rooms: fields.rooms ? Number(fields.rooms) : null,
        price: fields.price ? Number(fields.price) : null,
        floorId: fields.floorId || null,
      };
      const saved = editBienId
        ? await api<{ id: string }>(`/immobilier/properties/${editBienId}`, { method: 'PUT', body: JSON.stringify(body) })
        : await api<{ id: string }>('/immobilier/properties', { method: 'POST', body: JSON.stringify(body) });
      await uploadEntityPhoto(`/immobilier/properties/${saved.id}/photo`, bienForm.photoFile);
      setBienOpen(false);
      setEditBienId(null);
      setBienFloorLock(null);
      load();
      loadDeals();
    } catch (err) {
      setBienError(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function addOrEditLevel(e: React.FormEvent) {
    e.preventDefault();
    if (!modal) return;
    if (!trancheDraft.name.trim()) return;
    const body = modal.type === 'tranche'
      ? trancheDraft
      : {
          name: trancheDraft.name,
          surface: trancheDraft.surface,
          maxHeight: trancheDraft.maxHeight,
          remark: trancheDraft.remark,
        };
    try {
      if (modal.editId) {
        const paths: Record<string, string> = {
          tranche: `/immobilier/tranches/${modal.editId}`,
          bloc: `/immobilier/blocs/${modal.editId}`,
          lot: `/immobilier/lots/${modal.editId}`,
          floor: `/immobilier/floors/${modal.editId}`,
        };
        await api(paths[modal.type], { method: 'PUT', body: JSON.stringify(body) });
      } else {
        const paths: Record<string, string> = {
          tranche: `/immobilier/projects/${id}/tranches`,
          bloc: `/immobilier/tranches/${modal.parentId}/blocs`,
          lot: `/immobilier/blocs/${modal.parentId}/lots`,
          floor: `/immobilier/lots/${modal.parentId}/floors`,
        };
        await api(paths[modal.type], { method: 'POST', body: JSON.stringify(body) });
      }
      setModal(null);
      setTrancheDraft(emptyTrancheDraft());
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function confirmDeleteProperty() {
    if (!propertyDeleteId || !propertyDeleteMotif.trim()) return;
    try {
      await api(`/immobilier/properties/${propertyDeleteId}`, { method: 'DELETE', body: JSON.stringify({ motif: propertyDeleteMotif }) });
      setPropertyDeleteId(null);
      setPropertyDeleteMotif('');
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function placeStructureOrder(current: any, kind: string, parentId: string, list: any[]) {
    if (kind === 'tranche') return { ...current, tranches: list };
    return {
      ...current,
      tranches: (current.tranches || []).map((tranche: any) => {
        if (kind === 'bloc') return tranche.id === parentId ? { ...tranche, blocs: list } : tranche;
        return {
          ...tranche,
          blocs: (tranche.blocs || []).map((bloc: any) => {
            if (kind === 'lot') return bloc.id === parentId ? { ...bloc, lots: list } : bloc;
            return {
              ...bloc,
              lots: (bloc.lots || []).map((lot: any) => (
                kind === 'floor' && lot.id === parentId ? { ...lot, floors: list } : lot
              )),
            };
          }),
        };
      }),
    };
  }

  async function moveStructure(kind: string, parentId: string, siblings: { id: string }[], fromId: string, toId: string) {
    if (!project || fromId === toId) return;
    const list = [...siblings];
    const from = list.findIndex((row) => row.id === fromId);
    const to = list.findIndex((row) => row.id === toId);
    if (from < 0 || to < 0) return;
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item);
    setProject(placeStructureOrder(project, kind, parentId, list));
    try {
      await api(`/immobilier/projects/${id}/structure/order`, {
        method: 'PUT',
        body: JSON.stringify({ kind, parentId, ids: list.map((row) => row.id) }),
      });
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
      load();
    }
  }

  function structureGrip(kind: string, idValue: string) {
    return (
      <span
        className="mac-task-grip"
        draggable
        title={t('detail.dragTaskOrder')}
        onDragStart={(e) => {
          e.stopPropagation();
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', `${kind}:${idValue}`);
          setDragStruct({ kind, id: idValue });
        }}
        onDragEnd={() => { setDragStruct(null); setDragOverStruct(null); }}
      >
        <GripVertical size={16} strokeWidth={2.15} />
      </span>
    );
  }

  function structureDrop(kind: string, rowId: string, parentId: string, siblings: { id: string }[]) {
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!dragStruct || dragStruct.kind !== kind || dragStruct.id === rowId) return;
        e.preventDefault();
        e.stopPropagation();
        setDragOverStruct(rowId);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const raw = e.dataTransfer.getData('text/plain');
        const splitAt = raw.indexOf(':');
        const fromKind = splitAt >= 0 ? raw.slice(0, splitAt) : '';
        const fromId = splitAt >= 0 ? raw.slice(splitAt + 1) : '';
        if (fromKind === kind && fromId) moveStructure(kind, parentId, siblings, fromId, rowId);
        setDragStruct(null);
        setDragOverStruct(null);
      },
    };
  }

  const lockedPropertyIds = new Set(
    [...sales, ...rentals]
      .filter((row) => openDealStatus(row.status) && row.property?.id)
      .map((row) => String(row.property.id)),
  );

  function propertyUnit(p: { id: string; reference: string; name: string; status: string; floor?: Parameters<typeof propertyHierarchyPath>[0] }, tone: 'emerald' | 'amber') {
    const hierarchy = propertyHierarchyPath(p.floor);
    return (
      <div key={p.id} className="mac-structure-unit">
        <button type="button" className="mac-structure-unit-open" onClick={() => navigate(`/biens/${p.id}`)}>
          <Home size={12} className={`shrink-0 ${tone === 'amber' ? 'text-amber-600' : 'text-emerald-600'}`} />
          <span className="mac-structure-unit-ref">{p.reference}</span>
          <span className="min-w-0">
            <span className="mac-structure-unit-name truncate block">{p.name}</span>
            {hierarchy ? <span className="block truncate text-[10px] text-gic-muted">{hierarchy}</span> : null}
          </span>
          <StatusPill status={p.status} quiet />
        </button>
        {!lockedPropertyIds.has(p.id) && (
          <button
            type="button"
            className="mac-structure-unit-edit"
            title={t('common.edit')}
            onClick={() => openEditBien(p.id, { keepTab: true })}
          >
            <Pencil size={13} />
          </button>
        )}
        <button
          type="button"
          className="mac-structure-unit-delete"
          title={t('common.delete')}
          onClick={() => { setPropertyDeleteId(p.id); setPropertyDeleteMotif(''); }}
        >
          <Trash2 size={13} />
        </button>
      </div>
    );
  }

  async function deleteLevel(type: string, levelId: string) {
    if (!await appConfirm(t('msg.confirmDeleteElement'))) return;
    const paths: Record<string, string> = {
      tranche: `/immobilier/tranches/${levelId}`,
      bloc: `/immobilier/blocs/${levelId}`,
      lot: `/immobilier/lots/${levelId}`,
      floor: `/immobilier/floors/${levelId}`,
    };
    try {
      await api(paths[type], { method: 'DELETE' });
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function openEditProject() {
    if (!project) return;
    setForm(projectToForm(project));
    setEditOpen(true);
  }

  async function saveProject(e: React.FormEvent) {
    e.preventDefault();
    if (form.ownershipType === 'client' && !form.clientId) {
      await appAlert(`${t('fields.selectClient')}.`);
      return;
    }
    try {
      await api(`/immobilier/projects/${id}`, {
        method: 'PUT',
        body: JSON.stringify(projectFormToBody(form)),
      });
      await uploadEntityPhoto(`/immobilier/projects/${id}/photo`, form.photoFile);
      setEditOpen(false);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function confirmDeleteProject() {
    if (!deleteMotif.trim()) return;
    try {
      await api(`/immobilier/projects/${id}`, { method: 'DELETE', body: JSON.stringify({ motif: deleteMotif }) });
      navigate('/projets');
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function saveProjectSale(e: React.FormEvent) {
    e.preventDefault();
    setSaleFormError('');
    try {
      if (editSaleId) {
        await api(`/transactions/sales/${editSaleId}`, {
          method: 'PUT',
          body: JSON.stringify(saleFormToUpdateBody(saleForm)),
        });
      } else {
        const created = await api<{ id: string; advancePaymentId?: string | null }>('/transactions/sales', {
          method: 'POST',
          body: JSON.stringify(saleFormToCreateBody(saleForm)),
        });
        await attachSaleCreateFiles(created.id, created.advancePaymentId, saleForm);
      }
      setSaleFormOpen(false);
      setSaleLock(null);
      setEditSaleId(null);
      load();
      loadDeals();
    } catch (err) {
      setSaleFormError(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function saveProjectRental(e: React.FormEvent) {
    e.preventDefault();
    setRentalFormError('');
    try {
      if (editRentalId) {
        await api(`/transactions/rentals/${editRentalId}`, {
          method: 'PUT',
          body: JSON.stringify(rentalFormToBody(rentalForm, true)),
        });
      } else {
        await api('/transactions/rentals', {
          method: 'POST',
          body: JSON.stringify(rentalFormToBody(rentalForm)),
        });
      }
      setRentalFormOpen(false);
      setRentalLock(null);
      setEditRentalId(null);
      load();
      loadDeals();
    } catch (err) {
      setRentalFormError(err instanceof Error ? err.message : t('common.error'));
    }
  }



  function openPrint() {
    if (!project) return;
    loadHistory();
    setPrintOpen(true);
  }

  function printBiens() {
    if (!project) return;
    const properties = project.properties || [];
    printRows({
      title: `${project.name || t('pages.projects')} — ${t('tabs.properties')}`,
      subtitle: project.reference || '',
      projectId: id,
      columns: [
        { label: t('columns.reference'), value: (p: any) => p.reference || '' },
        {
          label: t('columns.contractRef'),
          value: (p: any) => {
            const isRent = propertyDealOf(p) === 'location';
            const deals = (isRent ? rentals : sales) as Array<{ reference?: string; status?: string; property?: { id: string } }>;
            const linked = deals.filter((deal) => deal.property?.id === p.id);
            const deal = linked.find((item) => !['résiliée', 'annulée', 'terminée'].includes(String(item.status || ''))) || linked[0];
            return deal?.reference || '';
          },
        },
        { label: t('columns.designation'), value: (p: any) => p.name || '' },
        { label: t('fields.hierarchy'), value: (p: any) => propertyHierarchyPath(p.floor) },
        { label: t('columns.type'), value: (p: any) => (propertyDealOf(p) === 'location' ? t('fields.rental') : t('fields.sale')) },
        { label: t('columns.status'), value: (p: any) => occupancyStatusOf(p) },
        { label: t('columns.price'), value: (p: any) => formatMad(p.price), align: 'right' as const },
      ],
      rows: properties,
    });
  }

  const imageCount = project?.images?.length ?? project?._count?.images ?? 0;
  const chantierCount = project?.chantiers?.length ?? 0;
  const placeCoords = {
    coordX: project?.coordX || project?.location?.coordX || '',
    coordY: project?.coordY || project?.location?.coordY || '',
  };
  const chipLabels: Partial<Record<Tab, string>> = {
    biens: `${t('tabs.properties')} (${project?.properties?.length ?? 0})`,
    galerie: `${t('tabs.gallery')} (${imageCount})`,
    chantiers: `${t('nav.sites')} (${chantierCount})`,
    ventes: `${t('tabs.sales')} (${(project?.properties || []).filter((p: { type?: string; status?: string }) => propertyDealOf(p) === 'vente').length})`,
    locations: `${t('tabs.rentals')} (${rentals.length})`,
  };

  if (!project && !error) return <p className="text-[12px] text-gic-muted p-6">{t('common.loading')}</p>;

  if (error && !project) {
    return (
      <Card className="border-gic-coral/40">
        <p className="text-[12px] text-gic-coral">{error}</p>
        <PageBackLink fallbackTo="/projets" className="mt-2" />
      </Card>
    );
  }

  const byStatus: Record<string, number> = {};
  for (const p of project.properties || []) {
    byStatus[p.status] = (byStatus[p.status] || 0) + 1;
  }

  const totalValue = (project.properties || []).reduce((s: number, p: any) => s + Number(p.price || 0), 0);
  const encaissé = sales.reduce((s, sale) => s + Number(sale.totalPaid || 0), 0);
  const resteVentes = sales.reduce((s, sale) => s + Number(sale.remaining || 0), 0);

  const dispoCount = (project.properties || []).filter((p: { status: string }) => p.status === 'disponible').length;
  const unassignedProperties = (project.properties || []).filter((p: { floorId?: string | null }) => !p.floorId);
  const linkedChantier = (project.chantiers || [])[0] as { id: string; name: string } | undefined;

  function goToProjectChantier() {
    if (linkedChantier) {
      navigate(`/chantiers/${linkedChantier.id}`);
    } else {
      openCreateChantier();
    }
  }

  function handleQuickChip(t: Tab) {
    if (t === 'chantiers') {
      goToProjectChantier();
      return;
    }
    setTab(t);
  }

  return (
    <div className="space-y-0">
      <div className="mac-detail-hero">
        <PageBackLink fallbackTo="/projets" />
        <div className="mac-detail-hero-main">
          <div className="mac-detail-photo mac-project-cover">
            {project.photo ? (
              <ZoomImage
                src={photoSrc(project.photo) || ''}
                alt={project.name}
                onError={(e) => {
                  (e.currentTarget as HTMLImageElement).style.display = 'none';
                  const fb = e.currentTarget.nextElementSibling as HTMLElement | null;
                  if (fb) fb.style.display = 'flex';
                }}
              />
            ) : null}
            <div
              className="mac-detail-photo-fallback"
              style={project.photo ? { display: 'none' } : undefined}
            >
              <Building2 size={28} />
            </div>
            <label className="mac-detail-photo-cam" title={t('actions.addImages')}>
              <Camera size={12} strokeWidth={2} />
              <input type="file" className="hidden" accept=".jpg,.jpeg,.png,.webp" multiple onChange={onGalleryUpload} disabled={galleryUploading} />
            </label>
          </div>
          <div className="min-w-0">
            <p className="mac-detail-eyebrow">{t('detail.project360')}</p>
            <h1 className="mac-detail-name truncate">{project.name}</h1>
            <p className="mac-detail-meta">
              {project.reference || '—'} · {project.city || '—'} · {project.location?.name || 'Sans zone catalogue'}
            </p>
            {project.address && (
              <p className="text-[11px] text-gic-muted mt-1 flex items-start gap-1">
                <MapPin size={12} className="shrink-0 mt-0.5" />
                <span className="truncate">{project.address}</span>
              </p>
            )}
            <PlaceMapLinks coordX={placeCoords.coordX} coordY={placeCoords.coordY} address={project.address} city={project.city} name={project.name} />
            <div className="flex flex-wrap gap-1.5 mt-2">
              <StatusPill status={project.status} />
              <span className={`mac-chip ${project.ownershipType === 'client' ? 'mac-chip-orange' : 'mac-chip-blue'}`}>
                {projectOwnershipLabel(project.ownershipType, t)}
              </span>
              {project.client && (
                <Link to={`/clients/${project.client.id}`} className="mac-chip mac-chip-gray hover:opacity-80">
                  {clientOptionLabel(project.client)}
                </Link>
              )}
            </div>
            <div className="flex flex-wrap gap-1 mt-2">
              {(['biens', 'galerie', 'chantiers', 'ventes', 'locations'] as Tab[]).map((tabId) => (
                <button
                  key={tabId}
                  type="button"
                  className={`mac-chip hover:opacity-90 ${
                    tabId === 'chantiers' && chantierCount > 0 ? 'mac-chip-orange' : 'mac-chip-gray hover:bg-gray-200/80'
                  }`}
                  onClick={() => handleQuickChip(tabId)}
                >
                  {tabId === 'chantiers'
                    ? linkedChantier
                      ? `${t('nav.sites')} — ${linkedChantier.name}`
                      : `${t('nav.sites')} (0)`
                    : chipLabels[tabId]}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="mac-page-actions">
          <Btn variant="secondary" icon={Printer} onClick={openPrint}>{t('common.print')}</Btn>
          <div className="mac-action-group ml-0.5">
            <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={openEditProject} />
            <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => { setDeleteOpen(true); setDeleteMotif(''); }} />
          </div>
                 </div>
      </div>

      <div className="mac-kpi-grid mb-4">
        <KpiCard title={t('fields.tranche')} value={project.tranches?.length ?? 0} icon={Layers} tone="violet" />
        <KpiCard title={t('tabs.properties')} value={project.properties?.length ?? 0} icon={Home} tone="emerald" delta={`${dispoCount} ${t('status.available').toLowerCase()}.`} deltaTone="muted" />
        <KpiCard title={t('detail.patrimonialStructure')} value={formatMad(totalValue)} icon={TrendingUp} tone="amber" />
        <KpiCard title={t('fields.collected')} value={formatMad(encaissé)} icon={Wallet} tone="emerald" />
        <KpiCard title={t('fields.remaining')} value={formatMad(resteVentes)} icon={Wallet} tone="coral" />
      </div>

      <DetailShell
        nav={
          <DetailSectionNav
            active={tab}
            onChange={(id) => setTab(id as Tab)}
            ariaLabel={t('detail.sectionsProjectAria')}
            groups={[
              {
                id: 'pilotage',
                label: t('tabs.pilotage'),
                items: [
                  { id: 'infos', label: t('tabs.informations'), icon: Info },
                  { id: 'chantiers', label: t('nav.sites'), icon: HardHat, badge: chantierCount || undefined },
                ],
              },
              {
                id: 'immobilier',
                label: t('tabs.realEstate'),
                items: [
                  { id: 'structure', label: t('tabs.structure'), icon: Layers },
                  { id: 'biens', label: t('tabs.properties'), icon: Home, badge: project.properties?.length ?? 0 },
                  { id: 'ventes', label: t('tabs.sales'), icon: Building2, badge: (project.properties || []).filter((p: { type?: string; status?: string }) => propertyDealOf(p) === 'vente').length },
                  { id: 'locations', label: t('tabs.rentals'), icon: KeyRound, badge: rentals.length },
                ],
              },
              {
                id: 'medias',
                label: t('tabs.media'),
                items: [
                  { id: 'galerie', label: t('tabs.gallery'), icon: Images, badge: imageCount },
                  { id: 'documents', label: t('tabs.documents'), icon: FileText, badge: `${projectDocBundle.stats.valid}/${projectDocBundle.stats.required}` },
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
        {tab === 'chantiers' && (
          <div className="mt-2">
            {(project.chantiers || []).length === 0 ? (
              <div className="py-8 text-center">
                <p className="text-[12px] text-gic-muted">{t('msg.emptySites')}</p>
                <Btn icon={Plus} className="mt-3" onClick={openCreateChantier}>{t('actions.newSite')}</Btn>
              </div>
            ) : (
              <TableWrap mac>
                <thead>
                  <tr>
                    <Th mac>{t('columns.name')}</Th>
                    <Th mac>{t('columns.progress')}</Th>
                    <Th mac>{t('columns.staff')}</Th>
                    <Th mac>{t('columns.purchases')}</Th>
                    <Th mac>{t('tabs.equipment')}</Th>
                  </tr>
                </thead>
                <tbody>
                  {(project.chantiers || []).map((ch: any) => (
                    <tr key={ch.id}>
                      <Td mac><Link to={`/chantiers/${ch.id}`} className="mac-table-ref">{ch.name}</Link></Td>
                      <Td mac>{Math.round(ch.progressPct || 0)}%</Td>
                      <Td mac>{ch._count?.assignments ?? 0}</Td>
                      <Td mac>{ch._count?.purchases ?? 0}</Td>
                      <Td mac>{ch._count?.enginAssignments ?? 0}</Td>
                    </tr>
                  ))}
                </tbody>
              </TableWrap>
            )}
          </div>
        )}
        {tab === 'infos' && (
          <div className="mt-1">
            <div className="grid sm:grid-cols-2 gap-4 text-[12px]">
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.reference')}</p>
                <p className="font-medium">{project.reference || '—'}</p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.projectType')}</p>
                <p className="font-medium">{projectOwnershipLabel(project.ownershipType, t)}</p>
              </div>
              {project.ownershipType === 'client' && (
                <div>
                  <p className="text-[10px] text-gic-muted uppercase">{t('fields.client')}</p>
                  {project.client ? (
                    <Link to={`/clients/${project.client.id}`} className="font-medium text-gic-violet hover:underline">
                      {clientOptionLabel(project.client)}
                    </Link>
                  ) : (
                    <p>—</p>
                  )}
                </div>
              )}
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.city')}</p>
                <p className="font-medium">{project.city || '—'}</p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.siteManagerAccount')}</p>
                <p className="font-medium">
                  {project.managerStaff
                    ? `${project.managerStaff.firstName || ''} ${project.managerStaff.lastName || ''}`.trim()
                    : '—'}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.geoZone')}</p>
                <p className="font-medium">{project.location?.name || '—'}</p>
              </div>
              <div className="sm:col-span-2">
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.projectAddress')}</p>
                <p className="font-medium">{project.address || '—'}</p>
                <PlaceMapLinks coordX={placeCoords.coordX} coordY={placeCoords.coordY} address={project.address} city={project.city} name={project.name} />
              </div>
              <div className="sm:col-span-2">
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.description')}</p>
                <p className="text-gic-muted">{project.description || '—'}</p>
              </div>
              <div className="sm:col-span-2">
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.remark')}</p>
                <p className="text-gic-muted">{project.remark || '—'}</p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.createdAt')}</p>
                <p>{formatDate(project.createdAt)}</p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('tabs.properties')}</p>
                <div className="flex flex-wrap gap-1 mt-1">
                  {Object.entries(byStatus).map(([st, n]) => (
                    <span key={st} className="text-[11px]"><StatusPill status={st} /> × {n}</span>
                  ))}
                  {!Object.keys(byStatus).length && <span className="text-gic-muted">{t('msg.emptyProperties')}</span>}
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'galerie' && (
          <div className="mt-1">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
              <p className="text-[12px] text-gic-muted flex items-center gap-1.5">
                <Images size={14} /> {imageCount} image(s) — plans, vues, photos du site
              </p>
              <label className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium bg-white border border-gic-border cursor-pointer hover:bg-gray-50">
                <Upload size={14} />
                {galleryUploading ? t('auth.sending') : t('actions.addImages')}
                <input type="file" className="hidden" accept=".jpg,.jpeg,.png,.webp" multiple onChange={onGalleryUpload} disabled={galleryUploading} />
              </label>
            </div>
            {(project.images || []).length === 0 ? (
              <p className="text-[12px] text-gic-muted py-6 text-center">{t('msg.emptySitePhotos')}</p>
            ) : (
              <div className="mac-project-gallery">
                {(project.images || []).map((img: { id: string; path: string }) => (
                  <div key={img.id} className={`mac-project-gallery-item${project.photo === img.path ? ' mac-project-gallery-cover' : ''}`}>
                    {img.path.endsWith('.pdf') ? (
                      <a href={img.path} target="_blank" rel="noreferrer" className="mac-project-gallery-pdf">
                        <FileText size={24} />
                        <span>PDF</span>
                      </a>
                    ) : (
                      <ZoomImage src={fileUrl(img.path)} alt={project.name} />
                    )}
                    <div className="mac-project-gallery-actions">
                      {project.photo !== img.path && (
                        <button type="button" className="mac-project-gallery-btn" onClick={() => setCoverImage(img.id)} title={t('common.view')}>
                          <Image size={12} />
                        </button>
                      )}
                      <button type="button" className="mac-project-gallery-btn mac-project-gallery-btn-danger" onClick={() => deleteGalleryImage(img.id)} title={t('common.delete')}>
                        <Trash2 size={12} />
                      </button>
                    </div>
                    {project.photo === img.path && <span className="mac-project-gallery-badge">{t('fields.cover')}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

      {tab === 'structure' && (
        <div className="mt-1">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Building2 size={16} /> {t('detail.patrimonialStructure')}
            </h2>
            <div className="flex flex-wrap gap-2">
              <Btn icon={Plus} onClick={() => { setTrancheDraft(emptyTrancheDraft()); setModal({ type: 'tranche' }); }}>{t('actions.addTranche')}</Btn>
              <Btn variant="secondary" icon={Printer} onClick={openPrint}>{t('actions.printStructure')}</Btn>
            </div>
          </div>

          <div className="mac-structure-tree">
            {(project.tranches || []).map((tranche: any) => {
              const stats = countTranche(tranche);
              return (
              <div key={tranche.id} className="mac-structure-node mac-structure-node-tranche">
                <div className={`mac-structure-row${dragOverStruct === tranche.id ? ' mac-task-row-over' : ''}`} {...structureDrop('tranche', tranche.id, id || '', project.tranches || [])}>
                  <div className="mac-structure-label">
                    {structureGrip('tranche', tranche.id)}
                    <span className="mac-structure-badge mac-structure-badge-violet">
                      <Layers size={11} /> {t('fields.tranche')}
                    </span>
                    <button
                      type="button"
                      className="mac-tranche-open"
                      onClick={() => setTrancheInfoId((current) => current === tranche.id ? null : tranche.id)}
                    >
                      <span className="mac-structure-name">{tranche.name}</span>
                    </button>
                    {trancheInfoId === tranche.id && (
                      <div className="mac-tranche-pop" role="dialog">
                        <p className="mac-tranche-pop-title">{tranche.name}</p>
                        <p><span>{t('fields.blocCount')}</span> {stats.blocs}</p>
                        <p><span>{t('fields.floorCount')}</span> {stats.floors}</p>
                        <p><span>{t('fields.apartmentCount')}</span> {stats.apartments}</p>
                        <p><span>{t('fields.surface')}</span> {stats.surface != null ? `${stats.surface} m²` : '—'}</p>
                        <p><span>{t('fields.maxHeight')}</span> {tranche.maxHeight != null ? `${tranche.maxHeight} m` : '—'}</p>
                        <p><span>{t('fields.remarks')}</span> {tranche.remark || '—'}</p>
                      </div>
                    )}
                  </div>
                  <div className="mac-structure-actions">
                    <button type="button" className="mac-structure-add" onClick={() => { setTrancheDraft(emptyTrancheDraft()); setModal({ type: 'bloc', parentId: tranche.id }); }}>
                      <Plus size={12} strokeWidth={2.5} /> {t('fields.bloc')}
                    </button>
                    <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => { setTrancheDraft(trancheToDraft(tranche)); setModal({ type: 'tranche', editId: tranche.id }); }} />
                    <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => deleteLevel('tranche', tranche.id)} />
                  </div>
                </div>

                <div className="mac-structure-children">
                  {(tranche.blocs || []).map((b: any) => {
                    const blocStats = countBloc(b);
                    return (
                    <div key={b.id} className="mac-structure-node mac-structure-node-bloc">
                      <div className={`mac-structure-row${dragOverStruct === b.id ? ' mac-task-row-over' : ''}`} {...structureDrop('bloc', b.id, tranche.id, tranche.blocs || [])}>
                        <div className="mac-structure-label">
                          {structureGrip('bloc', b.id)}
                          <span className="mac-structure-badge mac-structure-badge-gray">
                            <Building2 size={11} /> {t('fields.bloc')}
                          </span>
                          <button
                            type="button"
                            className="mac-tranche-open"
                            onClick={() => setTrancheInfoId((current) => current === b.id ? null : b.id)}
                          >
                            <span className="mac-structure-name">{b.name}</span>
                          </button>
                          {trancheInfoId === b.id && (
                            <div className="mac-tranche-pop" role="dialog">
                              <p className="mac-tranche-pop-title">{b.name}</p>
                              <p><span>{t('fields.lotCount')}</span> {blocStats.lots}</p>
                              <p><span>{t('fields.floorCount')}</span> {blocStats.floors}</p>
                              <p><span>{t('fields.apartmentCount')}</span> {blocStats.apartments}</p>
                              <p><span>{t('fields.surface')}</span> {blocStats.surface != null ? `${blocStats.surface} m²` : '—'}</p>
                              <p><span>{t('fields.maxHeight')}</span> {b.maxHeight != null ? `${b.maxHeight} m` : '—'}</p>
                              <p><span>{t('fields.remarks')}</span> {b.remark || '—'}</p>
                            </div>
                          )}
                        </div>
                        <div className="mac-structure-actions">
                          <button type="button" className="mac-structure-add" onClick={() => { setTrancheDraft(emptyTrancheDraft()); setModal({ type: 'lot', parentId: b.id }); }}>
                            <Plus size={12} strokeWidth={2.5} /> {t('fields.lot')}
                          </button>
                          <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => { setTrancheDraft(levelToDraft(b)); setModal({ type: 'bloc', editId: b.id }); }} />
                          <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => deleteLevel('bloc', b.id)} />
                        </div>
                      </div>

                      <div className="mac-structure-children">
                        {(b.lots || []).map((l: any) => {
                          const lotStats = countLot(l);
                          return (
                          <div key={l.id} className="mac-structure-node mac-structure-node-lot">
                            <div className={`mac-structure-row${dragOverStruct === l.id ? ' mac-task-row-over' : ''}`} {...structureDrop('lot', l.id, b.id, b.lots || [])}>
                              <div className="mac-structure-label">
                                {structureGrip('lot', l.id)}
                                <span className="mac-structure-badge mac-structure-badge-gray">
                                  <LayoutGrid size={11} /> {t('fields.lot')}
                                </span>
                                <button
                                  type="button"
                                  className="mac-tranche-open"
                                  onClick={() => setTrancheInfoId((current) => current === l.id ? null : l.id)}
                                >
                                  <span className="mac-structure-name">{l.name}</span>
                                </button>
                                {trancheInfoId === l.id && (
                                  <div className="mac-tranche-pop" role="dialog">
                                    <p className="mac-tranche-pop-title">{l.name}</p>
                                    <p><span>{t('fields.floorCount')}</span> {lotStats.floors}</p>
                                    <p><span>{t('fields.apartmentCount')}</span> {lotStats.apartments}</p>
                                    <p><span>{t('fields.surface')}</span> {lotStats.surface != null ? `${lotStats.surface} m²` : '—'}</p>
                                    <p><span>{t('fields.maxHeight')}</span> {l.maxHeight != null ? `${l.maxHeight} m` : '—'}</p>
                                    <p><span>{t('fields.remarks')}</span> {l.remark || '—'}</p>
                                  </div>
                                )}
                              </div>
                              <div className="mac-structure-actions">
                                <button type="button" className="mac-structure-add" onClick={() => { setTrancheDraft(emptyTrancheDraft()); setModal({ type: 'floor', parentId: l.id }); }}>
                                  <Plus size={12} strokeWidth={2.5} /> {t('fields.floor')}
                                </button>
                                <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => { setTrancheDraft(levelToDraft(l)); setModal({ type: 'lot', editId: l.id }); }} />
                                <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => deleteLevel('lot', l.id)} />
                              </div>
                            </div>

                            <div className="mac-structure-children">
                              {(l.floors || []).map((f: any) => {
                                const floorLabel = `${tranche.name} › ${b.name} › ${l.name} › ${f.name}`;
                                const floorStats = countFloor(f);
                                return (
                                  <div key={f.id} className="mac-structure-node mac-structure-node-floor">
                                    <div className={`mac-structure-row${dragOverStruct === f.id ? ' mac-task-row-over' : ''}`} {...structureDrop('floor', f.id, l.id, l.floors || [])}>
                                      <div className="mac-structure-label">
                                        {structureGrip('floor', f.id)}
                                        <span className="mac-structure-badge mac-structure-badge-gray">
                                          <PanelTop size={11} /> {t('fields.floor')}
                                        </span>
                                        <button
                                          type="button"
                                          className="mac-tranche-open"
                                          onClick={() => setTrancheInfoId((current) => current === f.id ? null : f.id)}
                                        >
                                          <span className="mac-structure-name">{f.name}</span>
                                        </button>
                                        {floorStats.apartments > 0 && (
                                          <span className="mac-structure-count">{floorStats.apartments} appart.</span>
                                        )}
                                        {trancheInfoId === f.id && (
                                          <div className="mac-tranche-pop" role="dialog">
                                            <p className="mac-tranche-pop-title">{f.name}</p>
                                            <p><span>{t('fields.apartmentCount')}</span> {floorStats.apartments}</p>
                                            <p><span>{t('fields.surface')}</span> {floorStats.surface != null ? `${floorStats.surface} m²` : '—'}</p>
                                            <p><span>{t('fields.maxHeight')}</span> {f.maxHeight != null ? `${f.maxHeight} m` : '—'}</p>
                                            <p><span>{t('fields.remarks')}</span> {f.remark || '—'}</p>
                                          </div>
                                        )}
                                      </div>
                                      <div className="mac-structure-actions">
                                        <button type="button" className="mac-structure-add mac-structure-add-emerald" onClick={() => openCreateBienOnFloor(f.id, floorLabel)}>
                                          <Plus size={12} strokeWidth={2.5} /> {t('actions.newApartment')}
                                        </button>
                                        <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => { setTrancheDraft(levelToDraft(f)); setModal({ type: 'floor', editId: f.id }); }} />
                                        <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => deleteLevel('floor', f.id)} />
                                      </div>
                                    </div>

                                    {(f.properties || []).length > 0 && (
                                      <div className="mac-structure-units">
                                        {(f.properties || []).map((p: { id: string; reference: string; name: string; status: string }) => propertyUnit(p, 'emerald'))}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                          );
                        })}
                      </div>
                    </div>
                    );
                  })}
                </div>
              </div>
              );
            })}
            {!project.tranches?.length && (
              <div className="mac-structure-empty">
                <Layers size={28} className="text-gic-muted opacity-40" />
                <p className="text-[12px] text-gic-muted mt-2">{t('msg.emptyTranchesHint')}</p>
                <Btn icon={Plus} className="mt-3" onClick={() => { setTrancheDraft(emptyTrancheDraft()); setModal({ type: 'tranche' }); }}>{t('actions.addTranche')}</Btn>
              </div>
            )}
          </div>

          {unassignedProperties.length > 0 && (
            <div className="mac-structure-unassigned mt-4">
              <div className="mac-structure-unassigned-head">
                <div>
                  <p className="text-[11px] font-semibold text-gic-ink flex items-center gap-1.5">
                    <Home size={14} className="text-amber-600" />
                    Biens sans étage ({unassignedProperties.length})
                  </p>
                  <p className="text-[10px] text-gic-muted mt-0.5">
                    Non rattachés à la hiérarchie — assignez un étage ou gérez-les ici
                  </p>
                </div>
                <Btn icon={Plus} variant="secondary" onClick={openCreateBien}>{t('actions.newProperty')}</Btn>
              </div>
              <div className="mac-structure-units mac-structure-unassigned-list">
                {unassignedProperties.map((p: { id: string; reference: string; name: string; status: string }) => propertyUnit(p, 'amber'))}
              </div>
            </div>
          )}
        </div>
      )}

      {tab === 'biens' && (
        <div className="mt-1">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold">{t('detail.projectProperties')}</h2>
            <div className="flex flex-wrap gap-2">
              <Btn
                variant="secondary"
                icon={Printer}
                onClick={printBiens}
                disabled={(project.properties || []).length === 0}
              >
                {t('actions.printProperties')}
              </Btn>
              <Btn icon={Plus} onClick={openCreateBien}>{t('actions.newProperty')}</Btn>
            </div>
          </div>
          {(project.properties || []).length === 0 ? (
            <div className="py-6 text-center">
              <p className="text-[12px] text-gic-muted mb-3">{t('msg.emptyProperties')}</p>
              <Btn icon={Plus} onClick={openCreateBien}>{t('actions.newProperty')}</Btn>
            </div>
          ) : (
            <TableWrap mac>
              <thead>
                <tr>
                  <Th mac>{t('columns.reference')}</Th>
                  <Th mac>{t('columns.contractRef')}</Th>
                  <Th mac>{t('columns.designation')}</Th>
                  <Th mac>{t('fields.hierarchy')}</Th>
                  <Th mac>{t('columns.type')}</Th>
                  <Th mac>{t('columns.status')}</Th>
                  <Th mac>{t('columns.price')}</Th>
                  <Th mac className="mac-th-actions" aria-label={t('common.actions')} />
                </tr>
              </thead>
              <tbody>
                {(project.properties || []).map((p: any) => {
                  const isRent = propertyDealOf(p) === 'location';
                  const deals = (isRent ? rentals : sales) as Array<{ id: string; reference: string; status?: string; property?: { id: string } }>;
                  const linked = deals.filter((d) => d.property?.id === p.id);
                  const deal = linked.find((d) => !['résiliée', 'annulée', 'terminée'].includes(String(d.status || ''))) || linked[0];
                  const dealLocked = linked.some((d) => !['résiliée', 'annulée', 'terminée'].includes(String(d.status || '')));
                  return (
                  <tr key={p.id} className="cursor-pointer hover:bg-gray-50/60" onClick={() => (dealLocked ? navigate(`/biens/${p.id}`) : openEditBien(p.id))}>
                    <Td mac className="font-medium text-gic-violet">{p.reference}</Td>
                    <Td mac>
                      {deal ? (
                        <Link
                          to={isRent ? `/locations/${deal.id}` : `/ventes/${deal.id}`}
                          className="mac-table-ref"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {deal.reference}
                        </Link>
                      ) : (
                        <span className="text-gic-muted">—</span>
                      )}
                    </Td>
                    <Td mac>
                      {p.name}
                      {propertyHierarchyPath(p.floor) ? (
                        <span className="mt-0.5 block truncate text-[11px] font-normal text-gic-muted">{propertyHierarchyPath(p.floor)}</span>
                      ) : null}
                    </Td>
                    <Td mac className="mac-table-muted">{propertyHierarchyPath(p.floor) || '—'}</Td>
                    <Td mac>
                      <StatusPill status={propertyDealOf(p) === 'location' ? 'à louer' : 'à vendre'} quiet />
                    </Td>
                    <Td mac><StatusPill status={occupancyStatusOf(p)} quiet /></Td>
                    <Td mac>{formatMad(p.price)}</Td>
                    <Td mac className="mac-td-actions">
                      <div className="mac-actions" onClick={(e) => e.stopPropagation()}>
                        {!dealLocked && <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => openEditBien(p.id)} />}
                        <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} onClick={() => { setPropertyDeleteId(p.id); setPropertyDeleteMotif(''); }} />
                        <Link to={`/biens/${p.id}`} title={t('actions.openFiche')} className="mac-action-btn mac-action-btn-blue">
                          <ExternalLink size={14} strokeWidth={2.15} />
                        </Link>
                      </div>
                    </Td>
                  </tr>
                  );
                })}
              </tbody>
            </TableWrap>
          )}
        </div>
      )}

      {tab === 'ventes' && id && (
        <div className="mt-1">
          <VentesPage projectId={id} embedded onChanged={() => { loadDeals(); load(); }} />
        </div>
      )}

      {tab === 'locations' && id && (
        <div className="mt-1">
          <LocationsPage projectId={id} embedded onChanged={() => { loadDeals(); load(); }} />
        </div>
      )}

      {tab === 'documents' && (
        <div className="mt-1 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <FileText size={16} /> {t('projectDocs.title')}
              </h2>
              <p className="text-[11px] text-gic-muted mt-0.5">{t('projectDocs.checklistHint')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Btn
                variant="secondary"
                icon={Plus}
                onClick={() =>
                  setChecklistItemModal({ mode: 'add', label: '', required: false, custom: true })
                }
              >
                {t('projectDocs.addChecklistItem')}
              </Btn>
              {id && (
                <DocumentAddButton
                  entityType="Project"
                  entityId={id}
                  defaultCategory="autre"
                  onUploaded={() => { reloadDocuments().catch(() => {}); }}
                />
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            <KpiCard title={t('projectDocs.completion')} value={`${projectDocBundle.stats.completionPct} %`} icon={TrendingUp} tone="violet" compact />
            <KpiCard title={t('projectDocs.deposited')} value={`${projectDocBundle.stats.deposited}/${projectDocBundle.stats.totalStandard}`} icon={Upload} tone="teal" compact />
            <KpiCard title={t('projectDocs.valid')} value={projectDocBundle.stats.valid} icon={CheckCircle2} tone="emerald" compact />
            <KpiCard title={t('projectDocs.invalid')} value={projectDocBundle.stats.invalid} icon={XCircle} tone="coral" compact />
            <KpiCard title={t('projectDocs.missing')} value={projectDocBundle.stats.missing} icon={CircleDashed} tone="amber" compact />
            <KpiCard title={t('projectDocs.filesTotal')} value={projectDocBundle.stats.totalFiles} icon={FileText} tone="purple" compact />
          </div>

          {projectDocBundle.stats.missingRequired > 0 && (
            <p className="text-[12px] text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-3 py-2">
              {t('projectDocs.requiredMissing')} : <strong>{projectDocBundle.stats.missingRequired}</strong>
            </p>
          )}

          <Card className="!p-3">
            <h3 className="text-[12px] font-semibold mb-2">{t('projectDocs.checklist')}</h3>
            <ul className="divide-y divide-gic-border/70">
              {projectDocBundle.checklist.map((item) => {
                const uploadingThis = docUploading && docUploadingKey === item.key;
                return (
                  <li key={item.key} className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0">
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-[13px] font-medium text-gic-ink">{item.label}</p>
                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${docStateClass(item.state)}`}>
                          {docStateLabel(t, item.state)}
                        </span>
                        <span className="text-[10px] text-gic-muted">
                          {item.required ? t('projectDocs.required') : t('projectDocs.optional')}
                        </span>
                        {item.custom && (
                          <span className="text-[10px] text-[#007aff] font-medium">{t('projectDocs.customTag')}</span>
                        )}
                      </div>
                      {item.document && (
                        <button
                          type="button"
                          className="text-left text-[11px] text-gic-muted mt-0.5 truncate hover:text-gic-ink"
                          onClick={() => requestPdfPreview(fileUrl(item.document!.path), false, item.document!.name)}
                        >
                          {item.document.name} · {formatDate(item.document.createdAt)}
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      {item.document && renderDocFileActions(item.document, item.state)}
                      {!item.document && (
                        <DocumentFileActions
                          labelClassName="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-medium bg-white border border-gic-border cursor-pointer hover:bg-gray-50"
                          disabled={docUploading}
                          onChange={(e) => onDocUpload(e, item.key)}
                        >
                          <Upload size={12} />
                          {uploadingThis ? t('auth.sending') : t('projectDocs.deposit')}
                        </DocumentFileActions>
                      )}
                    </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>

          <div>
            <h3 className="text-[12px] font-semibold mb-2">{t('projectDocs.otherDocs')}</h3>
            {projectDocBundle.extras.length === 0 ? (
              <p className="text-[12px] text-gic-muted py-2">{t('msg.emptyDocuments')}</p>
            ) : (
              <ul className="space-y-2">
                {projectDocBundle.extras.map((d) => {
                  const state: ProjectDocStatus =
                    d.status === 'valid' ? 'valid' : d.status === 'invalid' ? 'invalid' : 'pending';
                  return (
                    <li key={d.id} className="flex flex-wrap items-center gap-2 text-[12px] rounded-xl bg-gray-50 px-3 py-2">
                      <FileText size={14} className="text-gic-violet shrink-0" />
                      <button
                        type="button"
                        className="font-medium truncate flex-1 min-w-[120px] text-left hover:text-gic-ink"
                        onClick={() => requestPdfPreview(fileUrl(d.path), false, d.name)}
                      >
                        {d.name}
                      </button>
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${docStateClass(state)}`}>
                        {docStateLabel(t, state)}
                      </span>
                      <span className="text-[10px] text-gic-muted">{formatDate(d.createdAt)}</span>
                      {renderDocFileActions(d, state)}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {tab === 'echanges' && id && (
        <div className="mt-1">
          <ConversationsPanel
            entityType="Project"
            entityId={id}
            defaultEmail={project.client?.email || undefined}
            defaultPhone={project.client?.phone1 || undefined}
          />
        </div>
      )}

      {tab === 'historique' && (
        <div className="mt-1 space-y-6">
          <PrintHistory rows={history} entity="Project" entityId={id} onRefresh={loadHistory} />
          <div>
          <h2 className="text-sm font-semibold flex items-center gap-2 mb-3">
            <History size={16} /> {t('detail.auditJournal')}
          </h2>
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
                    <Td mac className="text-[11px]">{formatDateTime(h.createdAt)}</Td>
                    <Td mac className="capitalize">{h.action}</Td>
                    <Td mac className="text-[11px] text-gic-muted">
                      {h.user ? `${h.user.firstName} ${h.user.lastName}` : '—'}
                    </Td>
                    <Td mac className="text-[11px] text-gic-muted">{h.details || '—'}</Td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          )}
          </div>
        </div>
      )}
      </DetailShell>

      <Modal
        open={!!renameDoc}
        title={t('projectDocs.renameTitle')}
        onClose={() => setRenameDoc(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setRenameDoc(null)}>{t('common.cancel')}</Btn>
            <Btn form="rename-doc-form" type="submit" disabled={renameSaving}>
              {renameSaving ? t('auth.saving') : t('common.save')}
            </Btn>
          </>
        }
      >
        <form id="rename-doc-form" onSubmit={saveRenameDocument} className="space-y-3">
          <Input
            label={t('projectDocs.renamePlaceholder')}
            value={renameDoc?.name || ''}
            onChange={(e) => setRenameDoc((prev) => (prev ? { ...prev, name: e.target.value } : prev))}
            required
            autoFocus
          />
          <DocumentExpiryField
            value={renameDoc?.expiresAt || ''}
            savedWithoutDate={!renameDoc?.expiresAt}
            onChange={(expiresAt) => setRenameDoc((prev) => (prev ? { ...prev, expiresAt } : prev))}
          />
        </form>
      </Modal>

      <Modal
        open={!!pendingDoc}
        title={t('actions.addDocument')}
        onClose={() => setPendingDoc(null)}
        footer={(
          <>
            <Btn variant="secondary" onClick={() => setPendingDoc(null)}>{t('common.cancel')}</Btn>
            <Btn form="pending-doc-form" type="submit" disabled={docUploading}>{t('common.save')}</Btn>
          </>
        )}
      >
        <form id="pending-doc-form" className="grid gap-3" onSubmit={(e) => { e.preventDefault(); savePendingDoc().catch(() => {}); }}>
          <p className="text-[12px] text-gic-ink">{pendingDoc?.file.name}</p>
          <DocumentExpiryField value={pendingExpiry} onChange={setPendingExpiry} />
        </form>
      </Modal>

      <Modal
        open={!!checklistItemModal}
        title={
          checklistItemModal?.mode === 'add'
            ? t('projectDocs.addChecklistItem')
            : t('projectDocs.renameChecklist')
        }
        onClose={() => setChecklistItemModal(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setChecklistItemModal(null)}>{t('common.cancel')}</Btn>
            <Btn form="checklist-item-form" type="submit" disabled={checklistSaving}>
              {checklistSaving ? t('auth.saving') : t('common.save')}
            </Btn>
          </>
        }
      >
        <form id="checklist-item-form" onSubmit={submitChecklistItem} className="space-y-3">
          <Input
            label={t('projectDocs.checklistItemName')}
            value={checklistItemModal?.label || ''}
            onChange={(e) =>
              setChecklistItemModal((prev) => (prev ? { ...prev, label: e.target.value } : prev))
            }
            placeholder={t('projectDocs.checklistItemPlaceholder')}
            required
            autoFocus
          />
          {(checklistItemModal?.mode === 'add' || checklistItemModal?.custom) && (
            <label className="flex items-center gap-2 text-[12px] font-medium text-gic-ink">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[#007aff]"
                checked={checklistItemModal?.required || false}
                onChange={(e) =>
                  setChecklistItemModal((prev) =>
                    prev ? { ...prev, required: e.target.checked } : prev,
                  )
                }
              />
              {t('projectDocs.markRequired')}
            </label>
          )}
        </form>
      </Modal>

      <Modal
        open={bienOpen}
        size="lg"
        title={editBienId ? t('actions.editProperty') : bienFloorLock ? t('actions.newApartment') : t('actions.newProperty')}
        onClose={() => { setBienOpen(false); setEditBienId(null); setBienFloorLock(null); setBienError(''); }}
        footer={
          <>
            <Btn variant="secondary" onClick={() => { setBienOpen(false); setEditBienId(null); setBienFloorLock(null); setBienError(''); }}>{t('common.cancel')}</Btn>
            <Btn form="bien-proj-form" type="submit">{editBienId ? t('common.save') : t('actions.create')}</Btn>
          </>
        }
      >
        <form id="bien-proj-form" onSubmit={saveBien}>
          <BienFormFields
            form={bienForm}
            setForm={setBienForm}
            projects={project ? [{ id: project.id, name: project.name }] : []}
            floors={bienFloors}
            lockProjectId={id}
            lockedProjectName={project?.name}
            lockFloorId={bienFloorLock?.id}
            lockedFloorLabel={bienFloorLock?.label}
          />
          {bienError && <p className="mt-3 text-[11px] text-gic-coral">{bienError}</p>}
        </form>
      </Modal>

      <Modal
        open={saleFormOpen}
        size="lg"
        title={editSaleId ? t('actions.editSale') : t('actions.newSale')}
        onClose={() => { setSaleFormOpen(false); setSaleLock(null); setSaleFormError(''); setEditSaleId(null); }}
        footer={
          <>
            <Btn variant="secondary" onClick={() => { setSaleFormOpen(false); setSaleLock(null); setEditSaleId(null); }}>{t('common.cancel')}</Btn>
            <Btn form="proj-sale-form" type="submit">{editSaleId ? t('common.save') : t('common.add')}</Btn>
          </>
        }
      >
        <form id="proj-sale-form" onSubmit={saveProjectSale}>
          <SaleFormFields
            form={saleForm}
            setForm={setSaleForm}
            clients={[]}
            properties={(project?.properties || []).map((p: any) => ({
              id: p.id,
              reference: p.reference,
              name: p.name,
              status: p.status,
              type: p.type,
              price: p.price,
              projectId: id,
              project: project ? { id, name: project.name } : null,
              floor: p.floor,
            }))}
            fixedProjectId={id}
            fixedProjectName={project?.name}
            lockPropertyId={saleLock?.id}
            lockedPropertyLabel={saleLock?.label}
            editMode={!!editSaleId}
          />
          {saleFormError && <p className="mt-3 text-[11px] text-gic-coral">{saleFormError}</p>}
        </form>
      </Modal>

      <Modal
        open={rentalFormOpen}
        size="lg"
        title={editRentalId ? t('actions.editRental') : t('actions.newRental')}
        onClose={() => { setRentalFormOpen(false); setRentalLock(null); setRentalFormError(''); setEditRentalId(null); }}
        footer={
          <>
            <Btn variant="secondary" onClick={() => { setRentalFormOpen(false); setRentalLock(null); setEditRentalId(null); }}>{t('common.cancel')}</Btn>
            <Btn form="proj-rental-form" type="submit">{editRentalId ? t('common.save') : t('common.add')}</Btn>
          </>
        }
      >
        <form id="proj-rental-form" onSubmit={saveProjectRental}>
          <RentalFormFields
            form={rentalForm}
            setForm={setRentalForm}
            properties={(project?.properties || []).map((p: any) => ({
              id: p.id,
              reference: p.reference,
              name: p.name,
              status: p.status,
              type: p.type,
            }))}
            lockPropertyId={rentalLock?.id}
            lockedPropertyLabel={rentalLock?.label}
            editMode={!!editRentalId}
          />
          {rentalFormError && <p className="mt-3 text-[11px] text-gic-coral">{rentalFormError}</p>}
        </form>
      </Modal>

      <Modal
        open={!!modal}
        title={modal?.type === 'tranche' ? (modal.editId ? t('common.edit') : t('actions.addTranche')) : (modal?.editId ? t('actions.rename') : t('common.add'))}
        onClose={() => { setModal(null); setTrancheDraft(emptyTrancheDraft()); }}
        footer={<Btn form="level-form" type="submit">{modal?.editId ? t('common.save') : t('common.add')}</Btn>}
      >
        <form id="level-form" onSubmit={addOrEditLevel} className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Input label={`${t('fields.name')} *`} required value={trancheDraft.name} onChange={(e) => setTrancheDraft({ ...trancheDraft, name: e.target.value })} autoFocus />
          </div>
          <Input label={`${t('fields.surface')} (m²)`} type="number" min={0} step="0.01" value={trancheDraft.surface} onChange={(e) => setTrancheDraft({ ...trancheDraft, surface: e.target.value })} />
          <Input label={`${t('fields.maxHeight')} (m)`} type="number" min={0} step="0.01" value={trancheDraft.maxHeight} onChange={(e) => setTrancheDraft({ ...trancheDraft, maxHeight: e.target.value })} />
          <div className="sm:col-span-2">
            <Textarea label={t('fields.remarks')} value={trancheDraft.remark} onChange={(e) => setTrancheDraft({ ...trancheDraft, remark: e.target.value })} />
          </div>
        </form>
      </Modal>

      <Modal
        open={editOpen}
        size="lg"
        title={t('actions.editProject')}
        onClose={() => setEditOpen(false)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setEditOpen(false)}>{t('common.cancel')}</Btn>
            <Btn form="edit-proj-form" type="submit">{t('common.save')}</Btn>
          </>
        }
      >
        <form id="edit-proj-form" onSubmit={saveProject}>
          <ProjectFormFields
            form={form}
            setForm={setForm}
            locations={locations}
            onLocationCreated={(loc) => setLocations((prev) => [...prev, loc])}
          />
        </form>
      </Modal>

      <Modal open={chantierOpen} size="lg" title={t('actions.createSiteOnProject')} onClose={() => setChantierOpen(false)}
        footer={<><Btn variant="secondary" onClick={() => setChantierOpen(false)}>{t('common.cancel')}</Btn><Btn form="proj-chantier-form" type="submit">{t('actions.create')}</Btn></>}
      >
        <form id="proj-chantier-form" onSubmit={saveChantier}>
          <ChantierFormFields
            form={chantierForm}
            setForm={setChantierForm}
            projects={id && project ? [{ id, name: project.name, city: project.city }] : []}
            chefs={chefs}
          />
        </form>
      </Modal>

      <Modal
        open={saleModalOpen}
        size="lg"
        title={saleDetail?.reference ? `${t('fields.sale')} ${saleDetail.reference}` : t('fields.sale')}
        onClose={() => { setSaleModalOpen(false); setSaleDetail(null); }}
        footer={
          <>
            <Btn variant="secondary" onClick={() => { setSaleModalOpen(false); setSaleDetail(null); }}>{t('common.close')}</Btn>
            {saleDetail && (
              <Link to={`/ventes/${saleDetail.id}`}>
                <Btn icon={ExternalLink}>{t('actions.openFiche')}</Btn>
              </Link>
            )}
          </>
        }
      >
        {saleDetailLoading ? (
          <p className="text-[12px] text-gic-muted py-4 text-center">{t('common.loading')}</p>
        ) : saleDetail ? (
          <div className="space-y-4 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill status={saleDetail.status} />
              {saleDetail.contractType && <span className="mac-chip mac-chip-blue capitalize">{saleDetail.contractType}</span>}
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.client')}</p>
                <Link to={`/clients/${saleDetail.client.id}`} className="font-medium text-gic-violet hover:underline">
                  {partyLabel(saleDetail.client, saleDetail.coClients)}
                </Link>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.property')}</p>
                <p className="font-medium">{saleDetail.property.reference} — {saleDetail.property.name}</p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.netPrice')}</p>
                <p className="font-medium">{formatMad(saleDetail.netPrice)}</p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.collected')} / {t('fields.remaining')}</p>
                <p className="font-medium">{formatMad(saleDetail.totalPaid)} · {t('fields.remaining').toLowerCase()} {formatMad(saleDetail.remaining)}</p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.contractDate')}</p>
                <p>{formatDate(saleDetail.contractDate)}</p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.contractDescription')}</p>
                <p className="text-gic-muted">{saleDetail.description || '—'}</p>
              </div>
            </div>
            {(saleDetail.payments || []).length > 0 && (
              <div>
                <p className="text-[11px] font-semibold mb-2">{t('detail.recentPayments')}</p>
                <TableWrap mac>
                  <thead>
                    <tr>
                      <Th mac>{t('columns.date')}</Th>
                      <Th mac>{t('columns.amount')}</Th>
                      <Th mac>{t('columns.mode')}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {(saleDetail.payments || []).slice(0, 5).map((p: any) => (
                      <tr key={p.id}>
                        <Td mac className="text-[11px]">{formatDate(p.date)}</Td>
                        <Td mac>{formatMad(p.amount)}</Td>
                        <Td mac className="text-[11px] text-gic-muted">{p.operationType || '—'}</Td>
                      </tr>
                    ))}
                  </tbody>
                </TableWrap>
              </div>
            )}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={rentalModalOpen}
        size="lg"
        title={rentalDetail?.reference ? `${t('fields.rental')} ${rentalDetail.reference}` : t('fields.rental')}
        onClose={() => { setRentalModalOpen(false); setRentalDetail(null); }}
        footer={
          <>
            <Btn variant="secondary" onClick={() => { setRentalModalOpen(false); setRentalDetail(null); }}>{t('common.close')}</Btn>
            {rentalDetail && (
              <Link to={`/locations/${rentalDetail.id}`}>
                <Btn icon={ExternalLink}>{t('actions.openFiche')}</Btn>
              </Link>
            )}
          </>
        }
      >
        {rentalDetailLoading ? (
          <p className="text-[12px] text-gic-muted py-4 text-center">{t('common.loading')}</p>
        ) : rentalDetail ? (
          <div className="space-y-4 text-[12px]">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill status={rentalDetail.status} />
              {rentalDetail.contractType && <span className="mac-chip mac-chip-blue capitalize">{rentalDetail.contractType}</span>}
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.tenant')}</p>
                <Link to={`/clients/${rentalDetail.client.id}`} className="font-medium text-gic-violet hover:underline">
                  {partyLabel(rentalDetail.client, rentalDetail.coClients)}
                </Link>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.property')}</p>
                <p className="font-medium">{rentalDetail.property.reference} — {rentalDetail.property.name}</p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('rental.monthlyAmount')}</p>
                <p className="font-medium">{formatMad(rentalDetail.monthlyRent)}</p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.collected')} / {t('fields.remaining')}</p>
                <p className="font-medium">{formatMad(rentalDetail.totalPaid)} · {t('fields.remaining').toLowerCase()} {formatMad(rentalDetail.remaining)}</p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.contractDate')}</p>
                <p>{formatDate(rentalDetail.contractDate)}</p>
              </div>
              <div>
                <p className="text-[10px] text-gic-muted uppercase">{t('fields.contractDescription')}</p>
                <p className="text-gic-muted">{rentalDetail.description || '—'}</p>
              </div>
            </div>
            {(rentalDetail.payments || []).length > 0 && (
              <div>
                <p className="text-[11px] font-semibold mb-2">{t('detail.recentPayments')}</p>
                <TableWrap mac>
                  <thead>
                    <tr>
                      <Th mac>{t('columns.date')}</Th>
                      <Th mac>{t('columns.amount')}</Th>
                      <Th mac>{t('columns.mode')}</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {(rentalDetail.payments || []).slice(0, 5).map((p: any) => (
                      <tr key={p.id}>
                        <Td mac className="text-[11px]">{formatDate(p.date)}</Td>
                        <Td mac>{formatMad(p.amount)}</Td>
                        <Td mac className="text-[11px] text-gic-muted">{p.operationType || '—'}</Td>
                      </tr>
                    ))}
                  </tbody>
                </TableWrap>
              </div>
            )}
          </div>
        ) : null}
      </Modal>

      <Modal
        open={!!propertyDeleteId}
        title={t('common.delete')}
        onClose={() => setPropertyDeleteId(null)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setPropertyDeleteId(null)}>{t('common.cancel')}</Btn>
            <Btn variant="danger" onClick={confirmDeleteProperty} disabled={!propertyDeleteMotif.trim()}>{t('common.delete')}</Btn>
          </>
        }
      >
        <textarea
          className="w-full h-24 rounded-xl border border-gic-border p-3 text-[12px]"
          placeholder={t('msg.motifDeletePlaceholder')}
          value={propertyDeleteMotif}
          onChange={(e) => setPropertyDeleteMotif(e.target.value)}
        />
      </Modal>

      <Modal
        open={deleteOpen}
        title={t('actions.deleteProject')}
        onClose={() => setDeleteOpen(false)}
        footer={
          <>
            <Btn variant="secondary" onClick={() => setDeleteOpen(false)}>{t('common.cancel')}</Btn>
            <Btn variant="danger" onClick={confirmDeleteProject} disabled={!deleteMotif.trim()}>{t('common.delete')}</Btn>
          </>
        }
      >
        <p className="text-[12px] text-gic-muted mb-3">
          Un projet avec des biens rattachés ne peut pas être supprimé (RG-PRJ-001).
        </p>
        <textarea
          className="w-full h-24 rounded-xl border border-gic-border p-3 text-[12px]"
          placeholder={t('msg.motifDeletePlaceholder')}
          value={deleteMotif}
          onChange={(e) => setDeleteMotif(e.target.value)}
        />
      </Modal>

      <PrintChoiceModal
        open={printOpen}
        title={project?.name || t('pages.projects')}
        projectId={id}
        targets={id ? [{ entity: 'Project', id }] : undefined}
        sections={projectPrintSections()}
        onClose={() => setPrintOpen(false)}
      />
    </div>
  );

  function projectPrintSections(): PrintSection[] {
    if (!project) return [];
    const when = (value: unknown) => (value ? formatDate(value as string) : '—');
    const lines = (count: number) => t('msg.printLines', { count });
    const empty = t('msg.noData');
    const conditionLabel = (value: unknown) => (
      value === 'seconde_main' ? t('fields.conditionSecondHand') : value === 'neuf' ? t('fields.conditionNew') : '—'
    );
    const properties = project.properties || [];
    const chantiers = project.chantiers || [];
    const images = project.images || [];
    const totalVal = properties.reduce((sum: number, p: { price?: number }) => sum + Number(p.price || 0), 0);
    const structureRows: string[][] = [];
    for (const tranche of project.tranches || []) {
      for (const bloc of tranche.blocs || []) {
        for (const lot of bloc.lots || []) {
          const floors = lot.floors || [];
          if (!floors.length) {
            structureRows.push([[tranche.name, bloc.name, lot.name].filter(Boolean).join(' › '), '']);
            continue;
          }
          for (const floor of floors) {
            const apps = (floor.properties || []).map((p: { reference?: string; name?: string }) => [p.reference, p.name].filter(Boolean).join(' ')).join(', ');
            structureRows.push([[tranche.name, bloc.name, lot.name, floor.name].filter(Boolean).join(' › '), apps]);
          }
        }
      }
    }
    return [
      {
        id: 'infos',
        label: t('tabs.informations'),
        hint: t('msg.printAllFields'),
        html: printFieldGrid([
          [t('fields.reference'), project.reference],
          [t('fields.name'), project.name],
          [t('columns.type'), projectOwnershipLabel(project.ownershipType, t)],
          [t('fields.status'), project.status],
          [t('columns.client'), project.client ? `${project.client.reference} — ${project.client.firstName} ${project.client.lastName}` : ''],
          [t('fields.city'), project.city],
          [t('fields.localization'), project.location?.name],
          [t('fields.address'), project.address],
          [t('fields.coordX'), project.coordX || project.location?.coordX],
          [t('fields.coordY'), project.coordY || project.location?.coordY],
          [t('fields.description'), project.description],
          [t('fields.remark'), project.remark],
          [t('fields.createdAt'), when(project.createdAt)],
        ]),
      },
      {
        id: 'synthese',
        label: t('msg.printSummary'),
        html: printFieldGrid([
          [t('fields.tranche'), project.tranches?.length ?? 0],
          [t('tabs.properties'), properties.length],
          [t('detail.patrimonialStructure'), formatMad(totalVal)],
          [t('nav.sites'), chantiers.length],
          [t('tabs.sales'), sales.length],
          [t('tabs.rentals'), rentals.length],
          [t('tabs.gallery'), images.length],
          [t('fields.collected'), formatMad(sales.reduce((sum: number, sale: { totalPaid?: number }) => sum + Number(sale.totalPaid || 0), 0))],
          [t('columns.remaining'), formatMad(sales.reduce((sum: number, sale: { remaining?: number }) => sum + Number(sale.remaining || 0), 0))],
        ]),
      },
      {
        id: 'biens',
        label: t('tabs.properties'),
        hint: lines(properties.length),
        html: printTable(
          [t('columns.ref'), t('columns.designation'), t('fields.hierarchy'), t('fields.propertyCondition'), t('columns.status'), t('fields.price')],
          properties.map((p: { reference?: string; name?: string; condition?: string; status?: string; price?: number; floor?: Parameters<typeof propertyHierarchyPath>[0] }) => [
            p.reference, p.name, propertyHierarchyPath(p.floor), conditionLabel(p.condition), p.status, formatMad(p.price),
          ]),
          empty,
        ),
      },
      {
        id: 'structure',
        label: t('detail.patrimonialStructure'),
        hint: lines(structureRows.length),
        html: `${printTable(
          [t('fields.tranche'), t('fields.blocCount'), t('fields.floorCount'), t('fields.apartmentCount'), t('fields.surface'), t('fields.maxHeight'), t('fields.remarks')],
          (project.tranches || []).map((tranche: { name?: string; surface?: number | null; maxHeight?: number | null; remark?: string | null; blocs?: [] }) => {
            const stats = countTranche(tranche);
            return [
              tranche.name,
              stats.blocs,
              stats.floors,
              stats.apartments,
              stats.surface != null ? `${stats.surface} m²` : '',
              tranche.maxHeight != null ? `${tranche.maxHeight} m` : '',
              tranche.remark,
            ];
          }),
          empty,
        )}${printTable(
          [t('tabs.structure'), t('tabs.properties')],
          structureRows,
          empty,
        )}`,
      },
      {
        id: 'chantiers',
        label: t('nav.sites'),
        hint: lines(chantiers.length),
        html: printTable(
          [t('columns.name'), t('fields.address'), t('fields.siteManagerAccount'), t('nav.progress')],
          chantiers.map((ch: { name?: string; address?: string; managerName?: string; progressPct?: number }) => [
            ch.name, ch.address, ch.managerName, `${Math.round(ch.progressPct || 0)} %`,
          ]),
          empty,
        ),
      },
      {
        id: 'ventes',
        label: t('tabs.sales'),
        hint: lines(sales.length),
        html: printTable(
          [t('columns.ref'), t('columns.client'), t('columns.property'), t('common.amount'), t('columns.status')],
          sales.map((s) => [s.reference, partyLabel(s.client, s.coClients), `${s.property?.reference || ''} — ${s.property?.name || ''}`, formatMad(s.netPrice), s.status]),
          empty,
        ),
      },
      {
        id: 'locations',
        label: t('tabs.rentals'),
        hint: lines(rentals.length),
        html: printTable(
          [t('columns.ref'), t('fields.tenant'), t('columns.property'), t('fields.monthlyRent'), t('columns.status')],
          rentals.map((r) => [r.reference, partyLabel(r.client, r.coClients), `${r.property?.reference || ''} — ${r.property?.name || ''}`, formatMad(r.monthlyRent), r.status]),
          empty,
        ),
      },
      {
        id: 'galerie',
        label: t('tabs.gallery'),
        hint: lines(images.length),
        html: printTable(
          [t('columns.name')],
          images.map((img: { path?: string }, index: number) => [img.path?.split('/').pop() || `${t('tabs.gallery')} ${index + 1}`]),
          empty,
        ),
      },
      {
        id: 'documents',
        label: t('tabs.documents'),
        hint: lines(projectDocBundle.checklist.length),
        html: printTable(
          [t('columns.name'), t('columns.status'), t('projectDocs.required'), t('fields.file')],
          projectDocBundle.checklist.map((item) => [
            item.label,
            docStateLabel(t, item.state),
            item.required ? t('common.yes') : t('common.no'),
            item.document?.name,
          ]),
          empty,
        ),
      },
      {
        id: 'historique',
        label: t('tabs.history'),
        hint: lines(history.length),
        html: printTable(
          [t('columns.date'), t('columns.action'), t('columns.user'), t('columns.details')],
          history.map((h) => [
            formatDateTime(h.createdAt),
            h.action,
            h.user ? `${h.user.firstName || ''} ${h.user.lastName || ''}`.trim() : '',
            h.details,
          ]),
          empty,
        ),
      },
    ];
  }
}
