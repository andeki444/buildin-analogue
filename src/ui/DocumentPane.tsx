'use client';

import Link from 'next/link';
import { stages, stageLabels, nextLabels, type Stage } from '../workflow';
import dynamic from 'next/dynamic';
import { ArrowRight, Check, ChevronRight, Clock3, Link2, Cloud, CloudOff, Download, FileUp, LoaderCircle, MessageSquare, MoreHorizontal, NotebookPen, Star, TriangleAlert, UserPlus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { CommentAnchor, EditorControls, EditorState } from '../editor/DocumentEditor';
import { Avatar, Dialog, IconButton, KindIcon } from './Primitives';
import { Comments, History } from './DocumentPanels';
import { canEdit, canManage, isActive, kindLabels, type DocumentItem, type Member, type OpenDocument, type User } from './model';

const DocumentEditor = dynamic(() => import('../editor/DocumentEditor'), { ssr: false, loading: () => <p className="editor-loading" role="status">Загружаем редактор…</p> });

const statuses = {
  connecting: { label: 'Подключение', Icon: LoaderCircle },
  saving: { label: 'Сохранение', Icon: Cloud },
  synced: { label: 'Синхронизировано', Icon: Check },
  offline: { label: 'Нет соединения', Icon: CloudOff },
  error: { label: 'Ошибка сохранения', Icon: TriangleAlert },
  forbidden: { label: 'Доступ закрыт', Icon: TriangleAlert },
};

export function DocumentPane({ entry, user, members, drawer, onProject, onInvite, onActions, onTitle, onFavorite, onRefresh, onRefreshDocument, onStage, notes, parent, onNewNote, onWorkflow }: {
  entry: OpenDocument;
  user: User;
  members: Member[];
  drawer: ReactNode;
  onProject: () => void;
  onInvite: () => void;
  onActions: () => void;
  onTitle: (title: string) => Promise<boolean>;
  onFavorite: (favorite: boolean) => Promise<boolean>;
  onRefresh: () => Promise<unknown>;
  onRefreshDocument: () => Promise<void>;
  onStage: (stage: Stage) => Promise<boolean>;
  onWorkflow: (stage: Stage | 'notes') => void;
  notes: DocumentItem[];
  parent?: DocumentItem;
  onNewNote: () => void;
}) {
  const document = entry.document;
  const [title, setTitle] = useState(document.title);
  const [favorite, setFavorite] = useState(document.favorite);
  const [state, setState] = useState<EditorState>({ status: 'connecting', participants: [] });
  const [controls, setControls] = useState<EditorControls | null>(null);
  const [panel, setPanel] = useState<'comments' | 'history' | null>(null);
  const [anchor, setAnchor] = useState<CommentAnchor | null>(null);
  const [copied, setCopied] = useState(false);
  const [manualLink, setManualLink] = useState('');
  const [transfer, setTransfer] = useState(false);
  const [notice, setNotice] = useState('');
  const [favoriteSaving, setFavoriteSaving] = useState(false);
  const [titleSaving, setTitleSaving] = useState(false);
  const [reviewSaving, setReviewSaving] = useState(false);
  const [workflowError, setWorkflowError] = useState('');
  const liveStatus = useRef<EditorState['status']>('connecting');
  const titleRequest = useRef<Promise<boolean> | null>(null);
  const reviewRequest = useRef(false);
  const video = document.kind === 'video';
  const stage = document.stage;
  const nextStage = stages[stages.indexOf(stage) + 1];
  const stageDisabled = reviewSaving || titleSaving || state.status !== 'synced';
  const allowed = canEdit(entry.workspace.role) && isActive(document) && state.status !== 'forbidden';
  const writable = allowed;
  const editable = writable && !reviewSaving;
  const status = statuses[state.status];
  const participants = state.participants.filter((person) => person.id !== user.id);
  const uniqueParticipants = [...new Map(participants.map((person) => [person.id, person])).values()];
  const previousTitle = useRef(document.title);
  const committedTitle = useRef(document.title);

  const receiveState = useCallback((next: EditorState) => {
    liveStatus.current = next.status;
    setState(next);
  }, []);

  useEffect(() => {
    if (video && state.reviewAt !== undefined && state.reviewAt !== (document.reviewAt ?? null) && !reviewSaving) {
      void onRefreshDocument().catch(() => {});
    }
  }, [video, state.reviewAt, document.reviewAt, onRefreshDocument, reviewSaving]);

  useEffect(() => {
    const previous = previousTitle.current;
    previousTitle.current = document.title;
    committedTitle.current = document.title;
    setTitle((current) => current === previous ? document.title : current);
  }, [document.title]);

  function commitTitle(current = title): Promise<boolean> {
    if (!writable) return Promise.resolve(false);
    const next = current.trim();
    if (titleRequest.current) return titleRequest.current.then((saved) => saved && commitTitle(current));
    if (!next) { setTitle(committedTitle.current); return Promise.resolve(true); }
    if (next === committedTitle.current) return Promise.resolve(true);
    setTitleSaving(true);
    titleRequest.current = onTitle(next).then((saved) => {
      if (saved) committedTitle.current = next;
      setTitle((draft) => draft.trim() === next ? committedTitle.current : draft);
      return saved;
    }).finally(() => { titleRequest.current = null; setTitleSaving(false); });
    return titleRequest.current;
  }

  async function changeStage(target: Stage) {
    if (!allowed || reviewRequest.current || liveStatus.current !== 'synced') return;
    reviewRequest.current = true;
    setWorkflowError('');
    setReviewSaving(true);
    try {
      if (!await commitTitle() || liveStatus.current !== 'synced') {
        setWorkflowError('Дождитесь, пока изменения сохранятся.');
        return;
      }
      await onStage(target);
    } finally {
      reviewRequest.current = false;
      setReviewSaving(false);
    }
  }

  async function toggleFavorite() {
    setFavoriteSaving(true);
    try { if (await onFavorite(!favorite)) setFavorite(!favorite); } finally { setFavoriteSaving(false); }
  }

  async function importMarkdown(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = new FormData(event.currentTarget).get('import');
    setNotice('');
    if (!(file instanceof File) || !file.size || file.size > 350_000) {
      setNotice('Выберите непустой файл Markdown размером до 350 КБ.'); return;
    }
    try {
      if (!controls?.importMarkdown(await file.text())) { setNotice('Не удалось импортировать Markdown. Проверьте формат документа.'); return; }
      setTransfer(false);
    } catch {
      setNotice('Файл прочитать не удалось.');
    }
  }

  return <>
    <header className="topbar document-topbar">
      <div className="breadcrumbs">{drawer}<button type="button" className="breadcrumb-project" onClick={video ? () => onWorkflow(stage) : document.isNote ? () => onWorkflow('notes') : onProject} title={video ? undefined : entry.project.name}>{video ? stageLabels[stage] : document.isNote ? 'Заметки' : entry.project.name}</button><ChevronRight size={15} className="breadcrumb-divider" aria-hidden="true"/><span className="breadcrumb-doc" title={title}><KindIcon kind={document.kind} size={15}/><span>{title}</span></span></div>
      <div className="topbar-controls">
        <span className={`save-indicator save-${state.status}`} role="status" title={status.label}><status.Icon size={16} aria-hidden="true"/><span className="save-label">{status.label}</span></span>
        <span className="participant-list" aria-label={`Участников в документе: ${uniqueParticipants.length + 1}`}>
          <Avatar name={user.name} src={user.avatarUrl}/>{uniqueParticipants.slice(0, 3).map((person) => <Avatar key={person.id} name={person.name} src={person.avatarUrl} color={person.color}/>)}
          {uniqueParticipants.length > 3 && <span className="avatar extra-participants">+{uniqueParticipants.length - 3}</span>}
        </span>
        <IconButton label={favorite ? 'Убрать из избранного' : 'Добавить в избранное'} aria-pressed={favorite} disabled={favoriteSaving || state.status === 'forbidden'} onClick={() => void toggleFavorite()} className="desktop-document-action"><Star size={18} fill={favorite ? 'currentColor' : 'none'}/></IconButton>
        <IconButton label="Обсуждения" aria-pressed={panel === 'comments'} onClick={() => { setAnchor(null); setPanel(panel === 'comments' ? null : 'comments'); }}><MessageSquare size={18}/></IconButton>
        <IconButton label="История версий" aria-pressed={panel === 'history'} className="desktop-document-action" onClick={() => setPanel(panel === 'history' ? null : 'history')}><Clock3 size={18}/></IconButton>
        <IconButton label="Действия с документом" onClick={() => { setCopied(false); setManualLink(''); setTransfer(true); }}><MoreHorizontal size={19}/></IconButton>
        {canManage(entry.workspace.role) && <button type="button" className="button secondary invite-button" onClick={onInvite}><UserPlus size={16}/><span>Пригласить</span></button>}
      </div>
    </header>
    {state.status === 'forbidden' ? <main className="workspace-main"><div className="restriction" role="alert"><TriangleAlert size={21}/><div><h1>Доступ к документу закрыт</h1><p>Обновите список пространств, чтобы посмотреть доступные документы.</p><button className="button secondary" type="button" onClick={onProject}>К проекту</button></div></div></main> :
      <div className={`document-layout ${panel ? 'has-panel' : ''}`}>
        <main className="document-main" id="main-content">
          <div className="document-body">
            <div className="document-meta"><span className="document-type"><KindIcon kind={document.kind} size={17}/>{document.isNote ? 'Заметка' : kindLabels[document.kind]}{!isActive(document) && <span className="archived-label">В архиве</span>}</span><span className={`mobile-save save-${state.status}`} role="status"><status.Icon size={14}/>{status.label}</span></div>
            <h1 className="document-title">{writable ? <textarea rows={1} aria-label="Название документа" value={title} maxLength={140} readOnly={reviewSaving} onChange={(event) => setTitle(event.target.value.replace(/[\r\n]+/g, ' '))}
              ref={node => {
                if (!node || CSS.supports('field-sizing', 'content')) return;
                const resize = () => { node.style.height = 'auto'; node.style.height = node.scrollHeight + 'px'; };
                resize();
                window.addEventListener('resize', resize);
                return () => window.removeEventListener('resize', resize);
              }} onBlur={() => void commitTitle()} onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
              if (event.key === 'Escape') setTitle(document.title);
            }}/> : title}</h1>
            {parent && <Link className="note-parent" href={`/documents/${parent.id}`}>← {parent.title}</Link>}
            {video && <div className="document-workflow">
              {allowed ? <select aria-label="Этап ролика" data-stage={stage} value={stage} disabled={stageDisabled} onChange={event => void changeStage(event.target.value as Stage)}>
                {stages.map(value => <option key={value} value={value}>{stageLabels[value]}</option>)}
              </select> : <span>{stageLabels[stage]}</span>}
              {(allowed || notes.length > 0) && <details className="video-notes">
                <summary><NotebookPen size={16}/> Заметки{notes.length > 0 && ` (${notes.length})`}</summary>
                <div>{notes.map(note => <Link key={note.id} href={`/documents/${note.id}`}>{note.title}</Link>)}
                  {allowed && <button type="button" onClick={onNewNote}>Добавить заметку</button>}</div>
              </details>}
              {allowed && nextStage && <button type="button" className="button primary" disabled={stageDisabled}
                title={stageDisabled ? 'Дождитесь синхронизации' : undefined} onClick={() => void changeStage(nextStage)}>
                {nextLabels[stage]} <ArrowRight size={16}/>
              </button>}
              {workflowError && <span className="form-error" role="alert">{workflowError}</span>}
            </div>}
            <DocumentEditor documentId={document.id} workspaceId={entry.workspace.id} kind={document.kind} editable={editable} user={user} wsUrl={entry.wsUrl}
              comparison={entry.comparison} onStateChange={receiveState} onEditorReady={setControls} onCommentSelection={(value) => { setAnchor(value); setPanel('comments'); }}/>
          </div>
        </main>
        {panel === 'comments' && <Comments documentId={document.id} anchor={anchor} onClearAnchor={() => setAnchor(null)} onJump={(selected) => {
          const jumped = Boolean(controls?.jumpToAnchor(selected));
          if (jumped && window.matchMedia('(max-width: 1100px)').matches) setPanel(null);
          return jumped;
        }} editable={allowed} members={members} onClose={() => setPanel(null)}/>}
        {panel === 'history' && <History documentId={document.id} editable={editable} canSnapshot={state.status === 'synced'} onRestored={onRefresh} onClose={() => setPanel(null)}/>}
      </div>}
    {transfer && <Dialog title="Документ" onClose={() => { setTransfer(false); setNotice(''); }}>
      <div className="dialog-menu transfer-actions">
        {canManage(entry.workspace.role) && <button type="button" onClick={() => { setTransfer(false); onInvite(); }}><UserPlus size={16}/> Пригласить участника</button>}
        <button type="button" onClick={async () => {
          const url = new URL('/documents/' + document.id, window.location.origin).href;
          try { await navigator.clipboard.writeText(url); setCopied(true); }
          catch { setManualLink(url); }
        }}><Link2 size={16}/>{copied ? 'Ссылка скопирована' : 'Скопировать ссылку'}</button>
        {manualLink && <input aria-label="Ссылка на документ" value={manualLink} readOnly onFocus={event => event.currentTarget.select()}/>}
        <button type="button" onClick={() => { setTransfer(false); setPanel('history'); }}><Clock3 size={16}/> История версий</button>
        <button type="button" disabled={favoriteSaving || state.status === 'forbidden'} onClick={() => void toggleFavorite()}><Star size={16}/>{favorite ? 'Убрать из избранного' : 'Добавить в избранное'}</button>
        {editable && <button type="button" onClick={() => { setTransfer(false); onActions(); }}><MoreHorizontal size={16}/> Переименовать, переместить, дублировать</button>}
        <button type="button" disabled={!controls || state.status === 'forbidden'} onClick={() => controls?.export('markdown', title)}><Download size={16}/> Экспорт Markdown</button>
        <button type="button" disabled={!controls || state.status === 'forbidden'} onClick={() => { setTransfer(false); requestAnimationFrame(() => controls?.export('pdf', title)); }}><Download size={16}/> Экспорт PDF</button>
        {document.kind !== 'document' && <button type="button" disabled={!controls || state.status === 'forbidden'} onClick={() => controls?.export('screenplay', title)}><Download size={16}/> Экспорт сценария TXT</button>}
      </div>
      {editable && <form className="stack-form transfer-import" onSubmit={importMarkdown}><label>Импорт Markdown<input type="file" name="import" accept=".md,.markdown,text/markdown,text/plain" required/><small>Текст добавится в конец документа.</small></label>{notice && <p className="form-error" role="alert">{notice}</p>}<button type="submit" className="button secondary" disabled={!controls}><FileUp size={16}/> Импортировать</button></form>}
    </Dialog>}
  </>;
}
