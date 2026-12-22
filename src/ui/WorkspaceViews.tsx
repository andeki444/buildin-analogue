'use client';

import { stageLabels, type Stage } from '../workflow';
import Link from 'next/link';
import { Archive, ArrowRight, Clapperboard, Clock3, NotebookPen, Folder, FolderKanban, Lightbulb, MoreHorizontal, Plus, Search, Star, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { activeDocuments, api, byPosition, creatableKinds, dateLabel, isActive, kindLabels, type DocumentItem, type EntryIdentity, type Project, type SearchResults, type Workspace } from './model';
import { EmptyState, IconButton, KindIcon } from './Primitives';

export function PageHeading({ title, children, detail }: { title: string; children?: ReactNode; detail?: string | null }) {
  return <header className="page-heading"><div><h1>{title}</h1>{detail && <p>{detail}</p>}</div>{children && <div className="page-actions">{children}</div>}</header>;
}

export function DocumentRows({ documents, onActions, editable }: { documents: DocumentItem[]; onActions: (entry: EntryIdentity) => void; editable: boolean }) {
  return <ul className="plain-list document-list">{documents.map((document) => <li key={document.id} className="result-row">
    <Link href={`/documents/${document.id}`} className="result-link"><span className="result-icon"><KindIcon kind={document.kind} size={18}/></span><span className="result-label"><strong>{document.title}</strong><small>{document.isNote ? 'Заметка' : document.kind === 'video' ? stageLabels[document.stage] : kindLabels[document.kind]}</small></span><span className="result-date" title="Последнее изменение">{dateLabel(document.updatedAt)}</span></Link>
    {editable && <IconButton label={`Действия с документом «${document.title}»`} onClick={() => onActions({ type: 'documents', id: document.id })}><MoreHorizontal size={18}/></IconButton>}
  </li>)}</ul>;
}

export function ScriptLane({ workspace, stage, editable, onNew, onActions }: {
  workspace: Workspace; stage: Stage | 'notes'; editable: boolean;
  onNew: () => void; onActions: (entry: EntryIdentity) => void;
}) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('updated');
  const notes = stage === 'notes';
  const all = activeDocuments(workspace).filter(doc => notes ? doc.isNote : doc.kind === 'video' && doc.stage === stage);
  const documents = all.filter(doc => doc.title.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title, 'ru') : b.updatedAt.localeCompare(a.updatedAt));
  return <>
    <PageHeading title={notes ? 'Заметки' : stageLabels[stage]}>
      {(notes || stage === 'scripts') && editable && <button type="button" className="button primary" onClick={onNew}><Plus size={16}/> {notes ? 'Новая заметка' : 'Новый сценарий'}</button>}
    </PageHeading>
    {all.length > 0 && <div className="filter-row">
      <input type="search" aria-label="Поиск по названию" placeholder="Поиск по названию" value={query} onChange={event => setQuery(event.target.value)}/>
      <select aria-label="Порядок" value={sort} onChange={event => setSort(event.target.value)}>
        <option value="updated">Сначала недавние</option><option value="title">По названию</option>
      </select>
    </div>}
    {documents.length ? <DocumentRows documents={documents} onActions={onActions} editable={editable}/> : <EmptyState
      icon={notes ? <NotebookPen size={22}/> : <Clapperboard size={22}/>}
      title={query ? 'Совпадений нет' : notes ? 'Заметок пока нет' : 'Здесь пока нет роликов'}
      detail={query ? undefined : notes ? 'Создайте общую заметку или добавьте её к ролику в редакторе.' : stage === 'scripts' ? 'Создайте сценарий или перенесите сюда идею.' : 'Переместите ролик сюда из редактора или с доски.'}/>}
  </>;
}

