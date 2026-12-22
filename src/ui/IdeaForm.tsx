'use client';

import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Dialog, IconButton } from './Primitives';
import { api, field, type Idea, type Workspace } from './model';

type Props = {
  idea?: Idea;
  workspace: Workspace;
  editable: boolean;
  refresh: () => Promise<unknown>;
  onClose: () => void;
  onOpenDocument: (id: string, ideaId?: string) => void;
};

type SaveStatus = 'saved' | 'pending' | 'saving' | 'invalid' | 'error';
const labels: Record<SaveStatus, string> = {
  saved: 'Сохранено',
  pending: 'Изменения ожидают сохранения',
  saving: 'Сохранение…',
  invalid: 'Укажите название, чтобы сохранить',
  error: 'Изменения не сохранены',
};

export function IdeaForm({ idea, workspace, editable, refresh, onClose, onOpenDocument }: Props) {
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const saved = useRef(idea);
  const revision = useRef(0);
  const savedRevision = useRef(0);
  const job = useRef<Promise<Idea> | null>(null);
  const jobRevision = useRef(-1);
  const latestDraft = useRef<FormData | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const transition = useRef(false);

  useEffect(() => {
    function keepDraft(event: BeforeUnloadEvent) {
      if (revision.current === savedRevision.current) return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', keepDraft);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener('beforeunload', keepDraft);
      const data = latestDraft.current;
      if (saved.current && data && !transition.current && field(data, 'title') && revision.current !== savedRevision.current && revision.current !== jobRevision.current) {
        void persist(data).then(refresh).catch(() => {});
      }
    };
  }, []);

  function persist(data: FormData) {
    const version = revision.current;
    const previous = job.current;
    const flight = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(async () => {
      const baseline = saved.current;
      const body = { title: field(data, 'title'), description: field(data, 'description') };
      if (!baseline) return api<Idea>('/ideas', 'POST', { ...body, workspaceId: workspace.id });
      if (body.title === baseline.title && body.description === (baseline.description ?? '')) return baseline;
      return api<Idea>(`/ideas/${baseline.id}`, 'PATCH', { ...body, revision: baseline.revision });
    }).then((result) => {
      saved.current = result;
      savedRevision.current = version;
      if (revision.current === version) {
        setError('');
        setStatus('saved');
      }
      return result;
    }).catch((cause: unknown) => {
      if (revision.current === version) {
        setError(cause instanceof Error ? cause.message : 'Не удалось сохранить идею.');
        setStatus('error');
      }
      throw cause;
    });
    job.current = flight;
    jobRevision.current = version;
    const clearJob = () => {
      if (job.current !== flight) return;
      job.current = null;
      jobRevision.current = -1;
    };
    void flight.then(clearJob, clearJob);
    setStatus('saving');
    return flight;
  }

  function saveInBackground(refreshList = false) {
    const element = form.current;
    if (!element || !saved.current || transition.current || revision.current === savedRevision.current) return;
    clearTimeout(timer.current);
    const data = new FormData(element);
    if (!field(data, 'title')) { setStatus('invalid'); return; }
    void persist(data).then(() => refreshList ? refresh() : undefined).catch(() => {});
  }

  function change(event: FormEvent<HTMLFormElement>) {
    revision.current += 1;
    if (!idea) return;
    latestDraft.current = new FormData(event.currentTarget);
    setStatus('pending');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => saveInBackground(), 650);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const action = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const convert = action?.value === 'convert';
    if (transition.current) return;
    const data = new FormData(event.currentTarget);
    if (!field(data, 'title')) { setStatus('invalid'); return; }
    clearTimeout(timer.current);
    transition.current = true;
    setSubmitting(true);
    setError('');
    try {
      const record = await persist(data);
      if (convert) {
        const documentId = record.documentId ?? (await api<{ id: string }>(`/ideas/${record.id}/convert`, 'POST', { revision: record.revision })).id;
        onClose();
        onOpenDocument(documentId, record.id);
      } else {
        onClose();
      }
      void refresh().catch(() => {});
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось выполнить действие.');
    } finally {
      setSubmitting(false);
      transition.current = false;
    }
  }

  async function closeEditor() {
    if (transition.current) return;
    const element = form.current;
    if (editable && element && revision.current !== savedRevision.current) {
      const data = new FormData(element);
      if (!field(data, 'title')) { setStatus('invalid'); return; }
      clearTimeout(timer.current);
      transition.current = true;
      setSubmitting(true);
      try { await persist(data); } catch { return; } finally { setSubmitting(false); transition.current = false; }
    }
    onClose();
    void refresh().catch(() => {});
  }

  const editor = <form ref={form} className="stack-form idea-form" onSubmit={submit} onChange={change} onBlur={(event) => {
    if (idea && !event.currentTarget.contains(event.relatedTarget as Node | null)) saveInBackground(true);
  }}>
    <fieldset disabled={submitting} className="idea-fields">
      <label>Название<input name="title" defaultValue={idea?.title ?? ''} required readOnly={!editable} maxLength={140} autoFocus={!idea}/></label>
      <label>Описание<textarea name="description" defaultValue={idea?.description ?? ''} rows={idea ? 7 : 4} maxLength={12000} readOnly={!editable}/></label>
    </fieldset>
    {error && <p className="form-error" role="alert">{error}</p>}
    {editable && <div className="dialog-actions idea-dialog-actions">
      {idea && <span className={`idea-save save-${status}`} role="status">{labels[status]}</span>}
      {!idea && <button type="submit" value="save" className="button primary" disabled={submitting}>Создать идею</button>}
      {idea && status === 'error' && <button type="button" className="button secondary" disabled={submitting} onClick={() => saveInBackground(true)}>Повторить</button>}
      {idea && <button type="submit" value="convert" className="button primary" disabled={submitting}>
        {idea?.documentId ? 'К сценарию' : 'Далее · в сценарий'} <ArrowRight size={17}/>
      </button>}
    </div>}
  </form>;

  if (!idea) return <Dialog title="Новая идея" onClose={onClose}>{editor}</Dialog>;
  return <section className="idea-editor">
    <header className="idea-editor-heading"><IconButton label="К списку идей" onClick={() => void closeEditor()}><ArrowLeft size={19}/></IconButton><h1>Карточка идеи</h1>{!editable && idea.documentId && <button type="button" className="button secondary" onClick={() => onOpenDocument(idea.documentId!)}>К сценарию <ArrowRight size={16}/></button>}</header>
    {editor}
  </section>;
}
