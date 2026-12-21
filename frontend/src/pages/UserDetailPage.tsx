import { useEffect, useState } from 'react';
import { PrintHistory, isPrintLog } from '../components/PrintHistory';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Pencil, Shield, Clock, Link2, Info, History, Printer
} from 'lucide-react';
import { api, formatDate, formatDateTime } from '../lib/api';
import { PrintChoiceModal } from '../components/PrintChoiceModal';
import { printFieldGrid, printTable, type PrintSection } from '../lib/printBlocks';
import type { AccessGrants } from '../lib/accessCatalog';
import { roleLabel } from '../lib/permissions';
import { Btn, Card, Input, KpiCard, MacActionBtn, StatusPill, PageBackLink } from '../components/ui';
import DetailSectionNav, { DetailShell } from '../components/DetailSectionNav';
import MacProfilePhoto from '../components/MacProfilePhoto';
import { useI18n } from '../i18n/I18nContext';

type Tab = 'infos' | 'historique';

type UserDetail = {
  id: string;
  email: string;
  username?: string | null;
  photo?: string | null;
  firstName: string;
  lastName: string;
  role: string;
  isActive: boolean;
  twoFactorEnabled: boolean;
  lastLoginAt?: string | null;
  createdAt: string;
  internalStaff?: { id: string; reference?: string | null } | null;
  accessGrants?: AccessGrants | null;
  _count?: { auditLogs: number; notifications: number; managedChantiers: number };
};

