'use client';

import { Check, Clock3, Eye, MessageSquare, RotateCcw, Send, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { CommentAnchor } from '../editor/DocumentEditor';
import { api, dateLabel, type Member } from './model';
import { Avatar, Dialog, EmptyState, IconButton } from './Primitives';

type Author = { id: string; name: string; avatarUrl: string | null };
type Message = { id: string; body: string; createdAt: string; author: Author };
type Thread = Message & { anchor: CommentAnchor | null; resolvedAt: string | null; replies: Message[] };
type Version = { id: string; createdAt: string; label: string | null; revision: number };

function Panel({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  return <aside className="document-panel" aria-label={title}><header className="panel-heading"><h2>{title}</h2><IconButton label="Закрыть панель" onClick={onClose}><X size={18}/></IconButton></header><div className="panel-scroll">{children}</div></aside>;
}

function MessageLine({ message, members }: { message: Message; members: Member[] }) {
  const names = members.map((member) => member.name).sort((a, b) => b.length - a.length);
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = escaped.length ? new RegExp(`(@(?:${escaped.join('|')})(?=\\s|$|[.,!?]))`, 'gu') : undefined;
  const fragments = pattern ? message.body.split(pattern) : [message.body];
  return <div className="message"><Avatar name={message.author.name} src={message.author.avatarUrl}/><div>
    <div className="message-meta"><strong>{message.author.name}</strong><time dateTime={message.createdAt}>{dateLabel(message.createdAt)}</time></div>
    <p>{fragments.map((fragment, index) => index % 2 === 1 ? <mark className="mention" key={index}>{fragment}</mark> : fragment)}</p>
  </div></div>;
}

function ReplyForm({ members, label, onSubmit, compact = false }: { members: Member[]; label: string; onSubmit: (body: string) => Promise<boolean>; compact?: boolean }) {
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const text = useRef<HTMLTextAreaElement>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try { if (await onSubmit(body.trim())) setBody(''); } finally { setBusy(false); }
  }

  return <form className={`reply-form ${compact ? 'compact' : ''}`} onSubmit={submit}>
    <textarea ref={text} aria-label={label} placeholder={label} value={body} onChange={(event) => setBody(event.target.value)} rows={compact ? 2 : 3} maxLength={4000} required/>
    <div className="reply-actions">
      {members.length > 1 && <select aria-label="Упомянуть участника" value="" onChange={(event) => {
        const name = event.target.value;
        if (!name) return;
        const start = text.current?.selectionStart ?? body.length;
        const end = text.current?.selectionEnd ?? body.length;
        const lead = start > 0 && !/\s/u.test(body[start - 1] ?? '') ? ' ' : '';
        const mention = `${lead}@${name} `;
        setBody(`${body.slice(0, start)}${mention}${body.slice(end)}`.slice(0, 4000));
        requestAnimationFrame(() => { text.current?.focus(); text.current?.setSelectionRange(start + mention.length, start + mention.length); });
      }}><option value="">@ Упомянуть</option>{members.map((member) => <option key={member.id} value={member.name}>{member.name}</option>)}</select>}
      <button type="submit" className="button primary" disabled={busy || !body.trim()}>{compact ? 'Ответить' : 'Отправить'} <Send size={14}/></button>
    </div>
  </form>;
}

export function Comments({ documentId, anchor, onClearAnchor, onJump, editable, members, onClose }: {
  documentId: string;
  anchor: CommentAnchor | null;
  onClearAnchor: () => void;
  onJump: (anchor: CommentAnchor) => boolean;
  editable: boolean;
  members: Member[];
  onClose: () => void;
}) {
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [error, setError] = useState('');
  const path = `/documents/${documentId}/comments`;

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try { setThreads((await api<{ threads: Thread[] }>(path, 'GET', undefined, signal)).threads); }
    catch (cause) { if (!signal?.aborted) setError(cause instanceof Error ? cause.message : 'Не удалось загрузить обсуждения.'); }
  }, [path]);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh(controller.signal); }, 7000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [refresh]);

  async function change(url: string, method: string, payload: unknown) {
    setError('');
    try { await api(url, method, payload); await refresh(); return true; }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Не удалось сохранить обсуждение.'); return false; }
  }

  return <Panel title="Обсуждения" onClose={onClose}>
    {error && <p className="form-error" role="alert">{error}</p>}
    {editable && <div className="panel-compose">
      {anchor && <div className="anchor-label"><span>«{anchor.quote || 'Выделенный фрагмент'}»</span><IconButton label="Убрать привязку" onClick={onClearAnchor}><X size={15}/></IconButton></div>}
      <ReplyForm label={anchor ? 'Комментарий к фрагменту' : 'Комментарий к документу'} members={members} onSubmit={async (body) => {
        const added = await change(path, 'POST', { body, ...(anchor ? { anchor } : {}) });
        if (added) onClearAnchor();
        return added;
      }}/>
    </div>}
    {threads === null && !error && <p className="quiet-text" role="status">Загружаем обсуждения…</p>}
    {threads?.length === 0 && <EmptyState icon={<MessageSquare size={20}/>} title="Обсуждений пока нет"/>}
    {threads && <ul className="plain-list thread-list">{threads.map((thread) => <li className="thread" key={thread.id}>
      {thread.anchor && <button type="button" className="anchor-label anchor-jump" onClick={() => { if (!onJump(thread.anchor as CommentAnchor)) setError('Фрагмент удалён или его положение уже недоступно.'); }}>«{thread.anchor.quote || 'Фрагмент документа'}»</button>}
      {thread.resolvedAt && <span className="resolved-label"><Check size={14}/> Закрыто</span>}
      <MessageLine message={thread} members={members}/>
      {thread.replies.map((reply) => <div key={reply.id} className="thread-reply"><MessageLine message={reply} members={members}/></div>)}
      {editable && <div className="thread-actions">
        {!thread.resolvedAt && <button className="link-button" type="button" onClick={() => setReplyTo(replyTo === thread.id ? null : thread.id)}>Ответить</button>}
        <button className="link-button" type="button" onClick={() => void change(`${path}/${thread.id}`, 'PATCH', { resolved: !thread.resolvedAt })}>{thread.resolvedAt ? 'Открыть снова' : 'Закрыть'}</button>
      </div>}
      {replyTo === thread.id && !thread.resolvedAt && <ReplyForm label="Ответ" compact members={members} onSubmit={async (body) => {
        const added = await change(path, 'POST', { body, parentId: thread.id });
        if (added) setReplyTo(null);
        return added;
      }}/>}
    </li>)}</ul>}
  </Panel>;
}

