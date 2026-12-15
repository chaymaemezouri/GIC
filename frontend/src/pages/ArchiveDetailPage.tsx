import { appAlert, appConfirm } from '../lib/dialog';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Pencil, Trash2, Send, Inbox, Info as InfoIcon, History, Printer
} from 'lucide-react';
import { api, formatDate, formatDateTime, uploadForm } from '../lib/api';
import { requestPrintChoice } from '../components/PrintChoiceModal';
import { PrintHistory, isPrintLog } from '../components/PrintHistory';
import { printFieldGrid, printTable } from '../lib/printBlocks';
import { Btn, Card, Input, KpiCard, MacActionBtn, Modal, Select, TableWrap, Td, Th, PageBackLink } from '../components/ui';
import DetailSectionNav, { DetailShell } from '../components/DetailSectionNav';
import { useI18n } from '../i18n/I18nContext';
import { DocumentFileActions } from '../components/DocumentScanner';
import { FilePieceLinks } from '../lib/documentDisplay';

type Archive = {
  id: string;
  registerNo?: string | null;
  mailRef?: string | null;
  kind?: string | null;
  date: string;
  subject: string;
  sender?: string | null;
  recipient?: string | null;
  category?: string | null;
  direction?: string | null;
  locked?: boolean;
  remark?: string | null;
  filePath?: string | null;
};

type Tab = 'infos' | 'historique';

