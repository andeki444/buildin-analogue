'use client';

import { Check, Copy, LogOut, UserPlus } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { NEW_PASSWORD_MIN, PASSWORD_INPUT_MAX, PASSWORD_MAX, passwordLength } from '../password-limits';
import { api, canManage, dateLabel, field, roleLabels, type Role, type User, type Workspace } from './model';
import { Avatar, Dialog } from './Primitives';

const assignable = ['admin', 'editor', 'viewer'] as const;

type SessionInfo = { createdAt: string; expiresAt: string; current: boolean };

function SessionSettings() {
  const [sessions, setSessions] = useState<SessionInfo[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void api<SessionInfo[]>('/auth/sessions', 'GET', undefined, controller.signal)
      .then(setSessions).catch(() => { if (!controller.signal.aborted) setError('Не удалось получить список сеансов.'); });
    return () => controller.abort();
  }, []);

  async function revoke() {
    setError('');
    setBusy(true);
    try {
      await api('/auth/sessions', 'DELETE');
      setSessions(current => current?.filter(item => item.current) ?? null);
      setDone(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось завершить сеансы.');
    } finally { setBusy(false); }
  }

  return <section className="settings-section" aria-labelledby="session-heading">
    <div className="section-heading"><div><h2 id="session-heading">Активные сеансы</h2>
      <p>Завершите другие сеансы, если входили на чужом устройстве.</p></div></div>
    {sessions && <ul className="plain-list session-list">{sessions.map((item, index) =>
      <li key={item.createdAt + index}><strong>{item.current ? 'Этот браузер' : 'Другой сеанс'}</strong>
        <small>Вход {dateLabel(item.createdAt)} · до {dateLabel(item.expiresAt)}</small></li>)}</ul>}
    {error && <p role="alert" className="form-error">{error}</p>}
    {done && <p role="status">Другие сеансы завершены.</p>}
    {sessions && sessions.length > 1 && <button className="button secondary" type="button" disabled={busy} onClick={() => void revoke()}>
      {busy ? 'Завершаем…' : 'Завершить другие сеансы'}
    </button>}
  </section>;
}

