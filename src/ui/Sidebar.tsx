'use client';

import { stageLabels, stages, type Stage } from '../workflow';
import Link from 'next/link';
import { Video, Scissors, CircleCheck, NotebookPen, Columns3, Archive, ChevronDown, ChevronRight, Clapperboard, Eye, Folder as FolderIcon, FolderKanban, Home, Lightbulb, Moon, MoreHorizontal, Plus, Search, Settings, Star, Sun, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { Avatar, Brand, IconButton, KindIcon } from './Primitives';
import { activeDocuments, byPosition, isActive, type DocumentItem, type EntryIdentity, type Folder, type Project, type User, type Workspace, type WorkspaceSummary } from './model';

export type View = 'home' | 'project' | 'search' | 'favorites' | 'ideas' | Stage | 'notes' | 'board' | 'trash' | 'archive' | 'settings';
export type Location = { projectId: string; folderId?: string | null; parentId?: string | null };

type Props = {
  user: User;
  workspaces: WorkspaceSummary[];
  workspaceId: string;
  data: Workspace | null;
  view: View | 'document';
  projectId: string | null;
  documentId: string | null;
  editable: boolean;
  dark: boolean;
  onTheme: () => void;
  onWorkspace: (id: string) => void;
  onNavigate: (view: View, projectId?: string) => void;
  onNew: (mode: 'workspace' | 'project' | 'entry', location?: Location) => void;
  onNewIdea: () => void;
  onNewNote: () => void;
  onActions: (entry: EntryIdentity) => void;
  onDropEntry: (source: EntryIdentity, target: EntryIdentity) => void;
  onClose: () => void;
};

const stageIcons = { scripts: Clapperboard, review: Eye, shooting: Video, editing: Scissors, completed: CircleCheck };

const dragType = 'application/x-dubl-entry';

function groupBy<T>(values: T[], key: (value: T) => string | null) {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const id = key(value);
    if (id === null) continue;
    const group = groups.get(id);
    if (group) group.push(value);
    else groups.set(id, [value]);
  }
  return groups;
}