export function Home({ workspace, editable, onNew, onProject, onActions }: {
  workspace: Workspace;
  editable: boolean;
  onNew: (type: 'project' | 'entry') => void;
  onProject: (id: string) => void;
  onActions: (entry: EntryIdentity) => void;
}) {
  const projects = workspace.projects.filter(isActive).sort(byPosition);
  const documents = activeDocuments(workspace);
  const recent = documents.filter((document) => document.lastOpenedAt).sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? '')).slice(0, 8);
  return <>
    <PageHeading title={workspace.name} detail={workspace.description}>
      {editable && <button type="button" className="button primary" onClick={() => onNew(projects.length ? 'entry' : 'project')}><Plus size={17}/> {projects.length ? 'Добавить' : 'Создать проект'}</button>}
    </PageHeading>
    <section className="page-section" aria-labelledby="active-projects">
      <div className="list-heading"><h2 id="active-projects">Проекты</h2>{editable && projects.length > 0 && <button type="button" className="button secondary" onClick={() => onNew('project')}><Plus size={15}/> Новый проект</button>}</div>
      {projects.length ? <ul className="plain-list project-list">{projects.map((project) => <li key={project.id}>
        <button type="button" onClick={() => onProject(project.id)} className="project-card"><span className="project-icon"><FolderKanban size={20}/></span><span><strong>{project.name}</strong>{project.description && <small>{project.description}</small>}</span><ArrowRight size={18} className="project-arrow"/></button>
        {editable && <IconButton label={`Действия с проектом «${project.name}»`} onClick={() => onActions({ type: 'projects', id: project.id })}><MoreHorizontal size={17}/></IconButton>}
      </li>)}</ul> : <EmptyState icon={<FolderKanban size={23}/>} title="Проектов пока нет" detail={editable ? 'Создайте проект, чтобы собрать в нём документы и сценарии роликов.' : 'Здесь появятся проекты команды.'}/>}
    </section>
    <section className="page-section" aria-labelledby="recent-documents"><div className="list-heading"><h2 id="recent-documents">Недавнее</h2></div>
      {recent.length ? <DocumentRows documents={recent} onActions={onActions} editable={editable}/> : <EmptyState icon={<Clock3 size={21}/>} title="Пока нет открытых документов"/>}
    </section>
  </>;
}