function PasswordSettings({ email, onChanged }: { email: string; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const currentPassword = String(data.get('currentPassword') ?? '');
    const newPassword = String(data.get('newPassword') ?? '');
    setSuccess(false);
    if (newPassword !== data.get('confirmPassword')) {
      setError('Новые пароли не совпадают.');
      return;
    }
    const length = passwordLength(newPassword);
    if (length < NEW_PASSWORD_MIN || length > PASSWORD_MAX) {
      setError(`Пароль должен содержать от ${NEW_PASSWORD_MIN} до ${PASSWORD_MAX} символов.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api('/auth/password', 'POST', { currentPassword, newPassword });
      form.reset();
      setSuccess(true);
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось изменить пароль.');
    } finally {
      setBusy(false);
    }
  }

  return <section className="settings-section" aria-labelledby="password-settings-title">
    <div className="section-heading"><div><h2 id="password-settings-title">Смена пароля</h2><p>После смены пароля вход на других устройствах потребуется заново.</p></div></div>
    <form className="stack-form" onSubmit={submitPassword}>
      <input type="hidden" name="username" value={email} autoComplete="username"/>
      <label htmlFor="settings-current-password">Текущий пароль<input id="settings-current-password" name="currentPassword" type="password" autoComplete="current-password" maxLength={PASSWORD_INPUT_MAX} required/></label>
      <div className="form-field"><label htmlFor="settings-new-password">Новый пароль</label><input id="settings-new-password" name="newPassword" type="password" autoComplete="new-password" maxLength={PASSWORD_INPUT_MAX} aria-describedby="settings-password-hint" required/><small id="settings-password-hint">Минимум {NEW_PASSWORD_MIN} символов.</small></div>
      <label htmlFor="settings-confirm-password">Повторите новый пароль<input id="settings-confirm-password" name="confirmPassword" type="password" autoComplete="new-password" maxLength={PASSWORD_INPUT_MAX} required/></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      {success && <p role="status">Пароль изменён. Прежние сеансы завершены.</p>}
      <div className="settings-actions"><button type="submit" className="button primary" disabled={busy}>{busy ? 'Сохраняем…' : 'Изменить пароль'}</button></div>
    </form>
  </section>;
}

export function InviteDialog({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const result = await api<{ url: string }>(`/workspaces/${workspace.id}/invites`, 'POST', { email: field(data, 'email'), role: field(data, 'role') });
      setUrl(new URL(result.url, window.location.origin).href);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Приглашение не создано.');
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title="Пригласить участника" onClose={onClose}>
    {url ? <div className="stack-form">
      <p className="dialog-copy">Отправьте эту ссылку человеку, которого пригласили. Для вступления ему нужен аккаунт с указанной почтой.</p>
      <label>Ссылка-приглашение<input value={url} readOnly onFocus={(event) => event.currentTarget.select()}/></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button primary" onClick={async () => {
        try { await navigator.clipboard.writeText(url); setCopied(true); } catch { setError('Выделите и скопируйте ссылку из поля.'); }
      }}>{copied ? <Check size={16}/> : <Copy size={16}/>} {copied ? 'Скопировано' : 'Скопировать ссылку'}</button></div>
    </div> : <form className="stack-form" onSubmit={submit}>
      <label>Электронная почта<input type="email" autoComplete="off" name="email" required autoFocus/></label>
      <label>Роль<select name="role" defaultValue="editor">{assignable.filter((role) => workspace.role === 'owner' || role !== 'admin').map((role) => <option key={role} value={role}>{roleLabels[role]}</option>)}</select></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button className="button primary" type="submit" disabled={busy}>{busy ? 'Создаём…' : 'Создать ссылку'}</button></div>
    </form>}
  </Dialog>;
}

export function Settings({ user, workspace, submit, onInvite, onLogout }: {
  user: User;
  workspace: Workspace | null;
  submit: (path: string, method: string, data?: unknown, message?: string, session?: boolean) => Promise<boolean>;
  onInvite: () => void;
  onLogout: () => void;
}) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const [saving, setSaving] = useState('');
  const [sessionVersion, setSessionVersion] = useState(0);
  const [failedRemoval, setFailedRemoval] = useState(false);
  const manage = canManage(workspace?.role);

  async function commit(key: string, path: string, method: string, body?: unknown, message?: string, session?: boolean) {
    setSaving(key);
    try { return await submit(path, method, body, message, session); } finally { setSaving(''); }
  }

  return <>
    <div className="settings-grid">
      <section className="settings-section">
        <div className="section-heading"><div><h2>Профиль</h2><p>{user.email}</p></div><Avatar name={user.name} src={user.avatarUrl}/></div>
        <form className="stack-form" key={`${user.name}-${user.avatarUrl ?? ''}`} onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void commit('profile', '/profile', 'PATCH', { name: field(form, 'name'), avatarUrl: field(form, 'avatarUrl') || null }, 'Профиль обновлён', true);
        }}>
          <label>Имя<input name="name" defaultValue={user.name} required maxLength={80} autoComplete="name"/></label>
          <label>Адрес изображения профиля<input name="avatarUrl" defaultValue={user.avatarUrl ?? ''} type="url" placeholder="https://" maxLength={2048}/></label>
          <div className="settings-actions"><button type="submit" className="button primary" disabled={Boolean(saving)}>{saving === 'profile' ? 'Сохраняем…' : 'Сохранить профиль'}</button><button type="button" className="button secondary" onClick={onLogout}><LogOut size={15}/> Выйти</button></div>
        </form>
      </section>
      {workspace && <section className="settings-section">
        <div className="section-heading"><div><h2>Пространство</h2><p>Ваша роль — {roleLabels[workspace.role].toLocaleLowerCase('ru-RU')}</p></div></div>
        <form className="stack-form" key={`${workspace.id}-${workspace.name}-${workspace.description}`} onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void commit('space', `/workspaces/${workspace.id}`, 'PATCH', { name: field(form, 'name'), description: field(form, 'description') }, 'Пространство обновлено', true);
        }}>
          <label>Название<input name="name" defaultValue={workspace.name} required maxLength={140} readOnly={!manage}/></label>
          <label>Описание<textarea name="description" defaultValue={workspace.description ?? ''} rows={2} maxLength={2000} readOnly={!manage}/></label>
          {manage && <div className="settings-actions"><button type="submit" className="button primary" disabled={Boolean(saving)}>{saving === 'space' ? 'Сохраняем…' : 'Сохранить пространство'}</button></div>}
        </form>
      </section>}
      <PasswordSettings email={user.email} onChanged={() => setSessionVersion(value => value + 1)}/>
      <SessionSettings key={sessionVersion}/>
    </div>
    {workspace && <section className="settings-section members-section">
      <div className="section-heading"><div><h2>Участники</h2><p>{workspace.members.length} в пространстве</p></div>{manage && <button type="button" className="button secondary" onClick={onInvite}><UserPlus size={16}/> Пригласить</button>}</div>
      <ul className="plain-list">{workspace.members.map((member) => {
        const editable = manage && member.id !== user.id && member.role !== 'owner' && (workspace.role === 'owner' || member.role !== 'admin');
        return <li className="member-row" key={member.id}>
          <Avatar name={member.name} src={member.avatarUrl}/><div className="member-text"><strong>{member.name}</strong><small>{member.email}</small></div>
          {editable ? <><select aria-label={`Роль: ${member.name}`} value={member.role} disabled={Boolean(saving)} onChange={(event) => void commit(member.id, `/workspaces/${workspace.id}/members/${member.id}`, 'PATCH', { role: event.target.value as Role }, 'Роль изменена')}>
            {assignable.filter((role) => workspace.role === 'owner' || role !== 'admin').map((role) => <option key={role} value={role}>{roleLabels[role]}</option>)}
          </select><button type="button" className="link-button danger-text" onClick={() => { setFailedRemoval(false); setConfirm(member.id); }}>Убрать</button></> : <span className="member-role">{roleLabels[member.role]}</span>}
        </li>;
      })}</ul>
    </section>}
    {workspace && confirm && <Dialog title="Отозвать доступ?" onClose={() => setConfirm(null)}>
      <p className="dialog-copy">Участник потеряет доступ к документам этого пространства.</p>
      {failedRemoval && <p className="form-error" role="alert">Доступ отозвать не удалось.</p>}
      <div className="dialog-actions"><button type="button" className="button secondary" onClick={() => setConfirm(null)}>Отмена</button><button type="button" className="button danger" disabled={Boolean(saving)} onClick={() => void commit(confirm, `/workspaces/${workspace.id}/members/${confirm}`, 'DELETE', undefined, 'Доступ отозван').then((done) => { if (done) setConfirm(null); else setFailedRemoval(true); })}>Отозвать</button></div>
    </Dialog>}
  </>;
}
