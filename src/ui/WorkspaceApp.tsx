'use client';

import { isStage, stageLabels, type Stage } from '../workflow';
import { ProductionBoard } from './ProductionBoard';
import { usePathname, useRouter } from 'next/navigation';
import { Check, FolderPlus, Menu, PanelLeft, Plus, TriangleAlert, UserPlus, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Auth } from './Auth';
import { DocumentPane } from './DocumentPane';
import { CreateDialog, EntryDialog, type CreateRequest } from './EntryDialogs';
import { IdeaForm } from './IdeaForm';
import { Ideas } from './Ideas';
import { InviteDialog, Settings } from './Settings';
import { Sidebar, type Location, type View } from './Sidebar';
import { Favorites, Home, PageHeading, ProjectView, ScriptLane, SearchView, StoredEntries } from './WorkspaceViews';
import { Brand, Dialog, EmptyState, IconButton } from './Primitives';
import { api, canEdit, canManage, isActive, type DocumentItem, type EntryIdentity, type OpenDocument, type Session, type Workspace } from './model';

type Notice = { error: boolean; text: string };
const viewLabels: Record<View, string> = {
  home: 'Обзор', project: 'Проект', search: 'Поиск', favorites: 'Избранное', ideas: 'Идеи', ...stageLabels, notes: 'Заметки', board: 'Доска роликов', trash: 'Корзина', archive: 'Архив', settings: 'Настройки',
};

