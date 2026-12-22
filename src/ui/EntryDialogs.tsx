'use client';

import { Archive, ArrowDown, ArrowUp, Copy, FilePlus2, FolderInput, Trash2 } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import { activeDocuments, api, byPosition, creatableKinds, field, isActive, kindLabels, type DocumentItem, type EntryIdentity, type Folder, type Kind, type Project, type Workspace, type WorkspaceSummary } from './model';
import { Dialog } from './Primitives';
import type { Location } from './Sidebar';

export type CreateRequest = { mode: 'workspace' | 'project' | 'entry'; location?: Location; kind?: Kind };
type Complete = (event?: { workspaceId?: string; projectId?: string; documentId?: string }) => Promise<void>;

function FormFooter({ busy, onClose, label, children }: { busy: boolean; onClose: () => void; label: string; children?: ReactNode }) {
  return <div className="dialog-actions">{children}<button type="button" className="button secondary" onClick={onClose}>Отмена</button><button type="submit" className="button primary" disabled={busy}>{busy ? 'Подождите…' : label}</button></div>;
}

function excludeSubtree<T extends { id: string; parentId: string | null }>(entries: T[], rootId: string) {
  const excluded = new Set([rootId]);
  const pending = [rootId];
  for (let index = 0; index < pending.length; index += 1) {
    for (const entry of entries) {
      if (entry.parentId !== pending[index] || excluded.has(entry.id)) continue;
      excluded.add(entry.id);
      pending.push(entry.id);
    }
  }
  return entries.filter((entry) => !excluded.has(entry.id));
}

export function CreateDialog({ request, workspace, onClose, onComplete }: { request: CreateRequest; workspace: Workspace | null; onClose: () => void; onComplete: Complete }) {
  const [kind, setKind] = useState<Kind | 'folder'>(request.kind ?? 'document');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const projects = workspace?.projects.filter(isActive).sort(byPosition) ?? [];
  const title = request.mode === 'workspace' ? 'Новое пространство' : request.mode === 'project' ? 'Новый проект' : request.kind === 'video' ? 'Новый сценарий' : request.kind === 'document' ? 'Новая заметка' : 'Добавить в проект';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = field(form, 'name');
    const description = field(form, 'description');
    const projectId = request.location?.projectId || field(form, 'projectId');
    setBusy(true);
    setError('');
    try {
      if (request.mode === 'workspace') {
        const space = await api<WorkspaceSummary>('/workspaces', 'POST', { name, description });
        await onComplete({ workspaceId: space.id });
      } else if (request.mode === 'project') {
        const project = await api<Project>('/projects', 'POST', { workspaceId: workspace?.id, name, description });
        await onComplete({ projectId: project.id });
      } else if (kind === 'folder') {
        await api('/folders', 'POST', { projectId, name, parentId: request.location?.folderId ?? null });
        await onComplete();
      } else {
        const destination = projectId ? { projectId, folderId: request.location?.folderId, parentId: request.location?.parentId } : { workspaceId: workspace?.id };
        const doc = await api<DocumentItem>('/documents', 'POST', { ...destination, title: name, kind, isNote: request.kind === 'document' });
        await onComplete({ documentId: doc.id });
      }
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Создание прервалось. Повторите попытку.');
    } finally {
      setBusy(false);
    }
  }

  return <Dialog title={title} onClose={onClose}>
    <form className="stack-form" onSubmit={submit}>
      {request.mode === 'entry' && !request.location && projects.length > 0 && <label>Проект<select name="projectId" required>{projects.map((project) => <option value={project.id} key={project.id}>{project.name}</option>)}</select></label>}
      {request.mode === 'entry' && !request.kind && <label>Тип<select value={kind} onChange={(event) => setKind(event.target.value as Kind | 'folder')}>
        {creatableKinds.map((value) => <option value={value} key={value}>{kindLabels[value]}</option>)}
        {!request.location?.parentId && <option value="folder">Папка</option>}
      </select></label>}
      <label>Название<input name="name" required maxLength={140} autoFocus/></label>
      {request.mode !== 'entry' && <label>Описание <small>по желанию</small><textarea name="description" rows={3} maxLength={2000}/></label>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <FormFooter busy={busy || (kind === 'folder' && !projects.length)} onClose={onClose} label="Создать"/>
    </form>
  </Dialog>;
}

