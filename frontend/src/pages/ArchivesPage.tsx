import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Plus, Trash2, Lock, FileText, Inbox, Landmark } from 'lucide-react';
import { api, formatDate, uploadForm, type PaginatedResponse } from '../lib/api';
import { appAlert, appConfirm } from '../lib/dialog';
import {
  Btn, Card, EmptyState, Input, KpiCard, MacActionBtn, MacSearch, Modal, PageHeader, Pagination, Select, Tabs, TableWrap, Td, Th,
} from '../components/ui';
import { DocumentFileActions } from '../components/DocumentScanner';
import { FilePieceLinks } from '../lib/documentDisplay';
import { useI18n } from '../i18n/I18nContext';

type Kind = 'papier' | 'bureau' | 'reponse';
type View = 'tableau' | Kind;

type KindStats = { total: number; entrant: number; sortant: number; month: number };
type ArchiveStats = {
  papier: KindStats;
  bureau: KindStats;
  reponse: KindStats;
  locked: number;
  recent: Array<{
    id: string;
    registerNo?: string | null;
    date: string;
    subject: string;
    sender?: string | null;
    recipient?: string | null;
    direction?: string | null;
    kind: string;
  }>;
};

type Entry = {
  id: string;
  registerNo?: string | null;
  mailRef?: string | null;
  date: string;
  subject: string;
  sender?: string | null;
  recipient?: string | null;
  direction?: string | null;
  kind?: string | null;
  locked?: boolean;
  filePath?: string | null;
};

const PAGE_SIZE = 20;

function isKind(value: string | null): value is Kind {
  return value === 'papier' || value === 'bureau' || value === 'reponse';
}

function viewOf(value: string | null): View {
  if (value === 'tableau' || isKind(value)) return value;
  return 'tableau';
}