export default function WorkspaceApp() {
  const router = useRouter();
  const pathname = usePathname();
  const documentId = pathname.split('/')[1] === 'documents' ? pathname.split('/')[2] || null : null;
  const [session, setSession] = useState<Session | null>(null);
  const [workspaceId, setWorkspaceId] = useState('');
  const [data, setData] = useState<Workspace | null>(null);
  const [open, setOpen] = useState<OpenDocument | null>(null);
  const [view, setView] = useState<View>('home');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [create, setCreate] = useState<CreateRequest | null>(null);
  const [newIdea, setNewIdea] = useState(false);
  const [action, setAction] = useState<EntryIdentity | null>(null);
  const [invite, setInvite] = useState(false);
  const [invitation, setInvitation] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [quickSearch, setQuickSearch] = useState(false);
  const [dark, setDark] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [startupError, setStartupError] = useState('');
  const [workspaceError, setWorkspaceError] = useState('');
  const [documentError, setDocumentError] = useState('');
  const activeRef = useRef('');
  const mobile = useRef<HTMLDialogElement>(null);
  const signedInId = session?.user?.id;

  const message = useCallback((cause: unknown) => setNotice({ error: true, text: cause instanceof Error ? cause.message : 'Не удалось выполнить действие.' }), []);

  const selectWorkspace = useCallback((id: string) => {
    if (id === activeRef.current) return;
    activeRef.current = id;
    setWorkspaceId(id);
    setData(null);
    setWorkspaceError('');
    if (id) localStorage.setItem('dubl.workspace', id);
    else localStorage.removeItem('dubl.workspace');
  }, []);

  const readSession = useCallback(async (signal?: AbortSignal) => {
    const current = await api<Session>('/session', 'GET', undefined, signal);
    if (signal?.aborted) return current;
    setSession(current);
    const remembered = activeRef.current || localStorage.getItem('dubl.workspace') || '';
    const available = current.workspaces.find((workspace) => workspace.id === remembered)?.id ?? current.workspaces[0]?.id ?? '';
    selectWorkspace(available);
    return current;
  }, [selectWorkspace]);

  useEffect(() => {
    const controller = new AbortController();
    const storedTheme = localStorage.getItem('dubl.theme');
    setCollapsed(localStorage.getItem('dubl.sidebar') === 'hidden');
    setDark(storedTheme ? storedTheme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches);
    setInvitation(new URLSearchParams(window.location.search).get('invite'));
    void readSession(controller.signal).catch((cause: unknown) => { if (!controller.signal.aborted) setStartupError(cause instanceof Error ? cause.message : 'Не удалось подключиться.'); });
    return () => controller.abort();
  }, [readSession]);

  useEffect(() => { document.documentElement.dataset.theme = dark ? 'dark' : 'light'; }, [dark]);

  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = setTimeout(() => setNotice(null), 4500);
    return () => clearTimeout(timer);
  }, [notice]);

  function changeTheme() {
    localStorage.setItem('dubl.theme', dark ? 'light' : 'dark');
    setDark(!dark);
  }

  const workspaceRequest = useRef(0);
  const readWorkspace = useCallback(async (id: string, signal?: AbortSignal) => {
    const sequence = ++workspaceRequest.current;
    const workspace = await api<Workspace>(`/workspaces/${id}`, 'GET', undefined, signal);
    if (!signal?.aborted && sequence === workspaceRequest.current && id === activeRef.current) {
      setWorkspaceError('');
      setData(workspace);
    }
    return workspace;
  }, []);

  useEffect(() => {
    if (!workspaceId) return;
    const controller = new AbortController();
    void readWorkspace(workspaceId, controller.signal).catch((cause: unknown) => {
      if (!controller.signal.aborted) setWorkspaceError(cause instanceof Error ? cause.message : 'Пространство недоступно.');
    });
    return () => controller.abort();
  }, [readWorkspace, workspaceId]);

  useEffect(() => {
    setOpen(null);
    setDocumentError('');
    if (!documentId || !signedInId) return;
    const controller = new AbortController();
    void api<OpenDocument>(`/documents/${encodeURIComponent(documentId)}`, 'GET', undefined, controller.signal).then(async (entry) => {
      if (controller.signal.aborted) return;
      selectWorkspace(entry.workspace.id);
      setOpen(entry);
      await api(`/documents/${entry.document.id}/open`, 'POST', {}, controller.signal);
      if (!controller.signal.aborted) await readWorkspace(entry.workspace.id, controller.signal);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setDocumentError(cause instanceof Error ? cause.message : 'Этот документ недоступен.');
    });
    return () => controller.abort();
  }, [documentId, signedInId, selectWorkspace, readWorkspace]);

  useEffect(() => {
    if (mobileOpen && !mobile.current?.open) mobile.current?.showModal();
    else if (!mobileOpen && mobile.current?.open) mobile.current.close();
  }, [mobileOpen]);

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 761px)');
    const close = () => { if (desktop.matches) setMobileOpen(false); };
    desktop.addEventListener('change', close);
    return () => desktop.removeEventListener('change', close);
  }, []);

  const navigate = useCallback((next: View, id?: string) => {
    setView(next);
    if (activeRef.current) void readWorkspace(activeRef.current).catch(message);
    if (id) setProjectId(id);
    if (documentId) router.push('/');
    setMobileOpen(false);
  }, [documentId, router, readWorkspace, message]);

  useEffect(() => {
    if (!signedInId || !workspaceId) return;
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || document.querySelector('dialog[open]')) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !event.defaultPrevented) {
        event.preventDefault(); setQuickSearch(true);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [signedInId, workspaceId]);

  useEffect(() => {
    if (!workspaceId || documentId || !(isStage(view) || view === 'board' || view === 'notes')) return;
    const controller = new AbortController();
    const sync = () => {
      if (document.visibilityState === 'visible') {
        void readWorkspace(workspaceId, controller.signal).catch(() => {});
      }
    };
    const timer = setInterval(sync, 15000);
    window.addEventListener('focus', sync);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener('focus', sync);
    };
  }, [workspaceId, documentId, view, readWorkspace]);

  function openDocument(id: string) {
    if (!id) return;
    router.push(`/documents/${id}`);
  }

  const refreshDocument = useCallback(async () => {
    if (!documentId) return;
    const fresh = await api<OpenDocument>(`/documents/${encodeURIComponent(documentId)}`);
    setOpen((entry) => entry?.document.id === documentId ? fresh : entry);
    if (activeRef.current === fresh.workspace.id) await readWorkspace(fresh.workspace.id);
  }, [documentId, readWorkspace]);

  function openIdeaScript(id: string, ideaId?: string) {
    if (ideaId) setData((space) => space ? { ...space, ideas: space.ideas.filter(idea => idea.id !== ideaId) } : space);
    setView('scripts');
    openDocument(id);
  }

  function requestIdea() {
    navigate('ideas');
    setNewIdea(true);
  }

  const refresh = useCallback(async () => {
    const id = activeRef.current;
    if (!id) return;
    const workspace = await readWorkspace(id);
    if (documentId && activeRef.current === id) {
      const changed = workspace.documents.find((entry) => entry.id === documentId && !entry.trashedAt && !entry.effectiveTrashedAt);
      if (changed) setOpen((entry) => entry?.document.id === changed.id ? { ...entry, workspace, project: workspace.projects.find((item) => item.id === changed.projectId) ?? entry.project, document: changed } : entry);
      else navigate(view === 'project' ? 'home' : view);
    }
    return workspace;
  }, [readWorkspace, documentId, navigate, view]);

  async function complete(event?: { workspaceId?: string; projectId?: string; documentId?: string }) {
    if (event?.workspaceId) {
      await readSession();
      selectWorkspace(event.workspaceId);
      navigate('home');
      return;
    }
    await refresh();
    if (event?.documentId && create?.kind === 'video') openIdeaScript(event.documentId);
    else if (event?.documentId) openDocument(event.documentId);
    else if (event?.projectId) navigate('project', event.projectId);
  }

  function newNote() {
    setMobileOpen(false);
    setCreate({ mode: 'entry', kind: 'document' });
  }

  async function changeStage(doc: DocumentItem, stage: Stage, follow = true) {
    setNotice(null);
    const workspaceId = activeRef.current;
    try {
      const result = await api<Pick<DocumentItem, 'id' | 'stage' | 'reviewAt' | 'scriptWords'>>(
        `/documents/${doc.id}/stage`, 'PATCH', { stage, from: doc.stage });
      if (activeRef.current !== workspaceId) return true;
      setData(space => space ? { ...space, documents: space.documents.map(item => item.id === doc.id ? { ...item, ...result } : item) } : space);
      setOpen(entry => entry?.document.id === doc.id ? { ...entry, document: { ...entry.document, ...result } } : entry);
      if (follow) navigate(stage);
      else if (workspaceId) void readWorkspace(workspaceId).catch(message);
      return true;
    } catch (cause) {
      message(cause);
      if (workspaceId) void readWorkspace(workspaceId).catch(message);
      return false;
    }
  }

  async function submit(path: string, method: string, body?: unknown, success?: string, updateSession?: boolean) {
    setNotice(null);
    try {
      await api(path, method, body);
      if (updateSession) await readSession();
      await refresh();
      if (success) setNotice({ text: success, error: false });
      return true;
    } catch (cause) {
      message(cause);
      return false;
    }
  }

  async function logout() {
    setNotice(null);
    try {
      await api('/auth/logout', 'POST', {});
      setOpen(null);
      await readSession();
      if (documentId) router.replace('/');
    } catch (cause) { message(cause); }
  }

  function clearInvitation() {
    setInvitation(null);
    const url = new URL(window.location.href);
    url.searchParams.delete('invite');
    window.history.replaceState(null, '', url);
  }

  async function acceptInvitation() {
    if (!invitation) return;
    setInviteBusy(true);
    setNotice(null);
    try {
      const result = await api<{ workspaceId: string }>(`/invitations/${encodeURIComponent(invitation)}`, 'POST', {});
      await readSession();
      if (result.workspaceId) selectWorkspace(result.workspaceId);
      clearInvitation();
      navigate('home');
      setNotice({ error: false, text: 'Вы вступили в пространство' });
    } catch (cause) { message(cause); }
    finally { setInviteBusy(false); }
  }

  function requestCreate(mode: CreateRequest['mode'], location?: Location) {
    setMobileOpen(false);
    setCreate({ mode, location });
  }

  function entryActions(entry: EntryIdentity) {
    setMobileOpen(false);
    setAction(entry);
  }

  function dropEntry(source: EntryIdentity, target: EntryIdentity) {
    if (!data) return;
    const item = data[target.type].find((value) => value.id === target.id);
    if (!item) return;
    let changes: Record<string, unknown> | null = null;
    if (source.type === 'projects' && target.type === 'projects') changes = { beforeId: item.id };
    if (source.type === 'folders' && target.type !== 'documents') {
      changes = 'projectId' in item ? { projectId: item.projectId, parentId: item.parentId, beforeId: item.id } : { projectId: item.id, parentId: null, beforeId: null };
    }
    if (source.type === 'documents') {
      if ('title' in item) changes = { projectId: item.projectId, folderId: item.folderId, parentId: item.parentId, beforeId: item.id };
      else if ('projectId' in item) changes = { projectId: item.projectId, folderId: item.id, parentId: null, beforeId: null };
      else changes = { projectId: item.id, folderId: null, parentId: null, beforeId: null };
    }
    if (changes) void submit(`/${source.type}/${source.id}`, 'PATCH', changes);
  }

  if (!session) return <main className="initial-loading"><Brand/>{startupError ? <><p role="alert">{startupError}</p><button type="button" className="button secondary" onClick={() => location.reload()}>Повторить</button></> : <p role="status">Подключаемся…</p>}</main>;
  if (!session.user) return <Auth invitation={invitation} onAuthenticated={async () => { await readSession(); }}/>;

  const user = session.user;
  const editable = canEdit(data?.role);
  const manageable = canManage(data?.role);
  const project = data?.projects.find((item) => item.id === projectId && isActive(item));
  const openEntry = open?.document.id === documentId ? open : null;
  const createWorkspace = <button type="button" className="button primary" onClick={() => requestCreate('workspace')}><Plus size={17}/> Создать пространство</button>;
  const drawer = <>
    <IconButton className="desktop-collapse" label={collapsed ? 'Показать боковую панель' : 'Скрыть боковую панель'} onClick={() => {
      localStorage.setItem('dubl.sidebar', collapsed ? 'shown' : 'hidden');
      setCollapsed(!collapsed);
    }}><PanelLeft size={17}/></IconButton>
    <IconButton label="Открыть навигацию"  className="drawer-trigger" aria-expanded={mobileOpen} onClick={() => setMobileOpen(true)}><Menu size={22}/></IconButton></>;
  const workflowView = openEntry?.document.kind === 'video' ? openEntry.document.stage : openEntry?.document.isNote ? 'notes' : null;
  const sidebar = <Sidebar user={user} workspaces={session.workspaces} workspaceId={workspaceId} data={data} view={workflowView ?? (documentId ? 'document' : view)} projectId={projectId} documentId={documentId}
    editable={editable} dark={dark} onTheme={changeTheme} onWorkspace={(id) => { setNewIdea(false); selectWorkspace(id); navigate('home'); }} onNavigate={navigate} onNew={requestCreate} onNewIdea={requestIdea} onNewNote={newNote} onActions={entryActions} onDropEntry={dropEntry} onClose={() => setMobileOpen(false)}/>;

  return <div className={`workspace-shell${collapsed ? ' sidebar-collapsed' : ''}`}>
    <a href="#main-content" className="skip-link">К основному содержимому</a>
    <div className="desktop-sidebar">{sidebar}</div>
    <dialog ref={mobile} className="mobile-drawer" aria-label="Навигация" onClose={() => setMobileOpen(false)} onClick={(event) => { if (event.target === event.currentTarget) setMobileOpen(false); }}>
      {mobileOpen && <div className="mobile-sidebar-wrap"><IconButton label="Закрыть навигацию" className="drawer-close" onClick={() => setMobileOpen(false)}><X size={20}/></IconButton>{sidebar}</div>}
    </dialog>
    <div className="workspace-area">
      {openEntry ? <DocumentPane key={openEntry.document.id} entry={openEntry} user={user} drawer={drawer} members={data?.members ?? []} onProject={() => navigate('project', openEntry.project.id)}
        onInvite={() => setInvite(true)} onActions={() => entryActions({ type: 'documents', id: openEntry.document.id })}
        onTitle={(title) => submit(`/documents/${openEntry.document.id}`, 'PATCH', { title })}
        onFavorite={(favorite) => submit(`/documents/${openEntry.document.id}/favorite`, 'POST', { favorite })}
        onStage={(stage) => changeStage(openEntry.document, stage)}
        notes={data?.documents.filter(item => item.isNote && item.parentId === openEntry.document.id && isActive(item)) ?? []}
        parent={data?.documents.find(item => item.id === openEntry.document.parentId)}
        onNewNote={() => setCreate({ mode: 'entry', kind: 'document', location: { projectId: openEntry.document.projectId, parentId: openEntry.document.id } })}
        onWorkflow={(stage) => navigate(stage)} onRefresh={refresh} onRefreshDocument={refreshDocument}/> : <>
        <header className="topbar"><div className="breadcrumbs">{drawer}<span>{documentId ? 'Документ' : viewLabels[view]}</span></div>
          {manageable && <button type="button" className="button secondary" onClick={() => setInvite(true)}><UserPlus size={16}/> Пригласить</button>}
        </header>
        <main id="main-content" className="workspace-main">
          <div className="workspace-page">
            {documentId ? documentError ? <div className="restriction" role="alert"><TriangleAlert size={22}/><div><h1>Документ недоступен</h1><p>{documentError}</p><button type="button" className="button secondary" onClick={() => navigate('home')}>К обзору</button></div></div> : <p role="status" className="quiet-text">Открываем документ…</p> :
              workspaceError ? <div className="restriction" role="alert"><TriangleAlert size={22}/><div><h1>Пространство недоступно</h1><p>{workspaceError}</p><button type="button" className="button secondary" onClick={() => location.reload()}>Обновить</button></div></div> :
                !data ? workspaceId ? <p role="status" className="quiet-text">Загружаем пространство…</p> : view === 'settings' ? <><PageHeading title="Настройки"/><Settings user={user} workspace={null} submit={submit} onInvite={() => setInvite(true)} onLogout={() => void logout()}/></> :
                  <><PageHeading title="Рабочие пространства"/><EmptyState icon={<FolderPlus size={25}/>} title="Создайте пространство команды" detail="Храните проекты, идеи и сценарии роликов в одном месте. Вы сможете пригласить коллег сразу после создания." action={createWorkspace}/></> : null}
            {!documentId && data && <>
              {(view === 'home' || (view === 'project' && !project)) && <Home workspace={data} editable={editable} onNew={requestCreate} onProject={(id) => navigate('project', id)} onActions={entryActions}/>}
              {view === 'project' && project && <ProjectView key={project.id} workspace={data} project={project} editable={editable} onActions={entryActions} onNew={() => requestCreate('entry', { projectId: project.id })}/>}
              {view === 'favorites' && <Favorites workspace={data} editable={editable} onActions={entryActions}/>}
              {(view === 'trash' || view === 'archive') && <StoredEntries workspace={data} archived={view === 'archive'} editable={editable} onActions={entryActions}/>}
              {view === 'search' && <SearchView key={data.id} workspace={data} editable={editable} onActions={entryActions} onProject={(id) => navigate('project', id)} onIdeas={() => navigate('ideas')}/>}
              {view === 'ideas' && <Ideas key={data.id} workspace={data} editable={editable} refresh={refresh} onOpenDocument={openIdeaScript} onNew={requestIdea}/>}
              {view === 'board' && <ProductionBoard workspace={data} editable={editable} onStage={(doc, stage) => changeStage(doc, stage, false)} onNew={() => setCreate({ mode: 'entry', kind: 'video' })}/>}
              {(isStage(view) || view === 'notes') && <ScriptLane key={view} workspace={data} stage={view} editable={editable} onActions={entryActions}
                onNew={view === 'notes' ? newNote : () => setCreate({ mode: 'entry', kind: 'video' })}/>}
              {view === 'settings' && <><PageHeading title="Настройки"/><Settings user={user} workspace={data} submit={submit} onInvite={() => setInvite(true)} onLogout={() => void logout()}/></>}
            </>}
          </div>
        </main>
      </>}
    </div>
    {quickSearch && data && <Dialog title="Быстрый поиск" onClose={() => setQuickSearch(false)}>
      <div className="quick-search" onKeyDown={event => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          setQuickSearch(false);
        }
      }} onClick={event => {
        if ((event.target as HTMLElement).closest('a')) setQuickSearch(false);
      }}>
        <SearchView workspace={data} compact editable={false} onActions={entryActions}
          onProject={id => { setQuickSearch(false); navigate('project', id); }}
          onIdeas={() => { setQuickSearch(false); navigate('ideas'); }}/>
      </div>
    </Dialog>}
    {notice && <div className={`notice ${notice.error ? 'notice-error' : ''}`} role={notice.error ? 'alert' : 'status'}>{notice.error ? <TriangleAlert size={17}/> : <Check size={17}/>}<span>{notice.text}</span><IconButton label="Закрыть уведомление" onClick={() => setNotice(null)}><X size={16}/></IconButton></div>}
    {create && <CreateDialog request={create} workspace={data} onClose={() => setCreate(null)} onComplete={complete}/>}
    {newIdea && data && editable && <IdeaForm key={data.id} workspace={data} editable={editable} refresh={refresh} onClose={() => setNewIdea(false)} onOpenDocument={openIdeaScript}/>}
    {action && data && <EntryDialog entry={action} workspace={data} onClose={() => setAction(null)} onComplete={complete} onNested={(location) => { setAction(null); requestCreate('entry', location); }}/>}
    {invite && data && <InviteDialog workspace={data} onClose={() => setInvite(false)}/>}
    {invitation && <Dialog title="Вступить в пространство" onClose={clearInvitation}>
      <p className="dialog-copy">Принять приглашение как {user.email}?</p>
      {notice?.error && <p className="form-error" role="alert">{notice.text}</p>}
      <div className="dialog-actions"><button type="button" className="button secondary" onClick={clearInvitation}>Позже</button><button type="button" className="button primary" disabled={inviteBusy} onClick={() => void acceptInvitation()}>{inviteBusy ? 'Вступаем…' : 'Принять приглашение'}</button></div>
    </Dialog>}
  </div>;
}