export function ProjectView({ workspace, project, editable, onNew, onActions }: { workspace: Workspace; project: Project; editable: boolean; onNew: () => void; onActions: (entry: EntryIdentity) => void }) {
  const [sort, setSort] = useState('position');
  const [kind, setKind] = useState('');
  const [folder, setFolder] = useState('');
  const folders = workspace.folders.filter((item) => isActive(item) && item.projectId === project.id).sort(byPosition);
  const docs = activeDocuments(workspace).filter((item) => item.projectId === project.id && (!kind || item.kind === kind) && (!folder || item.folderId === folder || (folder === 'root' && !item.folderId && !item.parentId)));
  docs.sort(sort === 'title' ? (a, b) => a.title.localeCompare(b.title, 'ru') : sort === 'date' ? (a, b) => b.updatedAt.localeCompare(a.updatedAt) : byPosition);
  return <>
    <PageHeading title={project.name} detail={project.description}>
      {editable && <><IconButton label="Действия с проектом" onClick={() => onActions({ type: 'projects', id: project.id })}><MoreHorizontal size={20}/></IconButton><button type="button" className="button primary" onClick={onNew}><Plus size={16}/> Добавить</button></>}
    </PageHeading>
    <div className="filter-row">
      <select aria-label="Тип документа" value={kind} onChange={(event) => setKind(event.target.value)}><option value="">Все типы</option>{creatableKinds.map((id) => <option key={id} value={id}>{kindLabels[id]}</option>)}</select>
      <select aria-label="Папка" value={folder} onChange={(event) => setFolder(event.target.value)}><option value="">Все папки</option><option value="root">Корень проекта</option>{folders.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
      <select aria-label="Сортировка документов" value={sort} onChange={(event) => setSort(event.target.value)}><option value="position">По порядку</option><option value="date">По изменению</option><option value="title">По названию</option></select>
    </div>
    {docs.length ? <DocumentRows documents={docs} onActions={onActions} editable={editable}/> : <EmptyState icon={<Folder size={23}/>} title="Нет документов" detail={kind || folder ? 'Попробуйте изменить фильтры.' : 'В этом проекте появятся документы и сценарии роликов.'}/>}
  </>;
}

export function Favorites({ workspace, editable, onActions }: { workspace: Workspace; editable: boolean; onActions: (entry: EntryIdentity) => void }) {
  const documents = activeDocuments(workspace).filter((document) => document.favorite).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return <><PageHeading title="Избранное"/>{documents.length ? <DocumentRows documents={documents} onActions={onActions} editable={editable}/> : <EmptyState icon={<Star size={22}/>} title="В избранном ничего нет" detail="Нажмите звезду в открытом документе, чтобы добавить его сюда."/>}</>;
}

export function StoredEntries({ workspace, archived, editable, onActions }: { workspace: Workspace; archived: boolean; editable: boolean; onActions: (entry: EntryIdentity) => void }) {
  const property = archived ? 'archivedAt' : 'trashedAt';
  const types = ['projects', 'folders', 'documents'] as const;
  const matches = types.flatMap((type) => workspace[type].filter((item) => item[property] && (!archived || !item.trashedAt)).map((item) => ({ type, id: item.id, label: 'title' in item ? item.title : item.name, kind: 'kind' in item ? item.kind : null, date: item[property] })));
  return <><PageHeading title={archived ? 'Архив' : 'Корзина'}/>{matches.length ? <ul className="plain-list document-list">{matches.map((item) => <li className="result-row stored-row" key={item.id}>
    <span className="result-icon">{item.kind ? <KindIcon kind={item.kind} size={18}/> : item.type === 'projects' ? <FolderKanban size={18}/> : <Folder size={18}/>}</span>
    <span className="result-label"><strong>{archived && item.type === 'documents' ? <Link href={`/documents/${item.id}`} className="link-button">{item.label}</Link> : item.label}</strong><small>{item.date && dateLabel(item.date)}</small></span>{editable && <button type="button" className="button secondary" onClick={() => onActions({ id: item.id, type: item.type })}>Восстановить</button>}
  </li>)}</ul> : <EmptyState icon={archived ? <Archive size={22}/> : <Trash2 size={22}/>} title={archived ? 'Архив пуст' : 'Корзина пуста'}/>}</>;
}

export function SearchView({ workspace, editable, onProject, onActions, onIdeas, compact = false }: { compact?: boolean; workspace: Workspace; editable: boolean; onProject: (id: string) => void; onActions: (entry: EntryIdentity) => void; onIdeas: () => void }) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<SearchResults | null>(null);
  const [scope, setScope] = useState('all');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const trimmed = query.trim();

  useEffect(() => {
    if (!trimmed) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setBusy(true);
      setError('');
      void api<SearchResults>(`/workspaces/${workspace.id}/search?q=${encodeURIComponent(trimmed)}`, 'GET', undefined, controller.signal)
        .then(value => { if (!controller.signal.aborted) setResult(value); })
        .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Не удалось выполнить поиск.'); })
        .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    }, 180);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [workspace.id, trimmed]);

  const documents = useMemo(() => (scope === 'all' || scope === 'documents' ? result?.documents ?? [] : []), [scope, result]);
  const projects = scope === 'all' || scope === 'projects' ? result?.projects ?? [] : [];
  const ideas = scope === 'all' || scope === 'ideas' ? result?.ideas ?? [] : [];

  return <>
    {!compact && <PageHeading title="Поиск"/>}
    <div className="search-toolbar"><label className="search-field"><Search size={20} aria-hidden="true"/><input type="search" aria-label="Поиск по пространству" placeholder="Название, текст или тег" autoFocus value={query} maxLength={120} onChange={(event) => {
      const next = event.target.value;
      setQuery(next);
      if (next.trim() !== trimmed) { setResult(null); setError(''); }
    }}/></label>
      <select aria-label="Область поиска" value={scope} onChange={(event) => setScope(event.target.value)}><option value="all">Всё пространство</option><option value="documents">Документы</option><option value="projects">Проекты</option><option value="ideas">Идеи</option></select></div>
    {compact && !trimmed && <section><h3>Недавнее</h3><DocumentRows documents={activeDocuments(workspace)
      .filter(doc => doc.lastOpenedAt).sort((a,b) => b.lastOpenedAt!.localeCompare(a.lastOpenedAt!)).slice(0, 5)}
      onActions={onActions} editable={false}/></section>}
    {trimmed && (busy || !result) && !error && <p className="quiet-text" role="status">Ищем…</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {trimmed && result && !busy && !error && <>
      {documents.length > 0 && <section className="page-section"><div className="list-heading"><h2>Документы</h2></div><DocumentRows documents={documents} onActions={onActions} editable={editable}/></section>}
      {projects.length > 0 && <section className="page-section"><div className="list-heading"><h2>Проекты</h2></div><ul className="plain-list document-list">{projects.map((project) => <li className="result-row" key={project.id}><button className="result-link" type="button" onClick={() => onProject(project.id)}><span className="result-icon"><FolderKanban size={18}/></span><span className="result-label"><strong>{project.name}</strong><small>{project.description}</small></span><ArrowRight size={16}/></button></li>)}</ul></section>}
      {ideas.length > 0 && <section className="page-section"><div className="list-heading"><h2>Идеи</h2><button type="button" className="button secondary" onClick={onIdeas}>Открыть идеи</button></div><ul className="plain-list document-list">{ideas.map((idea) => <li className="result-row stored-row" key={idea.id}><span className="result-icon"><Lightbulb size={18}/></span><span className="result-label"><strong>{idea.title}</strong><small>{idea.tags.join(', ')}</small></span></li>)}</ul></section>}
      {documents.length + projects.length + ideas.length === 0 && <EmptyState icon={<Search size={22}/>} title="Совпадений нет" detail="Попробуйте другой запрос или смените область поиска."/>}
    </>}
  </>;
}