export function Sidebar(props: Props) {
  const { data, view, projectId, documentId, editable, user, onNavigate, onNew, onActions, onDropEntry, onClose } = props;
  const [closed, setClosed] = useState(new Set<string>());
  const [opened, setOpened] = useState(new Set<string>());
  const [dropTarget, setDropTarget] = useState('');

  const tree = useMemo(() => {
    const active = data ? activeDocuments(data).sort(byPosition) : [];
    const folders = data?.folders.filter(isActive).sort(byPosition) ?? [];
    return {
      active,
      projects: data?.projects.filter(isActive).sort(byPosition) ?? [],
      foldersByProject: groupBy(folders, (folder) => folder.parentId ? null : folder.projectId),
      foldersByParent: groupBy(folders, (folder) => folder.parentId),
      docsByProject: groupBy(active, (doc) => doc.parentId || doc.folderId ? null : doc.projectId),
      docsByFolder: groupBy(active, (doc) => doc.parentId ? null : doc.folderId),
      docsByParent: groupBy(active, (doc) => doc.parentId),
    };
  }, [data]);

  const selectedPath = useMemo(() => {
    const selected = data?.documents.find((doc) => doc.id === documentId);
    if (!selected) return '';
    const path = [selected.projectId];
    let parent = selected.parentId;
    while (parent && !path.includes(parent)) {
      path.push(parent);
      parent = data?.documents.find((doc) => doc.id === parent)?.parentId ?? null;
    }
    let folder = selected.folderId;
    while (folder && !path.includes(folder)) {
      path.push(folder);
      folder = data?.folders.find((item) => item.id === folder)?.parentId ?? null;
    }
    return path.join('/');
  }, [data, documentId]);

  useEffect(() => {
    if (!selectedPath) return;
    const [activeProject, ...parents] = selectedPath.split('/');
    setClosed((previous) => new Set([...previous].filter((id) => id !== activeProject)));
    setOpened((previous) => new Set([...previous, ...parents]));
  }, [selectedPath]);

  function toggle(setter: typeof setClosed, id: string) {
    setter((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function drop(event: DragEvent, target: EntryIdentity) {
    if (!editable || !event.dataTransfer.types.includes(dragType)) return;
    event.preventDefault();
    event.stopPropagation();
    setDropTarget('');
    try {
      const source = JSON.parse(event.dataTransfer.getData(dragType)) as EntryIdentity;
      if (source.id && source.id !== target.id && ['projects', 'folders', 'documents'].includes(source.type)) onDropEntry(source, target);
    } catch {
      // Only entries dragged from this navigation carry a usable identifier.
    }
  }

  function row(entry: EntryIdentity, depth: number, main: ReactNode, arrows?: ReactNode, extra?: ReactNode, selected = false) {
    return <div className={`tree-row ${selected ? 'selected' : ''} ${dropTarget === entry.id ? 'drop-target' : ''}`} style={{ paddingInlineStart: `${6 + Math.min(depth, 8) * 13}px` }}
      draggable={editable}
      onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData(dragType, JSON.stringify(entry)); }}
      onDragEnd={() => setDropTarget('')}
      onDragOver={(event) => { if (editable && event.dataTransfer.types.includes(dragType)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropTarget(entry.id); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(''); }}
      onDrop={(event) => drop(event, entry)}>
      {arrows ?? <span className="tree-spacer"/>}{main}
      {editable && <span className="tree-actions">{extra}<IconButton label="Действия" onClick={() => onActions(entry)}><MoreHorizontal size={14}/></IconButton></span>}
    </div>;
  }

  function documentRows(documents: DocumentItem[], depth: number): ReactNode {
    return documents.map((doc) => {
      const children = tree.docsByParent.get(doc.id) ?? [];
      const expanded = opened.has(doc.id);
      return <li key={doc.id}>
        {row({ type: 'documents', id: doc.id }, depth,
          <Link className="tree-link" href={`/documents/${doc.id}`} onClick={onClose} aria-current={documentId === doc.id ? 'page' : undefined} title={doc.title}><KindIcon kind={doc.kind} size={15}/><span>{doc.title}</span></Link>,
          children.length > 0 ? <IconButton label={expanded ? 'Свернуть страницы' : 'Развернуть страницы'} aria-expanded={expanded} onClick={() => toggle(setOpened, doc.id)}>{expanded ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}</IconButton> : undefined,
          undefined, documentId === doc.id,
        )}
        {expanded && <ul>{documentRows(children, depth + 1)}</ul>}
      </li>;
    });
  }

  function folderRows(folders: Folder[], depth: number): ReactNode {
    return folders.map((folder) => {
      const expanded = opened.has(folder.id);
      return <li key={folder.id}>
        {row({ type: 'folders', id: folder.id }, depth,
          <button type="button" className="tree-link" onClick={() => toggle(setOpened, folder.id)} aria-expanded={expanded} title={folder.name}><FolderIcon size={15}/><span>{folder.name}</span></button>,
          <IconButton label={expanded ? 'Свернуть папку' : 'Развернуть папку'} aria-expanded={expanded} onClick={() => toggle(setOpened, folder.id)}>{expanded ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}</IconButton>,
          <IconButton label="Добавить в папку" onClick={() => onNew('entry', { projectId: folder.projectId, folderId: folder.id })}><Plus size={14}/></IconButton>,
        )}
        {expanded && <ul>{folderRows(tree.foldersByParent.get(folder.id) ?? [], depth + 1)}{documentRows(tree.docsByFolder.get(folder.id) ?? [], depth + 1)}</ul>}
      </li>;
    });
  }

  function projectRows(projects: Project[]): ReactNode {
    return projects.map((project) => {
      const expanded = !closed.has(project.id);
      return <li key={project.id}>
        {row({ type: 'projects', id: project.id }, 0,
          <button type="button" className="tree-link" onClick={() => onNavigate('project', project.id)} aria-current={view === 'project' && projectId === project.id ? 'page' : undefined} title={project.name}><FolderKanban size={15}/><span>{project.name}</span></button>,
          <IconButton label={expanded ? 'Свернуть проект' : 'Развернуть проект'} aria-expanded={expanded} onClick={() => toggle(setClosed, project.id)}>{expanded ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}</IconButton>,
          <IconButton label="Добавить в проект" onClick={() => onNew('entry', { projectId: project.id })}><Plus size={14}/></IconButton>, view === 'project' && projectId === project.id,
        )}
        {expanded && <ul>{folderRows(tree.foldersByProject.get(project.id) ?? [], 1)}{documentRows(tree.docsByProject.get(project.id) ?? [], 1)}</ul>}
      </li>;
    });
  }

  function nav(next: View, label: string, icon: ReactNode, end?: ReactNode) {
    return <button type="button" className={`nav-row ${view === next ? 'selected' : ''}`} onClick={() => onNavigate(next)} aria-current={view === next ? 'page' : undefined}>{icon}<span>{label}</span>{end}</button>;
  }

  return (
    <aside className="sidebar" aria-label="Рабочее пространство">
      <button className="brand-home" type="button" onClick={() => onNavigate('home')} aria-label="Дубль, обзор"><Brand/></button>
      <div className="workspace-select">
        <span className="workspace-initial" aria-hidden="true">{Array.from(data?.name ?? props.workspaces.find((w) => w.id === props.workspaceId)?.name ?? 'Д')[0]?.toUpperCase()}</span>
        <select aria-label="Рабочее пространство" value={props.workspaceId} onChange={(event) => event.target.value === 'new' ? onNew('workspace') : props.onWorkspace(event.target.value)}>
          {!props.workspaceId && <option value="">Пространство</option>}
          {props.workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          <option value="new">Создать пространство…</option>
        </select>
        <ChevronDown className="workspace-chevron" size={15} aria-hidden="true"/>
      </div>
      <nav className="sidebar-nav workflow-nav" aria-label="Этапы работы">
        <div className="workflow-nav-row">
          {nav('ideas', 'Идеи', <Lightbulb size={17}/>)}
          {editable && <IconButton label="Новая идея" onClick={props.onNewIdea}><Plus size={16}/></IconButton>}
        </div>
        {stages.map(stage => {
          const Icon = stageIcons[stage];
          const count = tree.active.filter(doc => doc.kind === 'video' && doc.stage === stage).length;
          return <div key={stage} data-stage={stage}>{nav(stage, stageLabels[stage], <Icon size={17}/>, <small className="stage-count" aria-hidden="true">{count}</small>)}</div>;
        })}
      </nav>
      <nav className="sidebar-nav" aria-label="Навигация по пространству">
        {nav('search', 'Поиск', <Search size={17}/>, <kbd>Ctrl K</kbd>)}
        {nav('board', 'Доска роликов', <Columns3 size={17}/>)}
        <div className="workflow-nav-row">
          {nav('notes', 'Заметки', <NotebookPen size={17}/>)}
          {editable && <IconButton label="Добавить заметку" onClick={props.onNewNote}><Plus size={16}/></IconButton>}
        </div>
        {nav('home', 'Обзор', <Home size={17}/>)}
        {nav('favorites', 'Избранное', <Star size={17}/>)}
      </nav>
      <section className="sidebar-tree" aria-label="Проекты и документы">
        <div className="tree-heading"><span>Проекты</span>{editable && <IconButton label="Создать проект" onClick={() => onNew('project')}><Plus size={16}/></IconButton>}</div>
        <ul className="tree-list">{projectRows(tree.projects)}</ul>
        {data && tree.projects.length === 0 && <p className="tree-empty">Пока нет проектов</p>}
      </section>
      <nav className="sidebar-utility" aria-label="Управление пространством">
        {nav('archive', 'Архив', <Archive size={16}/>)}
        {nav('trash', 'Корзина', <Trash2 size={16}/>)}
        {nav('settings', 'Настройки', <Settings size={16}/>)}
      </nav>
      <div className="sidebar-footer">
        <button type="button" className="sidebar-profile" onClick={() => onNavigate('settings')}><Avatar name={user.name} src={user.avatarUrl}/><span>{user.name}</span></button>
        <IconButton label={props.dark ? 'Светлая тема' : 'Тёмная тема'} onClick={props.onTheme}>{props.dark ? <Sun size={17}/> : <Moon size={17}/>}</IconButton>
      </div>
    </aside>
  );
}
