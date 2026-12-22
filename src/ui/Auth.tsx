'use client';

import { ArrowRight, Clapperboard } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { NEW_PASSWORD_MIN, PASSWORD_INPUT_MAX, PASSWORD_MAX, passwordLength } from '../password-limits';
import { api, field } from './model';
import { Brand } from './Primitives';

export function Auth({ invitation, onAuthenticated }: { invitation: string | null; onAuthenticated: () => Promise<void> }) {
  const [register, setRegister] = useState(Boolean(invitation));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const credentials = { email: field(form, 'email'), password: String(form.get('password') ?? '') };
    if (register && passwordLength(credentials.password) < NEW_PASSWORD_MIN) {
      setError(`Используйте минимум ${NEW_PASSWORD_MIN} символов.`);
      return;
    }
    if (passwordLength(credentials.password) > PASSWORD_MAX) {
      setError(`Используйте не более ${PASSWORD_MAX} символов.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api(`/auth/${register ? 'register' : 'login'}`, 'POST', register ? { ...credentials, name: field(form, 'name') } : credentials);
      await onAuthenticated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось войти. Повторите попытку.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-layout">
      <aside className="auth-visual" aria-hidden="true">
        <div className="auth-brand"><Brand/></div>
        <div className="slate-art" aria-hidden="true">
          <div className="slate-hinge"/>
          <div className="slate-top"/>
          <div className="slate-bottom"><Clapperboard size={98} strokeWidth={1}/><div/><div/><div/></div>
        </div>
        <p>Сценарии роликов<br/>и идеи команды.</p>
      </aside>
      <section className="auth-main" aria-labelledby="auth-title">
        <div className="auth-form-wrap">
          <div className="auth-mobile-brand"><Brand/></div>
          {invitation && <div className="invitation-hint">Вас пригласили в рабочее пространство. Войдите с адресом, на который вы получили приглашение.</div>}
          <h1 id="auth-title">{register ? 'Создать аккаунт' : 'Войти в Дубль'}</h1>
          <form className="stack-form" onSubmit={submit} key={String(register)}>
            {register && <label>Имя<input autoComplete="name" name="name" required maxLength={80}/></label>}
            <label>Электронная почта<input autoComplete="username" type="email" name="email" required maxLength={254}/></label>
            <div className="form-field"><label htmlFor="auth-password">Пароль</label><input id="auth-password" autoComplete={register ? 'new-password' : 'current-password'} type="password" name="password" required maxLength={PASSWORD_INPUT_MAX} aria-describedby={register ? 'password-hint' : undefined}/>{register && <small id="password-hint">Минимум {NEW_PASSWORD_MIN} символов. Можно использовать парольную фразу.</small>}</div>
            {error && <p role="alert" className="form-error">{error}</p>}
            <button type="submit" className="button primary auth-submit" disabled={busy}>{busy ? 'Подождите…' : register ? 'Создать аккаунт' : 'Войти'}<ArrowRight size={17}/></button>
          </form>
          <p className="auth-switch">{register ? 'Уже есть аккаунт?' : 'Впервые здесь?'} <button type="button" className="link-button" onClick={() => { setRegister(!register); setError(''); }}>{register ? 'Войти' : 'Зарегистрироваться'}</button></p>
        </div>
      </section>
    </main>
  );
}
