import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { EmployeeAccessFields } from '../components/EmployeeAccessFields';
import { grantsForModules, type AccessGrants } from '../lib/accessCatalog';
import { ROLE_MODULES } from '../lib/permissions';
import { Btn, Card, Input, PageHeader, Select } from '../components/ui';
import { useI18n } from '../i18n/I18nContext';

type UserDetail = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  username?: string | null;
  role: string;
  isActive: boolean;
  accessGrants?: AccessGrants | null;
};

function accountEmail(email: string) {
  return email.endsWith('@staff.gic.local') ? '' : email;
}

export default function UserFormPage() {
  const { t } = useI18n();
  const { id } = useParams();
  const isNew = !id;
  const navigate = useNavigate();
  const { user: me } = useAuth();
  const [ready, setReady] = useState(isNew);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [role, setRole] = useState('USER');
  const [form, setForm] = useState({
    firstName: '',
    lastName: '',
    email: '',
    username: '',
    password: '',
    passwordConfirm: '',
    isActive: 'true',
    accessMode: 'custom' as 'full' | 'custom',
    accessGrants: {} as AccessGrants,
  });

  useEffect(() => {
    if (!id) return;
    api<UserDetail>(`/auth/users/${id}`)
      .then((item) => {
        const full = item.role === 'ADMIN' || item.role === 'SUPER_ADMIN';
        setRole(item.role);
        setForm({
          firstName: item.firstName,
          lastName: item.lastName,
          email: accountEmail(item.email),
          username: item.username || '',
          password: '',
          passwordConfirm: '',
          isActive: item.isActive ? 'true' : 'false',
          accessMode: full ? 'full' : 'custom',
          accessGrants: item.accessGrants || grantsForModules(ROLE_MODULES[item.role] || []),
        });
        setReady(true);
      })
      .catch((err) => setError(err instanceof Error ? err.message : t('common.error')));
  }, [id, t]);

  const locked = !isNew && (me?.id === id || role === 'SUPER_ADMIN');
  const backTo = isNew ? '/utilisateurs' : `/utilisateurs/${id}`;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (form.password && form.password !== form.passwordConfirm) {
      setError(t('auth.passwordMismatch'));
      return;
    }
    setSaving(true);
    try {
      if (isNew) {
        const created = await api<UserDetail>('/auth/users', {
          method: 'POST',
          body: JSON.stringify({
            firstName: form.firstName,
            lastName: form.lastName,
            email: form.email,
            username: form.username,
            password: form.password,
            isActive: form.isActive === 'true',
            accessMode: form.accessMode,
            accessGrants: form.accessGrants,
          }),
        });
        navigate(`/utilisateurs/${created.id}`);
        return;
      }
      const body: Record<string, unknown> = {
        firstName: form.firstName,
        lastName: form.lastName,
        email: form.email,
        username: form.username,
        isActive: form.isActive === 'true',
        accessMode: form.accessMode,
        accessGrants: form.accessGrants,
      };
      if (form.password) body.password = form.password;
      await api(`/auth/users/${id}`, { method: 'PUT', body: JSON.stringify(body) });
      navigate(backTo);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.error'));
    } finally {
      setSaving(false);
    }
  }

  if (!ready && !error) return <p className="p-6 text-[12px] text-gic-muted">{t('common.loading')}</p>;

  return (
    <form onSubmit={save} className="space-y-4">
      <PageHeader
        mac
        backTo={backTo}
        backFallback="/utilisateurs"
        title={isNew ? t('actions.newUser') : t('actions.editAccount')}
        subtitle={t('access.hint')}
        actions={(
          <>
            <Btn variant="secondary" type="button" onClick={() => navigate(backTo)}>{t('common.cancel')}</Btn>
            <Btn type="submit" disabled={saving}>{isNew ? t('common.add') : t('common.save')}</Btn>
          </>
        )}
      />

      {error && <p className="text-[12px] text-gic-coral">{error}</p>}

      <Card className="space-y-3">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-gic-muted">{t('access.identity')}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input label={t('fields.firstNameRequired')} required value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
          <Input label={t('fields.lastNameRequired')} required value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
          <div className="sm:col-span-2">
            <Input label={t('access.emailRequired')} type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            <p className="mt-1 text-[11px] text-gic-muted">{t('access.emailHint')}</p>
          </div>
          <Input label={t('access.usernameOptional')} data-keep-case value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
          <Input
            label={isNew ? t('fields.passwordRequiredStar') : t('access.resetPassword')}
            type="password"
            required={isNew}
            autoComplete="new-password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
          />
          <Input
            label={t('access.confirmResetPassword')}
            type="password"
            required={isNew || Boolean(form.password)}
            autoComplete="new-password"
            value={form.passwordConfirm}
            onChange={(e) => setForm({ ...form, passwordConfirm: e.target.value })}
          />
          {!isNew && <p className="sm:col-span-2 text-[11px] text-gic-muted">{t('access.resetPasswordHint')}</p>}
          <Select label={t('fields.status')} value={form.isActive} disabled={!isNew && me?.id === id} onChange={(e) => setForm({ ...form, isActive: e.target.value })}>
            <option value="true">{t('status.active')}</option>
            <option value="false">{t('status.inactive')}</option>
          </Select>
        </div>
        {!isNew && me?.id === id && <p className="text-[12px] text-gic-muted">{t('msg.cannotDisableSelf')}</p>}
      </Card>

      <Card>
        <p className="mb-3 text-[11px] font-semibold uppercase tracking-wide text-gic-muted">{t('access.title')}</p>
        <EmployeeAccessFields
          mode={form.accessMode}
          grants={form.accessGrants}
          locked={locked}
          onMode={(accessMode) => setForm({ ...form, accessMode })}
          onGrants={(accessGrants) => setForm({ ...form, accessGrants })}
        />
      </Card>
    </form>
  );
}