export function History({ documentId, editable, canSnapshot, onRestored, onClose }: {
  documentId: string;
  editable: boolean;
  canSnapshot: boolean;
  onRestored: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [candidate, setCandidate] = useState<Version | null>(null);
  const [preview, setPreview] = useState<Version | null>(null);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = `/documents/${documentId}/versions`;

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try { setVersions((await api<{ versions: Version[] }>(path, 'GET', undefined, signal)).versions); }
    catch (cause) { if (!signal?.aborted) setError(cause instanceof Error ? cause.message : 'Не удалось загрузить историю.'); }
  }, [path]);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  async function change(restore?: string) {
    setBusy(true);
    setError('');
    try {
      if (restore) {
        await api(`${path}/${restore}/restore`, 'POST', {});
        setCandidate(null);
        await onRestored();
      } else {
        await api(path, 'POST', { label: label.trim() || 'Ручной снимок' });
        setLabel('');
      }
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось сохранить версию.');
    } finally {
      setBusy(false);
    }
  }

  return <Panel title="История версий" onClose={onClose}>
    {error && <p className="form-error" role="alert">{error}</p>}
    {editable && <form className="stack-form panel-compose" onSubmit={(event) => { event.preventDefault(); void change(); }}>
      <label>Название версии <small>по желанию</small><input value={label} onChange={(event) => setLabel(event.target.value)} maxLength={100}/></label>
      <button type="submit" className="button secondary" disabled={busy || !canSnapshot}><Clock3 size={16}/> Сохранить версию</button>
      {!canSnapshot && <small className="quiet-text">Дождитесь синхронизации документа.</small>}
    </form>}
    {versions === null && !error && <p className="quiet-text" role="status">Загружаем историю…</p>}
    {versions?.length === 0 && <EmptyState icon={<Clock3 size={20}/>} title="Версий пока нет"/>}
    {versions && <ul className="plain-list version-list">{versions.map((version) => <li key={version.id}>
      <span className="version-icon"><Clock3 size={16}/></span><div><strong>{version.label || `Версия ${version.revision}`}</strong><time dateTime={version.createdAt}>{dateLabel(version.createdAt)}</time></div>
      <IconButton label={`Просмотреть версию «${version.label || version.revision}»`} onClick={() => setPreview(version)}><Eye size={17}/></IconButton>
      {editable && <IconButton label="Восстановить версию" disabled={busy || !canSnapshot} onClick={() => setCandidate(version)}><RotateCcw size={17}/></IconButton>}
    </li>)}</ul>}
    {preview && <VersionPreview key={preview.id} version={preview} path={path} onClose={() => setPreview(null)} onRestore={editable && canSnapshot ? () => { setPreview(null); setCandidate(preview); } : undefined}/>}
    {candidate && <Dialog title="Восстановить версию?" onClose={() => setCandidate(null)}>
      <p className="dialog-copy">Откроется версия от {dateLabel(candidate.createdAt)}. Текущая версия сохранится в истории.</p>
      <div className="dialog-actions"><button type="button" className="button secondary" onClick={() => setCandidate(null)}>Отмена</button><button type="button" className="button primary" disabled={busy} onClick={() => void change(candidate.id)}>Восстановить</button></div>
    </Dialog>}
  </Panel>;
}

function VersionPreview({ version, path, onClose, onRestore }: { version: Version; path: string; onClose: () => void; onRestore?: () => void }) {
  const [snapshot, setSnapshot] = useState<{ version: Version; text: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void api<{ version: Version; text: string }>(`${path}/${version.id}`, 'GET', undefined, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setSnapshot(result); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Версия недоступна.'); });
    return () => controller.abort();
  }, [path, version.id]);

  const metadata = snapshot?.version ?? version;
  return <Dialog title={metadata.label || `Версия ${metadata.revision}`} onClose={onClose}>
    <p className="dialog-copy"><time dateTime={metadata.createdAt}>{dateLabel(metadata.createdAt)}</time></p>
    {error ? <p className="form-error" role="alert">{error}</p> : snapshot ? <div className="version-preview" aria-label="Текст сохранённой версии" tabIndex={0}>
      {snapshot.text ? <pre>{snapshot.text}</pre> : <p className="quiet-text">В этой версии ещё нет текста.</p>}
    </div> : <p className="quiet-text" role="status">Загружаем сохранённую версию…</p>}
    {onRestore && snapshot && <div className="dialog-actions"><button type="button" className="button secondary" onClick={onRestore}><RotateCcw size={16}/> Восстановить версию</button></div>}
  </Dialog>;
}