export default function UserDetailPage() {
  const { t } = useI18n();
  const { id } = useParams();
  const navigate = useNavigate();
  const [item, setItem] = useState<UserDetail | null>(null);
  const [history, setHistory] = useState<any[]>([]);
  const [printOpen, setPrintOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('infos');
  const [error, setError] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirm, setResetConfirm] = useState('');
  const [resetMsg, setResetMsg] = useState('');
  const [resetErr, setResetErr] = useState('');
  const [resetting, setResetting] = useState(false);

  function shownEmail(email: string) {
    return email.endsWith('@staff.gic.local') ? t('access.emailMissing') : email;
  }

  async function submitReset(e: React.FormEvent) {
    e.preventDefault();
    if (!id) return;
    setResetMsg('');
    setResetErr('');
    if (resetPassword !== resetConfirm) {
      setResetErr(t('auth.passwordMismatch'));
      return;
    }
    setResetting(true);
    try {
      await api(`/auth/users/${id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ password: resetPassword }),
      });
      setResetPassword('');
      setResetConfirm('');
      setResetMsg(t('access.passwordResetDone'));
    } catch (err) {
      setResetErr(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setResetting(false);
    }
  }
  function load() {
    if (!id) return;
    setError('');
    api<UserDetail>(`/auth/users/${id}`).then(setItem).catch((err) => setError(err instanceof Error ? err.message : t('common.error')));
  }

  function loadHistory() {
    if (!id) return;
    api(`/auth/users/${id}/history`).then(setHistory).catch(() => setHistory([]));
  }

  useEffect(() => { load(); }, [id]);
  useEffect(() => { if (tab === 'historique') loadHistory(); }, [tab, id]);

  function openPrint() {
    if (!item) return;
    loadHistory();
    setPrintOpen(true);
  }

  if (!item && !error) return <p className="text-[12px] text-gic-muted p-6">{t('common.loading')}</p>;

  if (error && !item) {
    return (
      <Card className="border-gic-coral/40">
        <p className="text-[12px] text-gic-coral">{error}</p>
        <PageBackLink fallbackTo="/utilisateurs" className="mt-2" />
      </Card>
    );
  }

  return (
    <div className="space-y-0">
      <div className="mac-detail-hero">
        <PageBackLink fallbackTo="/utilisateurs" />
        <div className="mac-detail-hero-main">
          <MacProfilePhoto photo={item!.photo} firstName={item!.firstName} lastName={item!.lastName} />
          <div className="min-w-0">
            <p className="mac-detail-eyebrow">{t('detail.platformAccount')}</p>
            <h1 className="mac-detail-name truncate">{item!.firstName} {item!.lastName}</h1>
            <p className="mac-detail-meta">{shownEmail(item!.email)}</p>
            <div className="flex flex-wrap items-center gap-2 mt-2">
              <StatusPill status={item!.isActive ? 'actif' : 'inactif'} quiet />
              <span className="mac-chip mac-chip-violet">{roleLabel(item!.role)}</span>
              {item!.twoFactorEnabled && <span className="mac-chip mac-chip-blue inline-flex items-center gap-1"><Shield size={11} /> 2FA</span>}
            </div>
          </div>
        </div>
        <div className="mac-page-actions">
          <Btn variant="secondary" icon={Printer} onClick={openPrint}>{t('common.print')}</Btn>
          <MacActionBtn icon={Pencil} tone="orange" title={t('common.edit')} onClick={() => navigate(`/utilisateurs/${item!.id}/acces`)} />
        </div>
      </div>

      <div className="mac-kpi-grid mac-kpi-grid-3 mb-4">
        <KpiCard title={t('fields.lastLogin')} value={item!.lastLoginAt ? formatDate(item!.lastLoginAt) : '—'} icon={Clock} tone="amber" compact />
        <KpiCard title={t('msg.managedSites')} value={item!._count?.managedChantiers ?? 0} icon={Shield} tone="teal" compact />
        <KpiCard title={t('msg.rhLinked')} value={item!.internalStaff ? t('common.yes') : t('common.no')} icon={Link2} tone="violet" compact />
      </div>

      <DetailShell
        nav={
          <DetailSectionNav
            active={tab}
            onChange={(id) => setTab(id as Tab)}
            ariaLabel={t('detail.sectionsUserAria')}
            items={[
              { id: 'infos', label: t('tabs.informations'), icon: Info },
              { id: 'historique', label: t('tabs.history'), icon: History },
            ]}
          />
        }
      >

        {tab === 'infos' && (
          <>
          <div className="grid sm:grid-cols-2 gap-4 text-[12px] mt-1">
            <div><p className="text-gic-muted text-[10px] uppercase">{t('fields.email')}</p><p className="font-medium">{shownEmail(item!.email)}</p></div>
            <div><p className="text-gic-muted text-[10px] uppercase">{t('fields.role')}</p><p>{roleLabel(item!.role)}</p></div>
            <div><p className="text-gic-muted text-[10px] uppercase">{t('fields.username')}</p><p>{item!.username || '—'}</p></div>
            <div><p className="text-gic-muted text-[10px] uppercase">{t('fields.createdAt')}</p><p>{formatDate(item!.createdAt)}</p></div>
            <div className="sm:col-span-2">
              <p className="text-gic-muted text-[10px] uppercase mb-1">{t('fields.internalTeamFiche')}</p>
              {item!.internalStaff ? (
                <Link to={`/equipe-interne/${item!.internalStaff.id}`} className="text-[#007aff] hover:underline inline-flex items-center gap-1">
                  <Link2 size={12} /> {item!.internalStaff.reference || t('actions.viewRhFiche')}
                </Link>
              ) : (
                <p className="text-gic-muted">{t('msg.noRhLinked')}</p>
              )}
            </div>
          </div>
          <form onSubmit={submitReset} className="mt-5 max-w-md space-y-3 rounded-xl border border-gic-border p-3">
            <p className="text-[12px] font-semibold">{t('access.resetPassword')}</p>
            <p className="text-[11px] text-gic-muted">{t('access.resetPasswordHint')}</p>
            <Input label={t('auth.newPassword')} type="password" required minLength={6} autoComplete="new-password" value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} />
            <Input label={t('access.confirmResetPassword')} type="password" required minLength={6} autoComplete="new-password" value={resetConfirm} onChange={(e) => setResetConfirm(e.target.value)} />
            {resetErr && <p className="text-[11px] text-gic-coral">{resetErr}</p>}
            {resetMsg && <p className="text-[11px] text-gic-emerald">{resetMsg}</p>}
            <Btn type="submit" disabled={resetting}>{t('access.resetPassword')}</Btn>
          </form>
          </>
        )}

        {tab === 'historique' && (
          <>
            <PrintHistory rows={history} entity="User" entityId={id} onRefresh={loadHistory} />
          {history.filter((h) => !isPrintLog(h)).length === 0 ? (
            <p className="text-[12px] text-gic-muted mt-1">{t('msg.emptyHistoryShort')}</p>
          ) : (
            <div className="space-y-2 mt-1">
              {history.filter((h) => !isPrintLog(h)).map((h) => (
                <div key={h.id} className="rounded-xl border border-gic-border px-3 py-2 text-[11px]">
                  <p className="font-medium capitalize">{h.action} — {h.entity}</p>
                  <p className="text-gic-muted">{h.details || '—'}</p>
                  <p className="text-[10px] text-gic-muted mt-1">{formatDateTime(h.createdAt)}</p>
                </div>
              ))}
            </div>
          )}
          </>
        )}
            </DetailShell>

      <PrintChoiceModal
        open={printOpen}
        title={`${item!.firstName} ${item!.lastName}`}
        sections={userPrintSections()}
        targets={id ? [{ entity: 'User', id }] : undefined}
        onClose={() => setPrintOpen(false)}
      />
    </div>
  );

  function userPrintSections(): PrintSection[] {
    if (!item) return [];
    const yesNo = (value: unknown) => (value ? t('common.yes') : t('common.no'));
    const when = (value: unknown) => (value ? formatDate(value as string) : '—');
    const lines = (count: number) => t('msg.printLines', { count });
    return [
      {
        id: 'infos',
        label: t('tabs.informations'),
        hint: t('msg.printAllFields'),
        html: printFieldGrid([
          [t('fields.firstName'), item.firstName],
          [t('fields.lastName'), item.lastName],
          [t('fields.email'), shownEmail(item.email)],
          [t('fields.username'), item.username],
          [t('fields.role'), roleLabel(item.role)],
          [t('fields.status'), item.isActive ? t('status.active') : t('status.inactive')],
          [t('settings.twoFaTotp'), yesNo(item.twoFactorEnabled)],
          [t('fields.lastLogin'), when(item.lastLoginAt)],
          [t('fields.createdAt'), when(item.createdAt)],
          [t('msg.managedSites'), item._count?.managedChantiers ?? 0],
          [t('fields.internalTeamFiche'), item.internalStaff ? (item.internalStaff.reference || t('common.yes')) : t('msg.noRhLinked')],
        ]),
      },
      {
        id: 'historique',
        label: t('tabs.history'),
        hint: lines(history.length),
        html: printTable(
          [t('columns.date'), t('columns.action'), t('columns.entity'), t('columns.details')],
          history.map((h) => [formatDateTime(h.createdAt), h.action, h.entity, h.details]),
          t('msg.noData'),
        ),
      },
    ];
  }
}