export default function ArchiveDetailPage() {
  const { t } = useI18n();
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [entry, setEntry] = useState<Archive | null>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [tab, setTab] = useState<Tab>('infos');
  const [error, setError] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [emailTo, setEmailTo] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [form, setForm] = useState({
    registerNo: '', mailRef: '', subject: '', sender: '', recipient: '', category: '', direction: 'entrant',
    date: new Date().toISOString().slice(0, 10), remark: '', accessCode: '',
  });
  const [openedCode, setOpenedCode] = useState('');
  const [unlockCode, setUnlockCode] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [editFile, setEditFile] = useState<File | null>(null);

  async function unlock(e: React.FormEvent) {
    e.preventDefault();
    setUnlockError('');
    try {
      const opened = await api<Archive>(`/documents/archives/${id}/unlock`, {
        method: 'POST',
        body: JSON.stringify({ accessCode: unlockCode }),
      });
      setEntry(opened);
      setOpenedCode(unlockCode);
      setUnlockCode('');
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : t('msg.accessCodeWrong'));
    }
  }

  function load() {
    if (!id) return;
    setError('');
    api<Archive>(`/documents/archives/${id}`).then(setEntry).catch((err) => setError(err instanceof Error ? err.message : t('common.error')));
  }

  function loadHistory() {
    if (!id) return;
    api(`/documents/archives/${id}/history`).then(setHistory).catch(() => setHistory([]));
  }

  useEffect(() => {
    load();
  }, [id]);

  useEffect(() => {
    if (tab === 'historique') loadHistory();
  }, [tab, id]);

  useEffect(() => {
    if (entry && (location.state as { edit?: boolean } | null)?.edit) {
      setForm({
        registerNo: entry.registerNo || '',
        mailRef: entry.mailRef || '',
        subject: entry.subject,
        sender: entry.sender || '',
        recipient: entry.recipient || '',
        category: entry.category || '',
        direction: entry.direction || 'entrant',
        date: entry.date.slice(0, 10),
        remark: entry.remark || '',
        accessCode: '',
      });
      setEditOpen(true);
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [entry, location.state, location.pathname, navigate]);

  function openEdit() {
    if (!entry || (entry.locked && !openedCode)) return;
    setForm({
      registerNo: entry.registerNo || '',
      mailRef: entry.mailRef || '',
      subject: entry.subject,
      sender: entry.sender || '',
      recipient: entry.recipient || '',
      category: entry.category || '',
      direction: entry.direction || 'entrant',
      date: entry.date.slice(0, 10),
      remark: entry.remark || '',
      accessCode: '',
    });
    setEditFile(null);
    setEditOpen(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (form.accessCode && !/^\d{6}$/.test(form.accessCode)) {
      await appAlert(t('msg.accessCodeInvalid'));
      return;
    }
    try {
      const payload = {
        ...form,
        ...(openedCode ? { currentCode: openedCode } : {}),
      };
      if (!payload.accessCode) delete (payload as { accessCode?: string }).accessCode;
      if (editFile) {
        const fd = new FormData();
        Object.entries(payload).forEach(([k, v]) => {
          if (k === 'mailRef') return;
          if (v) fd.append(k, v);
        });
        if (entry?.kind === 'bureau') fd.append('mailRef', form.mailRef.trim());
        fd.append('file', editFile);
        await uploadForm(`/documents/archives/${id}`, fd, 'PUT');
      } else {
        await api(`/documents/archives/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      }
      setEditOpen(false);
      setEditFile(null);
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function confirmDelete() {
    if (!await appConfirm(t('msg.confirmDeleteArchive'))) return;
    try {
      await api(`/documents/archives/${id}`, {
        method: 'DELETE',
        body: JSON.stringify(openedCode ? { currentCode: openedCode } : {}),
      });
      navigate('/archives?tab=bureau');
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  async function sendEmail() {
    try {
      await api(`/documents/archives/${id}/send-email`, {
        method: 'POST',
        body: JSON.stringify({ to: emailTo, message: emailBody }),
      });
      setEmailOpen(false);
      await appAlert(t('msg.emailSent'));
      load();
    } catch (err) {
      await appAlert(err instanceof Error ? err.message : t('common.error'));
    }
  }

  function printFiche() {
    if (!entry || !id) return;
    const directionText = entry.direction === 'sortant'
      ? t('fields.outgoing')
      : entry.direction === 'entrant' ? t('fields.incoming') : entry.direction || '—';
    void (async () => {
      const rows = history.length ? history : await api<any[]>(`/documents/archives/${id}/history`).catch(() => []);
      requestPrintChoice({
        title: `${t('kpi.bureauOrdre')} — ${entry.registerNo ? `N° ${entry.registerNo}` : entry.subject}`,
        targets: [{ entity: 'ArchiveEntry', id }],
        subtitle: entry.subject,
        sections: [
          {
            id: 'infos',
            label: t('tabs.informations'),
            hint: t('msg.printAllFields'),
            html: printFieldGrid([
              [entry.kind === 'bureau' ? t('fields.bureauPieceNo') : t('fields.registerNo'), entry.registerNo],
              [t('fields.date'), formatDate(entry.date)],
              [t('fields.subject'), entry.subject],
              [t('fields.direction'), directionText],
              ...(entry.kind === 'bureau'
                ? [[entry.direction === 'sortant' ? t('fields.exitReference') : t('fields.entryReference'), entry.mailRef] as [string, string | null | undefined]]
                : []),
              [t('fields.sender'), entry.sender],
              [t('fields.recipient'), entry.recipient],
              [t('fields.category'), entry.category],
              [t('fields.file'), entry.filePath ? entry.filePath.split(/[\\/]/).pop() : ''],
              [t('fields.remark'), entry.remark],
            ]),
          },
          {
            id: 'historique',
            label: t('tabs.history'),
            hint: t('msg.printLines', { count: rows.length }),
            html: printTable(
              [t('columns.date'), t('columns.action'), t('columns.user'), t('columns.details')],
              rows.map((h) => [
                formatDateTime(h.createdAt),
                h.action,
                h.user ? `${h.user.firstName} ${h.user.lastName}` : '',
                h.details,
              ]),
              t('msg.emptyHistory'),
            ),
          },
        ],
      });
    })();
  }

  if (!entry && !error) {
    return <p className="text-[12px] text-gic-muted p-6 text-center">{t('msg.loadingBureau')}</p>;
  }

  if (error && !entry) {
    return (
      <Card className="border-gic-coral/40">
        <p className="text-[12px] text-gic-coral">{error}</p>
        <PageBackLink fallbackTo="/documents" className="mt-2" />
      </Card>
    );
  }

  const isSortant = entry!.direction === 'sortant';

  return (
    <div className="space-y-0">
      <div className="mac-detail-hero">
        <PageBackLink fallbackTo="/archives?tab=bureau" />
        <div className="mac-detail-hero-main">
          <div className="mac-detail-photo">
            <div className="mac-detail-photo-fallback">
              {isSortant ? <Send size={22} strokeWidth={1.75} /> : <Inbox size={22} strokeWidth={1.75} />}
            </div>
          </div>
          <div className="min-w-0">
            <p className="mac-detail-eyebrow">{t('detail.bureau360')}</p>
            <h1 className="mac-detail-name truncate">{entry!.subject}</h1>
            <p className="mac-detail-meta">
              {entry!.registerNo ? `N° ${entry!.registerNo}` : t('msg.withoutRegisterNo')}
              <span className="text-[#c7c7cc]"> · </span>
              {formatDate(entry!.date)}
            </p>
            <div className="flex flex-wrap gap-1.5 mt-2.5">
              <span className={`mac-chip capitalize ${isSortant ? 'mac-chip-orange' : 'mac-chip-green'}`}>
                {entry!.direction || '—'}
              </span>
              {entry!.category && <span className="mac-chip mac-chip-gray">{entry!.category}</span>}
            </div>
          </div>
        </div>
        <div className="mac-page-actions">
          <Btn variant="secondary" icon={Printer} onClick={printFiche}>{t('common.print')}</Btn>
          <Btn icon={Send} onClick={() => { setEmailOpen(true); setEmailTo(entry!.recipient || ''); setEmailBody(''); }}>{t('fields.email')}</Btn>
          <div className="mac-action-group ml-0.5">
            <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} disabled={!!entry?.locked && !openedCode} onClick={openEdit} />
            <MacActionBtn icon={Trash2} tone="red" title={t('common.delete')} disabled={!!entry?.locked && !openedCode} onClick={confirmDelete} />
          </div>
                 </div>
      </div>

      <div className="mac-kpi-grid mac-kpi-grid-3 mb-4">
        <KpiCard title={t('fields.direction')} value={entry!.direction || '—'} icon={isSortant ? Send : Inbox} tone={isSortant ? 'coral' : 'emerald'} compact />
        <KpiCard title={t('fields.sender')} value={entry!.sender || '—'} icon={Inbox} tone="violet" compact />
        <KpiCard title={t('fields.recipient')} value={entry!.recipient || '—'} icon={Send} tone="amber" compact />
      </div>

      <DetailShell
        nav={
          <DetailSectionNav
            active={tab}
            onChange={(id) => setTab(id as Tab)}
            ariaLabel={t('detail.sectionsArchiveAria')}
            items={[
              { id: 'infos', label: t('tabs.informations'), icon: InfoIcon },
              { id: 'historique', label: t('tabs.history'), icon: History },
            ]}
          />
        }
      >

        {tab === 'infos' && (
          <div className="space-y-4 mt-1 text-[12px]">
            <div className="grid sm:grid-cols-2 gap-4">
              <Info label={entry!.kind === 'bureau' ? t('fields.bureauPieceNo') : t('fields.registerNo')} value={entry!.registerNo || '—'} />
              {entry!.kind === 'bureau' && (
                <Info
                  label={isSortant ? t('fields.exitReference') : t('fields.entryReference')}
                  value={entry!.mailRef || '—'}
                />
              )}
              <Info label={t('fields.date')} value={formatDate(entry!.date)} />
              <Info label={t('fields.sender')} value={entry!.sender || '—'} />
              <Info label={t('fields.recipient')} value={entry!.recipient || '—'} />
              <Info label={t('fields.category')} value={entry!.category || '—'} />
              <Info label={t('fields.direction')} value={entry!.direction || '—'} />
            </div>
            {entry!.locked && !openedCode ? (
              <form onSubmit={unlock} className="mac-section-card grid max-w-sm gap-3">
                <p className="text-[12px] text-gic-muted">{t('msg.archiveLockPrompt')}</p>
                <Input
                  label={t('fields.accessCode')}
                  type="password"
                  value={unlockCode}
                  inputMode="numeric"
                  maxLength={6}
                  autoComplete="current-password"
                  onChange={(e) => setUnlockCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                />
                {unlockError && <p className="text-[12px] text-gic-coral">{unlockError}</p>}
                <Btn type="submit">{t('msg.archiveUnlock')}</Btn>
              </form>
            ) : (
              <>
            {entry!.remark && (
              <div className="mac-section-card">
                <p className="mac-info-label">{t('fields.remark')}</p>
                <p className="text-gic-muted whitespace-pre-wrap">{entry!.remark}</p>
              </div>
            )}
            {entry!.filePath && (
              <div className="mac-section-card">
                <p className="mac-info-label">{t('fields.file')}</p>
                <FilePieceLinks path={entry!.filePath} />
              </div>
            )}
              </>
            )}
          </div>
        )}

        {tab === 'historique' && (
          <div className="mt-1">
            <PrintHistory rows={history} entity="ArchiveEntry" entityId={id} onRefresh={loadHistory} />
            {history.filter((h) => !isPrintLog(h)).length === 0 ? (
              <p className="py-6 text-[12px] text-gic-muted text-center">{t('msg.emptyHistory')}</p>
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
            </DetailShell>

      <Modal open={editOpen} title={t('actions.editArchive')} onClose={() => setEditOpen(false)}
        footer={<><Btn variant="secondary" onClick={() => setEditOpen(false)}>{t('common.cancel')}</Btn><Btn form="edit-archive-form" type="submit">{t('common.save')}</Btn></>}
      >
        <form id="edit-archive-form" onSubmit={save} className="grid gap-3 sm:grid-cols-2">
          {entry?.kind === 'bureau' ? (
            <Input label={t('fields.bureauPieceNo')} value={form.registerNo} readOnly />
          ) : (
            <Input label={t('fields.registerNo')} value={form.registerNo} onChange={(e) => setForm({ ...form, registerNo: e.target.value })} />
          )}
          <Input
            label={t('fields.accessCode')}
            type="password"
            value={form.accessCode}
            inputMode="numeric"
            maxLength={6}
            autoComplete="new-password"
            placeholder={t('fields.accessCodeHint')}
            onChange={(e) => setForm({ ...form, accessCode: e.target.value.replace(/\D/g, '').slice(0, 6) })}
          />
          <Input label={t('fields.date')} type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          <div className="sm:col-span-2">
            <Select label={t('fields.direction')} value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })}>
              <option value="entrant">{t('fields.incoming')}</option>
              <option value="sortant">{t('fields.outgoing')}</option>
            </Select>
          </div>
          {entry?.kind === 'bureau' && (
            <Input
              className="sm:col-span-2"
              label={form.direction === 'sortant' ? t('fields.exitReference') : t('fields.entryReference')}
              value={form.mailRef}
              onChange={(e) => setForm({ ...form, mailRef: e.target.value })}
            />
          )}
          <Input label={t('fields.category')} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} />
          <Input className="sm:col-span-2" label={t('fields.subject') + ' *'} required value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />
          <Input label={t('fields.sender')} value={form.sender} onChange={(e) => setForm({ ...form, sender: e.target.value })} />
          <Input label={t('fields.recipient')} value={form.recipient} onChange={(e) => setForm({ ...form, recipient: e.target.value })} />
          <Input className="sm:col-span-2" label={t('fields.remark')} value={form.remark} onChange={(e) => setForm({ ...form, remark: e.target.value })} />
          <label className="block sm:col-span-2">
            <span className="text-[11px] font-medium text-gic-muted">{t('fields.scanFile')}</span>
            <div className="mt-1">
              <DocumentFileActions
                accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx"
                inputClassName="min-w-[12rem] flex-1 text-[12px] file:mr-3 file:rounded-lg file:border-0 file:bg-gic-violet/10 file:px-3 file:py-1.5 file:text-[11px] file:font-medium file:text-gic-violet"
                onChange={(e) => setEditFile(e.target.files?.[0] || null)}
              />
            </div>
            {entry?.filePath && !editFile && (
              <p className="mt-1 text-[11px] text-gic-muted">
                {t('fields.currentFile')}: <FilePieceLinks path={entry.filePath} />
              </p>
            )}
          </label>
        </form>
      </Modal>

      <Modal open={emailOpen} title={t('actions.sendEmail')} onClose={() => setEmailOpen(false)}
        footer={<><Btn variant="secondary" onClick={() => setEmailOpen(false)}>{t('common.cancel')}</Btn><Btn icon={Send} onClick={sendEmail}>{t('actions.send')}</Btn></>}
      >
        <div className="space-y-3">
          <Input label={t('fields.recipientEmail')} value={emailTo} onChange={(e) => setEmailTo(e.target.value)} type="email" />
          <label className="block text-[11px] font-medium text-gic-muted">{t('fields.message')}</label>
          <textarea className="w-full rounded-lg border border-gic-border bg-white px-3 py-2 text-[12px]" value={emailBody} onChange={(e) => setEmailBody(e.target.value)} rows={4} />
        </div>
      </Modal>
    </div>
  );
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <p className="text-[10px] text-gic-muted uppercase">{label}</p>
      <div className="font-medium">{value}</div>
    </div>
  );
}