export function EntryDialog({ entry, workspace, onClose, onComplete, onNested }: { entry: EntryIdentity; workspace: Workspace; onClose: () => void; onComplete: Complete; onNested: (location: Location) => void }) {
  const item = workspace[entry.type].find((value) => value.id === entry.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!item) return <Dialog title="Действия" onClose={onClose}><p>Элемент уже перемещён или больше недоступен.</p></Dialog>;
  const document = 'title' in item ? item : null;
  const folder = entry.type === 'folders' ? item as Folder : null;
  const project = entry.type === 'projects' ? item as Project : null;
  const label = 'name' in item ? item.name : item.title;
  const active = isActive(item);
  const projects = workspace.projects.filter(isActive).sort(byPosition);
  const allFolders = workspace.folders.filter(isActive).sort(byPosition);
  const folders = folder ? excludeSubtree(allFolders, folder.id) : allFolders;
  const documents = document ? excludeSubtree(activeDocuments(workspace), document.id).sort(byPosition) : [];
  const projectId = 'projectId' in item ? item.projectId : item.id;
  const siblings = workspace[entry.type].filter((other) => {
    if (!isActive(other)) return false;
    if ('projectId' in item && 'projectId' in other && (item.projectId !== other.projectId || item.parentId !== other.parentId)) return false;
    return !('folderId' in item && 'folderId' in other && item.folderId !== other.folderId);
  }).sort(byPosition);
  const position = siblings.findIndex((other) => other.id === item.id);

  async function mutate(action: () => Promise<unknown>, showDocument = false) {
    setBusy(true);
    setError('');
    try {
      const response = await action();
      await onComplete(showDocument ? { documentId: (response as DocumentItem).id } : undefined);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Действие прервалось. Повторите попытку.');
    } finally {
      setBusy(false);
    }
  }

  const path = `/${entry.type}/${entry.id}`;
  const patch = (body: Record<string, unknown>) => mutate(() => api(path, 'PATCH', body));
  const currentLocation = document ? document.parentId ? `document:${document.parentId}` : document.folderId ? `folder:${document.folderId}` : `project:${projectId}` : folder?.parentId ? `folder:${folder.parentId}` : `project:${projectId}`;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = field(form, 'name');
    const move = field(form, 'move');
    const body: Record<string, unknown> = document ? { title: name } : { name };
    if (project) body.description = field(form, 'description');
    if (move && move !== currentLocation) {
      const [type, id] = move.split(':');
      const destination = type === 'folder' ? folders.find((value) => value.id === id) : null;
      const parentDocument = type === 'document' ? documents.find((value) => value.id === id) : null;
      Object.assign(body, { projectId: destination?.projectId ?? parentDocument?.projectId ?? id, parentId: folder ? destination?.id ?? null : parentDocument?.id ?? null, beforeId: null });
      if (document) body.folderId = destination?.id ?? parentDocument?.folderId ?? null;
    }
    void patch(body);
  }

  return <Dialog title="Действия" onClose={onClose}>
    {active ? <>
      <form className="stack-form" onSubmit={submit}>
        <label>Название<input name="name" defaultValue={label} required maxLength={140}/></label>
        {project && <label>Описание<textarea name="description" defaultValue={project.description ?? ''} maxLength={2000} rows={2}/></label>}
        {!project && <label>Расположение<select name="move" defaultValue={currentLocation}>
          {projects.map((value) => <optgroup label={value.name} key={value.id}>
            <option value={`project:${value.id}`}>Корень проекта «{value.name}»</option>
            {folders.filter((option) => option.projectId === value.id).map((option) => <option key={option.id} value={`folder:${option.id}`}>Папка «{option.name}»</option>)}
            {documents.filter((option) => option.projectId === value.id).map((option) => <option key={option.id} value={`document:${option.id}`}>Подстраница «{option.title}»</option>)}
          </optgroup>)}
        </select></label>}
        {error && <p role="alert" className="form-error">{error}</p>}
        <FormFooter busy={busy} onClose={onClose} label="Сохранить"/>
      </form>
      <div className="dialog-menu">
        <button type="button" disabled={busy || position < 1} onClick={() => void patch({ beforeId: siblings[position - 1]?.id })}><ArrowUp size={16}/> Поднять выше</button>
        <button type="button" disabled={busy || position < 0 || position >= siblings.length - 1} onClick={() => void patch({ beforeId: siblings[position + 2]?.id ?? null })}><ArrowDown size={16}/> Опустить ниже</button>
        {document && <>
          <button type="button" disabled={busy} onClick={() => onNested({ projectId, folderId: document.folderId, parentId: document.id })}><FilePlus2 size={16}/> Создать подстраницу</button>
          <button type="button" disabled={busy} onClick={() => void mutate(() => api(`${path}/duplicate`, 'POST', {}), true)}><Copy size={16}/> Дублировать</button>
        </>}
        <button type="button" disabled={busy} onClick={() => void patch({ archivedAt: new Date().toISOString() })}><Archive size={16}/> В архив</button>
        <button type="button" className="danger-text" disabled={busy} onClick={() => void patch({ trashedAt: new Date().toISOString() })}><Trash2 size={16}/> В корзину</button>
      </div>
    </> : <>
      <p className="dialog-copy">«{label}»</p>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button primary" disabled={busy} onClick={() => void patch({ archivedAt: null, trashedAt: null })}><FolderInput size={16}/> Восстановить</button></div>
    </>}
  </Dialog>;
}
