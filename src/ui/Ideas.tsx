'use client';

import { Lightbulb, Plus } from 'lucide-react';
import { useState } from 'react';
import { IdeaForm } from './IdeaForm';
import { type Workspace } from './model';
import { EmptyState } from './Primitives';
import { PageHeading } from './WorkspaceViews';

export function Ideas({ workspace, editable, refresh, onOpenDocument, onNew }: {
  workspace: Workspace;
  editable: boolean;
  refresh: () => Promise<unknown>;
  onOpenDocument: (id: string, ideaId?: string) => void;
  onNew: () => void;
}) {
  const [selected, setSelected] = useState('');
  const [query, setQuery] = useState('');
  const [cards, setCards] = useState(false);
  const [sort, setSort] = useState('updated');
  const ideas = workspace.ideas.filter(idea => !idea.documentId);
  const current = ideas.find(idea => idea.id === selected);
  if (current) return <IdeaForm key={current.id} idea={current} workspace={workspace} editable={editable} refresh={refresh}
    onClose={() => setSelected('')} onOpenDocument={onOpenDocument}/>;

  const filtered = ideas.filter(idea => [idea.title, idea.description, ...idea.tags].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  if (sort === 'title') filtered.sort((a,b) => a.title.localeCompare(b.title, 'ru'));
  return <>
    <PageHeading title="Идеи">
      {editable && <button type="button" className="button primary" onClick={onNew}><Plus size={16}/> Новая идея</button>}
    </PageHeading>
    {ideas.length > 0 && <div className="filter-row">
      <input type="search" aria-label="Поиск идей" placeholder="Найти идею" value={query} onChange={event => setQuery(event.target.value)}/>
      <select aria-label="Порядок идей" value={sort} onChange={event => setSort(event.target.value)}>
        <option value="updated">Сначала недавние</option><option value="title">По названию</option>
      </select>
      <div className="segment"><button type="button" aria-pressed={!cards} onClick={() => setCards(false)}>Список</button>
        <button type="button" aria-pressed={cards} onClick={() => setCards(true)}>Карточки</button></div>
    </div>}
    {filtered.length ? <ul className={cards ? 'plain-list idea-gallery' : 'plain-list idea-list'}>
      {filtered.map(idea => <li key={idea.id}>
        <button type="button" className={cards ? 'idea-card' : 'idea-list-item'} onClick={() => setSelected(idea.id)}>
          <Lightbulb size={17}/><span className="idea-list-title"><strong>{idea.title}</strong>
            {idea.description && <small>{idea.description}</small>}</span>
        </button>
      </li>)}
    </ul> : <EmptyState icon={<Lightbulb size={22}/>} title={query ? 'Совпадений нет' : 'Здесь будут идеи'} detail={query ? undefined : 'Добавьте название и описание будущего ролика.'}/>}
  </>;
}