export default function ArchivesPage() {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const view: View = viewOf(searchParams.get('tab'));
  const kind: Kind = isKind(view) ? view : 'papier';
  const [stats, setStats] = useState<ArchiveStats | null>(null);
  const [items, setItems] = useState<Entry[]>([]);
  const [page, setPage] = useState(Number(searchParams.get('page') || 1));
  const [pages, setPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [q, setQ] = useState(searchParams.get('q') || '');
  const [direction, setDirection] = useState(searchParams.get('direction') || '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(emptyForm(kind));
  const [file, setFile] = useState<File | null>(null);
  const [formError, setFormError] = useState('');
  const [deleteEntry, setDeleteEntry] = useState<Entry | null>(null);
  const [deleteCode, setDeleteCode] = useState('');

  function emptyForm(next: Kind) {
    return {
      subject: '',
      sender: '',
      recipient: '',
      direction: 'entrant',
      mailRef: '',
      date: new Date().toISOString().slice(0, 10),
      remark: '',
      accessCode: '',
      kind: next,
    };
  }

  async function load(pageNum = page, nextQ = q, nextDirection = direction, nextKind = kind) {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams();
      qs.set('kind', nextKind);
      qs.set('page', String(pageNum));
      qs.set('limit', String(PAGE_SIZE));
      qs.set('sort', 'date');
      qs.set('order', 'desc');
      if (nextQ.trim()) qs.set('q', nextQ.trim());
      if (nextKind !== 'papier' && nextDirection) qs.set('direction', nextDirection);
      const res = await api<PaginatedResponse<Entry>>(`/documents/archives?${qs}`);
      setItems(res.items);
      setPage(res.page);
      setPages(res.pages);
      setTotal(res.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const next = viewOf(searchParams.get('tab'));
    if (next === 'tableau') {
      setStats(null);
      api<ArchiveStats>('/documents/archives/stats').then(setStats).catch(() => setStats(null));
      return;
    }
    setDirection(searchParams.get('direction') || '');
    load(Number(searchParams.get('page') || 1), searchParams.get('q') || '', searchParams.get('direction') || '', next);
    if (searchParams.get('create') === '1') {
      setForm(emptyForm(next));
      setFile(null);
      setFormError('');
      setOpen(true);
      const qs = new URLSearchParams(searchParams);
      qs.delete('create');
      setSearchParams(qs, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  function switchKind(next: View) {
    const qs = new URLSearchParams();
    qs.set('tab', next);
    setSearchParams(qs);
    setQ('');
    setDirection('');
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const code = form.accessCode.trim();
    if (code && !/^\d{6}$/.test(code)) {
      setFormError(t('msg.accessCodeInvalid'));
      return;
    }
    setFormError('');
    try {
      const fd = new FormData();
      fd.append('kind', kind);
      fd.append('subject', form.subject);
      fd.append('date', form.date);
      fd.append('accessCode', code);
      if (form.sender) fd.append('sender', form.sender);
      if (form.recipient) fd.append('recipient', form.recipient);
      if (form.remark) fd.append('remark', form.remark);
      if (kind !== 'papier') fd.append('direction', form.direction);
      if (kind === 'bureau') fd.append('mailRef', form.mailRef.trim());
      if (file) fd.append('file', file);
      await uploadForm('/documents/archives', fd, 'POST');
      setOpen(false);
      await load(1);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function remove(entry: Entry, code = '') {
    if (entry.locked && !code) {
      setDeleteEntry(entry);
      setDeleteCode('');
      return;
    }
    if (!entry.locked && !(await appConfirm(t('msg.confirmDeleteArchive')))) return;
    try {
      await api(`/documents/archives/${entry.id}`, {
        method: 'DELETE',
        body: JSON.stringify(code ? { currentCode: code } : {}),
      });
      setDeleteEntry(null);
      await load(page);
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('msg.accessCodeWrong'));
    }
  }

  const title = kind === 'bureau'
    ? t('nav.bureauOrdre')
    : kind === 'reponse'
      ? t('nav.archiveReplies')
      : t('nav.archivePapers');

  return (
    <div>
      <PageHeader
        mac
        title={t('pages.archive')}
        subtitle={t('pages.archiveSubtitle')}
        actions={view !== 'tableau' ? <Btn icon={Plus} onClick={() => { setForm(emptyForm(kind)); setFile(null); setFormError(''); setOpen(true); }}>{t('common.add')}</Btn> : undefined}
      />

      <Card className="mb-4">
        <Tabs
          mac
          active={kind}
          onChange={(id) => switchKind(id as View)}
          tabs={[
            { id: 'tableau', label: t('nav.archiveDashboard') },
            { id: 'papier', label: t('nav.archivePapers') },
            { id: 'bureau', label: t('nav.bureauOrdre') },
            { id: 'reponse', label: t('nav.archiveReplies') },
          ]}
        />
      </Card>

      {view === 'tableau' ? (
        <ArchiveDashboard stats={stats} />
      ) : (
      <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <MacSearch value={q} onChange={setQ} onSubmit={() => load(1)} placeholder={t('msg.searchMail')} />
        {kind !== 'papier' && (
          <div className="flex gap-1">
            {(['', 'entrant', 'sortant'] as const).map((id) => (
              <button
                key={id || 'all'}
                type="button"
                className={`rounded-lg px-3 py-1.5 text-[12px] ${direction === id ? 'bg-gic-violet text-white' : 'bg-white text-gic-ink ring-1 ring-gic-border'}`}
                onClick={() => { setDirection(id); load(1, q, id); }}
              >
                {id === 'entrant' ? t('fields.incomingPlural') : id === 'sortant' ? t('fields.outgoingPlural') : t('common.all')}
              </button>
            ))}
          </div>
        )}
      </div>

      {error && <p className="mb-3 text-[12px] text-gic-coral">{error}</p>}

      <Card>
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          <span className="text-[12px] text-gic-muted">{total}</span>
        </div>
        {loading ? (
          <p className="py-8 text-center text-[12px] text-gic-muted">{t('common.loading')}</p>
        ) : items.length === 0 ? (
          <EmptyState title={t('msg.emptyBureau')} />
        ) : (
          <TableWrap mac>
            <thead>
              <tr>
                {kind === 'bureau' && <Th mac>{t('fields.bureauPieceNo')}</Th>}
                <Th mac>{t('fields.date')}</Th>
                <Th mac>{t('fields.subject')}</Th>
                <Th mac>{t('fields.sender')}</Th>
                <Th mac>{t('fields.recipient')}</Th>
                {kind !== 'papier' && <Th mac>{t('fields.direction')}</Th>}
                {kind === 'bureau' && <Th mac>{t('fields.mailReference')}</Th>}
                <Th mac>{t('fields.file')}</Th>
                <Th mac />
              </tr>
            </thead>
            <tbody>
              {items.map((entry) => (
                <tr key={entry.id}>
                  {kind === 'bureau' && <Td mac className="mac-table-ref">{entry.registerNo || '—'}</Td>}
                  <Td mac className="mac-table-muted">{formatDate(entry.date)}</Td>
                  <Td mac>
                    <Link to={`/archives/${entry.id}`} className="mac-table-ref">{entry.subject}</Link>
                  </Td>
                  <Td mac>{entry.sender || '—'}</Td>
                  <Td mac>{entry.recipient || '—'}</Td>
                  {kind !== 'papier' && (
                    <Td mac>{entry.direction === 'sortant' ? t('fields.outgoing') : t('fields.incoming')}</Td>
                  )}
                  {kind === 'bureau' && <Td mac>{entry.mailRef || '—'}</Td>}
                  <Td mac>{entry.locked ? <Lock size={14} className="text-gic-muted" aria-label={t('fields.accessCode')} /> : entry.filePath ? <FilePieceLinks path={entry.filePath} /> : '—'}</Td>
                  <Td mac className="mac-td-actions">
                    <MacActionBtn icon={Trash2} tone="red" title={t('common.remove')} onClick={() => remove(entry)} />
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
        <Pagination page={page} pages={pages} total={total} limit={PAGE_SIZE} onPage={(p) => load(p)} mac />
      </Card>
      </>
      )}

      <Modal
        open={open}
        title={title}
        onClose={() => setOpen(false)}
        footer={<Btn form="archive-kind-form" type="submit">{t('common.add')}</Btn>}
      >
        <form id="archive-kind-form" onSubmit={save} className="grid gap-3 sm:grid-cols-2">
          <Input className="sm:col-span-2" label={`${t('fields.subject')} *`} required value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />
          <Input label={t('fields.date')} type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          <Input
            label={t('fields.accessCode')}
            type="password"
            value={form.accessCode}
            inputMode="numeric"
            maxLength={6}
            autoComplete="new-password"
            onChange={(e) => setForm({ ...form, accessCode: e.target.value.replace(/\D/g, '').slice(0, 6) })}
          />
          <p className="sm:col-span-2 -mt-1 text-[11px] text-gic-muted">{t('fields.accessCodeHint')}</p>
          {kind !== 'papier' && (
            <Select label={t('fields.direction')} value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })}>
              <option value="entrant">{t('fields.incoming')}</option>
              <option value="sortant">{t('fields.outgoing')}</option>
            </Select>
          )}
          {kind === 'bureau' && (
            <>
              <p className="sm:col-span-2 -mt-1 text-[11px] text-gic-muted">{t('msg.autoPieceNumber')}</p>
              <Input
                className="sm:col-span-2"
                label={form.direction === 'sortant' ? t('fields.exitReference') : t('fields.entryReference')}
                value={form.mailRef}
                onChange={(e) => setForm({ ...form, mailRef: e.target.value })}
              />
            </>
          )}
          <Input label={t('fields.sender')} value={form.sender} onChange={(e) => setForm({ ...form, sender: e.target.value })} />
          <Input label={t('fields.recipient')} value={form.recipient} onChange={(e) => setForm({ ...form, recipient: e.target.value })} />
          <Input className="sm:col-span-2" label={t('fields.remark')} value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} />
          <label className="block sm:col-span-2">
            <span className="text-[11px] font-medium text-gic-muted">{t('fields.scanFile')}</span>
            <div className="mt-1">
              <DocumentFileActions
                accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx"
                inputClassName="min-w-[12rem] flex-1 text-[12px] file:mr-3 file:rounded-lg file:border-0 file:bg-gic-violet/10 file:px-3 file:py-1.5 file:text-[11px] file:font-medium file:text-gic-violet"
                onChange={(e) => setFile(e.target.files?.[0] || null)}
              />
            </div>
          </label>
          {formError && <p className="sm:col-span-2 text-[12px] text-gic-coral">{formError}</p>}
        </form>
      </Modal>

      <Modal
        open={!!deleteEntry}
        title={t('fields.accessCode')}
        onClose={() => setDeleteEntry(null)}
        footer={<Btn onClick={() => deleteEntry && remove(deleteEntry, deleteCode)}>{t('common.remove')}</Btn>}
      >
        <p className="mb-3 text-[12px] text-gic-muted">{t('msg.archiveLockPrompt')}</p>
        <Input
          label={t('fields.accessCode')}
          type="password"
          value={deleteCode}
          inputMode="numeric"
          maxLength={6}
          autoComplete="current-password"
          onChange={(e) => setDeleteCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
        />
      </Modal>
    </div>
  );
}

function kindLabel(kind: string, t: (key: string) => string) {
  if (kind === 'papier') return t('nav.archivePapers');
  if (kind === 'reponse') return t('nav.archiveReplies');
  return t('nav.bureauOrdre');
}

function ArchiveDashboard({ stats }: { stats: ArchiveStats | null }) {
  const { t } = useI18n();
  if (!stats) {
    return <p className="py-8 text-center text-[12px] text-gic-muted">{t('common.loading')}</p>;
  }
  const cards = [
    { id: 'papier', title: t('nav.archivePapers'), value: stats.papier.total, tone: 'blue' as const, icon: FileText, delta: t('msg.archiveThisMonth', { count: stats.papier.month }) },
    { id: 'bureau', title: t('nav.bureauOrdre'), value: stats.bureau.total, tone: 'teal' as const, icon: Inbox, delta: t('msg.archiveInOut', { incoming: stats.bureau.entrant, outgoing: stats.bureau.sortant }) },
    { id: 'reponse', title: t('nav.archiveReplies'), value: stats.reponse.total, tone: 'orange' as const, icon: Landmark, delta: t('msg.archiveInOut', { incoming: stats.reponse.entrant, outgoing: stats.reponse.sortant }) },
    { id: 'locked', title: t('msg.archiveLocked'), value: stats.locked, tone: 'purple' as const, icon: Lock, delta: '' },
  ];
  return (
    <div className="space-y-4">
      <div className="mac-kpi-grid mac-kpi-grid-4">
        {cards.map((card) => (
          <Link key={card.id} to={card.id === 'locked' ? '/archives?tab=tableau' : `/archives?tab=${card.id}`} className={card.id === 'locked' ? 'pointer-events-none' : undefined}>
            <KpiCard title={card.title} value={card.value} icon={card.icon} tone={card.tone} delta={card.delta || undefined} deltaTone="muted" />
          </Link>
        ))}
      </div>
      <Card>
        <h2 className="mb-3 text-[15px] font-semibold">{t('msg.archiveRecent')}</h2>
        {stats.recent.length === 0 ? (
          <EmptyState title={t('msg.archiveEmptyDash')} />
        ) : (
          <TableWrap mac>
            <thead>
              <tr>
                <Th mac>{t('fields.date')}</Th>
                <Th mac>{t('fields.subject')}</Th>
                <Th mac>{t('columns.entity')}</Th>
                <Th mac>{t('fields.direction')}</Th>
              </tr>
            </thead>
            <tbody>
              {stats.recent.map((row) => (
                <tr key={row.id}>
                  <Td mac className="mac-table-muted">{formatDate(row.date)}</Td>
                  <Td mac>
                    <Link to={`/archives/${row.id}`} className="mac-table-ref">{row.subject}</Link>
                    {row.registerNo && <span className="mt-0.5 block text-[10px] text-gic-muted">{row.registerNo}</span>}
                  </Td>
                  <Td mac>{kindLabel(row.kind, t)}</Td>
                  <Td mac>{row.kind === 'papier' ? '—' : row.direction === 'sortant' ? t('fields.outgoing') : t('fields.incoming')}</Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}
