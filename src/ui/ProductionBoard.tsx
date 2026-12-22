'use client';

import Link from 'next/link';
import { Columns3, Plus, Table2 } from 'lucide-react';
import { useState } from 'react';
import { stageLabels, stages, type Stage } from '../workflow';
import { activeDocuments, dateLabel, isActive, type DocumentItem, type Workspace } from './model';
import { PageHeading } from './WorkspaceViews';

type Props = {
  workspace: Workspace;
  editable: boolean;
  onNew: () => void;
  onStage: (document: DocumentItem, stage: Stage) => Promise<boolean>;
};

export function ProductionBoard({ workspace, editable, onStage, onNew }: Props) {
  const [table, setTable] = useState(false);
  const [search, setSearch] = useState('');
  const [project, setProject] = useState('');
  const [moving, setMoving] = useState('');
  const [drag, setDrag] = useState<DocumentItem | null>(null);
  const [over, setOver] = useState<Stage | null>(null);
  const projects = workspace.projects.filter(isActive);
  const names = new Map(projects.map(item => [item.id, item.name]));
  const videos = activeDocuments(workspace)
    .filter(item => item.kind === 'video' && (!project || item.projectId === project)
      && item.title.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  async function move(doc: DocumentItem, stage: Stage) {
    if (!editable || moving || doc.stage === stage) return;
    setMoving(doc.id);
    try { await onStage(doc, stage); } finally { setMoving(''); }
  }

  function stagePicker(doc: DocumentItem) {
    if (!editable) return <span>{stageLabels[doc.stage]}</span>;
    return <select value={doc.stage} disabled={Boolean(moving)} aria-label={`Этап ролика «${doc.title}»`}
      onChange={event => void move(doc, event.target.value as Stage)}>
      {stages.map(stage => <option key={stage} value={stage}>{stageLabels[stage]}</option>)}
    </select>;
  }

  return <>
    <PageHeading title="Доска роликов">
      {editable && <button type="button" className="button primary" onClick={onNew}><Plus size={16}/> Новый сценарий</button>}
    </PageHeading>
    <div className="filter-row production-filters">
      <input type="search" placeholder="Найти ролик" aria-label="Поиск роликов" value={search} onChange={event => setSearch(event.target.value)}/>
      <select aria-label="Фильтр по проекту" value={project} onChange={event => setProject(event.target.value)}>
        <option value="">Все проекты</option>{projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <div className="segment">
        <button type="button" aria-pressed={!table} onClick={() => setTable(false)}><Columns3 size={15}/> Доска</button>
        <button type="button" aria-pressed={table} onClick={() => setTable(true)}><Table2 size={15}/> Таблица</button>
      </div>
    </div>
    {table ? <div role="region" aria-label="Таблица роликов" tabIndex={0} className="production-table">
      <table><thead><tr><th scope="col">Ролик</th><th scope="col">Этап</th><th scope="col">Проект</th><th scope="col">Изменён</th></tr></thead>
        <tbody>{videos.map(doc => <tr key={doc.id}><th scope="row"><Link href={`/documents/${doc.id}`}>{doc.title}</Link></th>
          <td>{stagePicker(doc)}</td><td>{names.get(doc.projectId)}</td><td>{dateLabel(doc.updatedAt)}</td></tr>)}</tbody>
      </table>
      {!videos.length && <p className="quiet-text">Нет роликов</p>}
    </div> : <div role="region" aria-label="Этапы производства" tabIndex={0} className="production-board">
      {stages.map(stage => {
        const items = videos.filter(doc => doc.stage === stage);
        return <section key={stage} data-stage={stage} aria-label={stageLabels[stage]} className={over === stage ? 'drag-over' : ''}
          onDragOver={event => {
            if (!drag || !editable) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
            setOver(stage);
          }}
          onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null); }}
          onDrop={event => {
            event.preventDefault();
            if (drag) void move(drag, stage);
            setOver(null);
            setDrag(null);
          }}>
          <h2>{stageLabels[stage]} <small>{items.length}</small></h2>
          {items.map(doc => <article key={doc.id} draggable={editable && !moving} onDragStart={event => {
            event.dataTransfer.setData('application/x-dubl-video', doc.id);
            event.dataTransfer.effectAllowed = 'move';
            setDrag(doc);
          }} onDragEnd={() => { setDrag(null); setOver(null); }}>
            <small>{names.get(doc.projectId)}</small>
            <Link href={`/documents/${doc.id}`} draggable={false}>{doc.title}</Link>
            {editable && stagePicker(doc)}
          </article>)}
          {!items.length && <p>Нет роликов</p>}
        </section>;
      })}
    </div>}
  </>;
}
