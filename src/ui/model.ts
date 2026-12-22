import type { Stage } from '../workflow';

export type Role = 'owner' | 'admin' | 'editor' | 'viewer';
export type Kind = 'document' | 'screenplay' | 'video';
export type IdeaStatus = 'new' | 'developing' | 'approved' | 'produced' | 'archived';

export type User = { id: string; name: string; email: string; avatarUrl: string | null };
export type Member = User & { role: Role };
export type WorkspaceSummary = { id: string; name: string; description: string | null; role: Role };
export type Session = { user: User | null; workspaces: WorkspaceSummary[] };

export type Entry = {
  id: string;
  position: number;
  archivedAt: string | null;
  trashedAt: string | null;
  effectiveArchivedAt?: string | null;
  effectiveTrashedAt?: string | null;
};

export type Project = Entry & { workspaceId: string; name: string; description: string | null };
export type Folder = Entry & { projectId: string; parentId: string | null; name: string };
export type DocumentItem = Entry & {
  projectId: string;
  folderId: string | null;
  parentId: string | null;
  title: string;
  kind: Kind;
  favorite: boolean;
  lastOpenedAt: string | null;
  updatedAt: string;
  stage: Stage;
  isNote: boolean;
  reviewAt?: string | null;
  scriptWords?: number | null;
};

export type Idea = {
  revision: number;
  id: string;
  title: string;
  description: string | null;
  status: IdeaStatus;
  tags: string[];
  projectId: string | null;
  assigneeId: string | null;
  imageUrl: string | null;
  documentId?: string | null;
};

export type Workspace = WorkspaceSummary & {
  projects: Project[];
  folders: Folder[];
  documents: DocumentItem[];
  members: Member[];
  ideas: Idea[];
};

export type OpenDocument = {
  document: DocumentItem;
  workspace: WorkspaceSummary;
  project: Project;
  wsUrl?: string;
  comparison?: { title: string; words: number }[];
};
export type SearchResults = { documents: DocumentItem[]; projects: Project[]; ideas: Idea[] };
export type EntryType = 'projects' | 'folders' | 'documents';
export type EntryIdentity = { type: EntryType; id: string };

export const kindLabels: Record<Kind, string> = { document: 'Документ', screenplay: 'Сценарий', video: 'Сценарий ролика' };
export const creatableKinds = ['document', 'video'] as const;
export const roleLabels: Record<Role, string> = { owner: 'Владелец', admin: 'Администратор', editor: 'Редактор', viewer: 'Читатель' };
export const ideaLabels: Record<IdeaStatus, string> = {
  new: 'Новая', developing: 'В разработке', approved: 'Одобрена', produced: 'Реализована', archived: 'Архив',
};

export const canEdit = (role?: Role) => role === 'owner' || role === 'admin' || role === 'editor';
export const canManage = (role?: Role) => role === 'owner' || role === 'admin';
export const isActive = (entry: Entry) => !entry.archivedAt && !entry.trashedAt && !entry.effectiveArchivedAt && !entry.effectiveTrashedAt;
export const byPosition = (a: Entry, b: Entry) => a.position - b.position || a.id.localeCompare(b.id);

export function dateLabel(value: string) {
  return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

export async function api<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const multipart = body instanceof FormData;
  const response = await fetch(`/api${path}`, {
    method,
    signal,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body !== undefined && !multipart ? { 'Content-Type': 'application/json' } : undefined,
    body: multipart ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? `Сервис вернул ошибку ${response.status}`);
  return result as T;
}

export function field(data: FormData, name: string) {
  return String(data.get(name) ?? '').trim();
}

export function activeDocuments(workspace: Workspace) {
  const projects = new Set(workspace.projects.filter(isActive).map((project) => project.id));
  const folders = new Map(workspace.folders.map((folder) => [folder.id, folder]));
  const documents = new Map(workspace.documents.map((document) => [document.id, document]));
  return workspace.documents.filter((document) => {
    if (!projects.has(document.projectId) || !isActive(document)) return false;
    const visited = new Set<string>();
    let parent = document.parentId;
    let folderId = document.folderId;
    while (parent) {
      const entry = documents.get(parent);
      if (!entry || !isActive(entry) || visited.has(parent)) return false;
      visited.add(parent);
      folderId ??= entry.folderId;
      parent = entry.parentId;
    }
    while (folderId) {
      const folder = folders.get(folderId);
      if (!folder || !isActive(folder) || visited.has(folderId)) return false;
      visited.add(folderId);
      folderId = folder.parentId;
    }
    return true;
  });
}
