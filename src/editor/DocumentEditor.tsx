'use client'

import Collaboration from '@tiptap/extension-collaboration'
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import { DragHandle } from '@tiptap/extension-drag-handle-react'
import { Extension, type JSONContent } from '@tiptap/core'
import { Markdown } from '@tiptap/markdown'
import { Plugin, Selection, TextSelection } from '@tiptap/pm/state'
import { EditorContent, type Editor, useEditor, useEditorState } from '@tiptap/react'
import { BubbleMenu } from '@tiptap/react/menus'
import { ySyncPluginKey } from '@tiptap/y-tiptap'
import {
  Bold, Code2, GripVertical, Heading1, Heading2, Heading3,
  Highlighter, Italic, Link2, List, ListOrdered, ListTodo, MessageSquarePlus,
  Minus, Paperclip, Quote, Redo2, Strikethrough, Table2, Undo2, Underline,
} from 'lucide-react'
import { type FormEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DocumentConnection, type EditorState, type Participant } from './collaboration'
import { captureAnchor, type CommentAnchor, downloadRecovery, exportDocument, type ExportFormat, resolveAnchor } from './document-tools'
import {
  countScriptWords, documentExtensions, type DocumentKind, fragmentName, isFileUrl, isSafeLink,
  scriptBodyEnd, validateVideoLayout,
} from './schema'
import './editor.css'

export type { CommentAnchor, EditorState, Participant }

export type EditorControls = {
  jumpToAnchor(anchor: CommentAnchor): boolean
  export(format: ExportFormat, title: string): void
  importMarkdown(text: string): boolean
}

type Props = {
  documentId: string
  workspaceId: string
  wsUrl?: string
  kind: DocumentKind
  editable: boolean
  user: { id: string; name: string; avatarUrl?: string | null }
  comparison?: { title: string; words: number }[]
  onStateChange?: (state: EditorState) => void
  onEditorReady?: (controls: EditorControls | null) => void
  onCommentSelection?: (anchor: CommentAnchor) => void
}

type ConnectionState = {
  connection: DocumentConnection
  ready: boolean
  editable: boolean
  user: Participant | null
  status: EditorState['status']
  generation: number
  recovery: JSONContent | null
}

export default function DocumentEditor(props: Props) {
  const { documentId, wsUrl, user, onStateChange } = props
  const onState = useRef(onStateChange)
  const onComment = useRef(props.onCommentSelection)
  const commentSelection = useCallback((anchor: CommentAnchor) => onComment.current?.(anchor), [])
  const [connected, setConnected] = useState<ConnectionState | null>(null)
  const [draftError, setDraftError] = useState(false)
  useEffect(() => { onState.current = onStateChange }, [onStateChange])
  useEffect(() => { onComment.current = props.onCommentSelection }, [props.onCommentSelection])
  useEffect(() => {
    setConnected(null)
    setDraftError(false)
    onState.current?.({ status: 'connecting', participants: [] })
    const connection = new DocumentConnection(documentId, user.id, wsUrl, state => {
      setConnected({
        connection, ready: state.ready, editable: state.editable, user: state.user, status: state.status,
        generation: state.generation, recovery: state.recovery,
      })
      onState.current?.({ status: state.status, participants: state.participants, reviewAt: state.reviewAt })
    })
    return () => connection.destroy()
  }, [documentId, user.id, wsUrl])

  if (connected?.status === 'forbidden') {
    return <p className="dubl-editor-feedback" role="alert">Доступ к этому документу закрыт.</p>
  }
  if (!connected?.ready || !connected.user) {
    return <p className="dubl-editor-feedback" role="status">
      {connected?.status === 'offline' ? 'Для открытия документа требуется подключение к сети.' :
        connected?.status === 'error' ? 'Не удалось подключиться. Повторяем попытку…' : 'Загружаем документ…'}
    </p>
  }
  return <>
    {connected.status === 'error' && !connected.recovery && <p className="dubl-editor-feedback" role="alert">
      Сервер не подтвердил сохранение последних изменений. При необходимости выгрузите копию документа.
    </p>}
    {connected.recovery && <div className="dubl-editor-recovery">
      <p className="dubl-editor-feedback" role="status">Есть локальный черновик с изменениями, которые сервер не принял.</p>
      <button type="button" className="dubl-editor-add" onClick={() => {
        try { downloadRecovery(connected.recovery as JSONContent); setDraftError(false) } catch { setDraftError(true) }
      }}>Скачать черновик</button>
      {draftError && <p className="dubl-editor-feedback" role="alert">Не удалось подготовить черновик.</p>}
    </div>}
    <EditorCanvas key={connected.generation} {...props} connection={connected.connection}
      kind={props.kind === 'screenplay' ? 'document' : props.kind}
      onCommentSelection={props.onCommentSelection ? commentSelection : undefined}
      participant={connected.user} editable={props.editable && connected.editable} />
  </>
}

const formatActions = [
  { label: 'Жирный', icon: Bold, active: 'bold', run: (editor: Editor) => editor.chain().focus().toggleBold().run() },
  { label: 'Курсив', icon: Italic, active: 'italic', run: (editor: Editor) => editor.chain().focus().toggleItalic().run() },
  { label: 'Подчёркнутый', icon: Underline, active: 'underline', run: (editor: Editor) => editor.chain().focus().toggleUnderline().run() },
  { label: 'Зачёркнутый', icon: Strikethrough, active: 'strike', run: (editor: Editor) => editor.chain().focus().toggleStrike().run() },
  { label: 'Выделить цветом', icon: Highlighter, active: 'highlight', run: (editor: Editor) => editor.chain().focus().toggleHighlight({ color: '#f1d88d' }).run() },
]

const blockActions = [
  { label: 'Обычный текст', run: (editor: Editor) => editor.chain().focus().setParagraph().run() },
  { label: 'Заголовок 1', icon: Heading1, run: (editor: Editor) => editor.chain().focus().toggleHeading({ level: 1 }).run() },
  { label: 'Заголовок 2', icon: Heading2, run: (editor: Editor) => editor.chain().focus().toggleHeading({ level: 2 }).run() },
  { label: 'Заголовок 3', icon: Heading3, run: (editor: Editor) => editor.chain().focus().toggleHeading({ level: 3 }).run() },
  { label: 'Маркированный список', icon: List, run: (editor: Editor) => editor.chain().focus().toggleBulletList().run() },
  { label: 'Нумерованный список', icon: ListOrdered, run: (editor: Editor) => editor.chain().focus().toggleOrderedList().run() },
  { label: 'Чек-лист', icon: ListTodo, run: (editor: Editor) => editor.chain().focus().toggleTaskList().run() },
  { label: 'Цитата', icon: Quote, run: (editor: Editor) => editor.chain().focus().toggleBlockquote().run() },
  { label: 'Разделитель', icon: Minus, run: (editor: Editor) => editor.chain().focus().setHorizontalRule().run() },
  { label: 'Блок кода', icon: Code2, run: (editor: Editor) => editor.chain().focus().toggleCodeBlock().run() },
  { label: 'Таблица', icon: Table2, run: (editor: Editor) => editor.chain().focus().insertTable({ rows: 3, cols: 3 }).run() },
]

const tableActions = [
  { label: 'Строка после', run: (editor: Editor) => editor.chain().focus().addRowAfter().run() },
  { label: 'Удалить строку', run: (editor: Editor) => editor.chain().focus().deleteRow().run() },
  { label: 'Столбец после', run: (editor: Editor) => editor.chain().focus().addColumnAfter().run() },
  { label: 'Удалить столбец', run: (editor: Editor) => editor.chain().focus().deleteColumn().run() },
  { label: 'Удалить таблицу', run: (editor: Editor) => editor.chain().focus().deleteTable().run() },
]

const pluralWords = new Intl.PluralRules('ru')

const PreserveStoredMarks = Extension.create({
  name: 'preserveStoredMarks',
  addProseMirrorPlugins() {
    return [new Plugin({
      appendTransaction(transactions, previous, current) {
        if (!previous.storedMarks || current.storedMarks || !previous.selection.empty || !current.selection.empty) return
        const remote = transactions.some(transaction => {
          const sync = transaction.getMeta(ySyncPluginKey)
          return sync?.isChangeOrigin && !sync.isUndoRedoOperation
        })
        const parent = current.selection.$from.parent.type
        if (!remote || !parent.isTextblock || previous.selection.$from.parent.type !== parent) return
        // Yjs restores the cursor after remote updates, which clears ProseMirror's pending typing format.
        return current.tr.setStoredMarks(parent.allowedMarks(previous.storedMarks)).setMeta('addToHistory', false)
      },
    })]
  },
})

type SlashMenu = { from: number; to: number; query: string; left: number; top: number }
type Action = { label: string; run(editor: Editor): unknown }
const VideoLayout = Extension.create({
  name: 'videoLayout',
  addKeyboardShortcuts() {
    return {
      'Mod-a': ({ editor }) => {
        const { doc, selection, tr } = editor.state
        const { $from } = selection
        const end = scriptBodyEnd(doc)
        if ($from.pos >= end && $from.parent.isTextblock) {
          editor.view.dispatch(tr.setSelection(TextSelection.create(doc, $from.start(), $from.end())))
          return true
        }
        const start = Selection.findFrom(doc.resolve(0), 1, true)
        const finish = Selection.findFrom(doc.resolve(end), -1, true)
        if (start && finish && start.from <= finish.to && start.from < end) {
          editor.view.dispatch(tr.setSelection(TextSelection.create(doc, start.from, finish.to)))
        }
        return true
      },
    }
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      filterTransaction(transaction) {
        return !transaction.docChanged || transaction.getMeta(ySyncPluginKey)?.isChangeOrigin === true ||
          validateVideoLayout(transaction.doc)
      },
    })]
  },
})

function wordLabel(words: number) {
  const plural = pluralWords.select(words)
  return words + ' ' + (plural === 'one' ? 'слово' : plural === 'few' ? 'слова' : 'слов')
}

function wordDifference(current: number, previous: number) {
  const delta = current - previous
  if (!delta) return 'Столько же слов'
  return (delta > 0 ? 'Длиннее на ' : 'Короче на ') + wordLabel(Math.abs(delta))
}

const EditorCanvas = memo(function EditorCanvas({
  connection, participant, workspaceId, kind, editable, comparison, onEditorReady, onCommentSelection,
}: Omit<Props, 'kind'> & { kind: 'document' | 'video'; connection: DocumentConnection; participant: Participant }) {
  const editorRef = useRef<Editor | null>(null)
  const file = useRef<HTMLInputElement>(null)
  const slashRef = useRef<SlashMenu | null>(null)
  const activeOption = useRef(0)
  const [slash, setSlash] = useState<SlashMenu | null>(null)
  const [selectedOption, setSelectedOption] = useState(0)
  const slashElement = useRef<HTMLDivElement>(null)
  const [link, setLink] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [schemaError, setSchemaError] = useState(false)
  const [words, setWords] = useState(0)
  const currentControls = useRef(onEditorReady)
  const slashActions: Action[] = useMemo(() => [
    ...blockActions,
    { label: 'Изображение или файл', run: () => file.current?.click() },
  ], [])

  function closeSlash() {
    slashRef.current = null
    setSlash(null)
  }

  function chooseSlash(editor: Editor, action: Action, pick: SlashMenu) {
    closeSlash()
    if (editor.chain().focus().deleteRange({ from: pick.from, to: pick.to }).run()) action.run(editor)
  }

  const editor = useEditor({
    extensions: [
      ...documentExtensions, Markdown, PreserveStoredMarks, ...(kind === 'video' ? [VideoLayout] : []),
      Collaboration.configure({ document: connection.doc, field: fragmentName }),
      CollaborationCaret.configure({ provider: { awareness: connection.awareness }, user: participant }),
    ],
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    enableContentCheck: true,
    editable,
    onCreate: ({ editor }) => { editorRef.current = editor },
    onContentError: ({ editor, disableCollaboration }) => {
      disableCollaboration()
      editor.setEditable(false)
      setSchemaError(true)
      setMessage('Формат документа требует обновления приложения. Редактирование приостановлено.')
    },
    editorProps: {
      attributes: { class: 'dubl-prose', 'aria-label': 'Текст документа', role: 'textbox', 'aria-multiline': 'true', spellcheck: 'true' },
      handleKeyDown(view, event) {
        if (event.isComposing || view.composing || event.keyCode === 229) return false
        const editor = editorRef.current
        if (!editor?.isEditable) return false
        const menu = slashRef.current
        if (menu) {
          const options = slashActions.filter(action => action.label.toLowerCase().includes(menu.query))
          if (event.key === 'Escape') {
            closeSlash()
            return true
          }
          if (options.length && ['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) {
            if (event.key === 'Enter') {
              chooseSlash(editor, options[activeOption.current] ?? options[0], menu)
            } else {
              activeOption.current = (activeOption.current + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length
              setSelectedOption(activeOption.current)
            }
            return true
          }
        }
        return false
      },
    },
  }, [connection])

  const styleState = useEditorState({
    editor,
    selector: ({ editor }) => ({
      table: editor?.isActive('table'),
      active: formatActions.map(({ active }) => editor?.isActive(active) ?? false),
    }),
  })
  useEffect(() => { editor?.setEditable(editable && !schemaError) }, [editable, editor, schemaError])
  useEffect(() => { currentControls.current = onEditorReady }, [onEditorReady])
  useEffect(() => {
    slashElement.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [selectedOption])

  useEffect(() => {
    if (!editor) return
    const controls: EditorControls = {
      jumpToAnchor(anchor) {
        const range = resolveAnchor(editor, anchor)
        return !!range && editor.chain().focus().setTextSelection(range).scrollIntoView().run()
      },
      export(format, title) {
        setMessage('')
        void exportDocument(editor, format, title).catch(() => setMessage('Не удалось подготовить файл.'))
      },
      importMarkdown(text) {
        if (!editor.isEditable || !text.trim() || new TextEncoder().encode(text).length > 350_000) return false
        try {
          return editor.chain().focus().insertContentAt(scriptBodyEnd(editor.state.doc), text, { contentType: 'markdown' }).run()
        } catch {
          return false
        }
      },
    }
    currentControls.current?.(controls)
    return () => currentControls.current?.(null)
  }, [editor])

  useEffect(() => {
    if (!editor) return
    let timeout: ReturnType<typeof setTimeout>
    const update = () => { clearTimeout(timeout); timeout = setTimeout(() => setWords(countScriptWords(editor.state.doc)), 180) }
    const trackSlash = () => {
      const { $from, empty } = editor.state.selection
      if (!empty || !editor.isEditable || !editor.isFocused || editor.view.composing || $from.parent.type.spec.code) {
        if (slashRef.current) closeSlash()
        return
      }
      const prefix = $from.parent.textBetween(Math.max(0, $from.parentOffset - 44), $from.parentOffset, '', '\n')
      const match = /(?:^|\s)\/([^\s/]*)$/u.exec(prefix)
      if (!match) {
        if (slashRef.current) closeSlash()
        return
      }
      const to = $from.pos
      const from = to - match[1].length - 1
      const query = match[1].toLowerCase()
      if (slashRef.current?.from === from && slashRef.current.to === to && slashRef.current.query === query) return
      const coordinates = editor.view.coordsAtPos(from)
      const next = { from, to, query, left: Math.max(8, Math.min(coordinates.left, window.innerWidth - 265)),
        top: Math.max(8, Math.min(coordinates.bottom + 8, window.innerHeight - 220)) }
      slashRef.current = next
      activeOption.current = 0
      setSelectedOption(0)
      setSlash(next)
    }
    const closeOnScroll = (event: Event) => {
      if (event.target instanceof Node && slashElement.current?.contains(event.target)) return
      if (slashRef.current) closeSlash()
    }
    editor.on('update', update)
    editor.on('transaction', trackSlash)
    editor.on('blur', closeSlash)
    document.addEventListener('scroll', closeOnScroll, true)
    window.addEventListener('resize', closeSlash)
    update()
    return () => {
      clearTimeout(timeout)
      editor.off('update', update)
      editor.off('transaction', trackSlash)
      editor.off('blur', closeSlash)
      document.removeEventListener('scroll', closeOnScroll, true)
      window.removeEventListener('resize', closeSlash)
    }
  }, [editor])

  async function upload(selected: File | undefined) {
    if (!editor || !editor.isEditable || !selected) return
    const point = captureAnchor(editor)
    const form = new FormData()
    form.append('file', selected)
    setMessage('Загружаем файл…')
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/files`, { method: 'POST', body: form })
      const result = await response.json()
      if (!response.ok || !isFileUrl(result.url)) throw new Error(result.error || 'Файл не загружен.')
      if (editor.isDestroyed || !editor.isEditable) return
      const place = point && resolveAnchor(editor, { ...point, to: point.from, quote: '' })
      const content = /^image\/(png|jpeg|gif|webp|avif)$/.test(result.mime)
        ? { type: 'image', attrs: { src: result.url, alt: result.name } }
        : { type: 'attachment', attrs: { url: result.url, name: result.name } }
      const end = scriptBodyEnd(editor.state.doc)
      editor.chain().focus().insertContentAt(Math.min(place?.from ?? end, end), content).run()
      setMessage('')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Файл не загружен.')
    }
  }

  function submitLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editor || link === null) return
    const value = link.trim()
    if (!value) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
    } else {
      const href = value.includes(':') || value.startsWith('/') || value.startsWith('#') ? value : `https://${value}`
      if (!isSafeLink(href)) {
        setMessage('Введите ссылку HTTP, HTTPS или mailto.')
        return
      }
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run()
    }
    setMessage('')
    setLink(null)
  }

  function comment() {
    if (!editor || editor.state.selection.empty) return
    const anchor = captureAnchor(editor)
    if (anchor?.quote) onCommentSelection?.(anchor)
  }

  if (!editor) return null
  const options = slash ? slashActions.filter(action => action.label.toLowerCase().includes(slash.query)) : []
  const canEdit = editable && !schemaError
  return <section className={`dubl-editor dubl-editor--${kind}`} aria-label="Редактор">
    {canEdit && <div className="dubl-editor-toolbar" role="group" aria-label="Инструменты редактора">
      <IconButton label="Отменить" onClick={() => editor.commands.undo()}><Undo2 size={16} /></IconButton>
      <IconButton label="Повторить" onClick={() => editor.commands.redo()}><Redo2 size={16} /></IconButton>
      <span className="dubl-editor-divider" aria-hidden="true" />
      <label className="dubl-editor-select">
        <span className="dubl-editor-sr">Добавить блок</span>
        <select value="" onChange={event => blockActions[Number(event.target.value)]?.run(editor)}>
          <option value="" disabled>Блок</option>
          {blockActions.map((action, index) => <option key={action.label} value={index}>{action.label}</option>)}
        </select>
      </label>
      <span className="dubl-editor-divider" aria-hidden="true" />
      {formatActions.map(({ label, icon: Icon, run }, index) => <IconButton key={label} label={label} pressed={styleState?.active[index]} onClick={() => run(editor)}><Icon size={16} /></IconButton>)}
      <label className="dubl-editor-color" title="Цвет текста">
        <span aria-hidden="true">А</span>
        <input aria-label="Цвет текста" type="color" defaultValue="#92432b" onChange={event => editor.chain().focus().setColor(event.target.value).run()} />
      </label>
      <IconButton label="Ссылка" onClick={() => setLink(link === null ? (editor.getAttributes('link').href ?? '') : null)}><Link2 size={16} /></IconButton>
      <IconButton label="Прикрепить файл или изображение" onClick={() => file.current?.click()}><Paperclip size={16} /></IconButton>
      {styleState?.table && <label className="dubl-editor-select">
        <span className="dubl-editor-sr">Изменить таблицу</span>
        <select value="" onChange={event => tableActions[Number(event.target.value)]?.run(editor)}>
          <option value="" disabled>Таблица</option>
          {tableActions.map((action, index) => <option key={action.label} value={index}>{action.label}</option>)}
        </select>
      </label>}
      <input hidden type="file" ref={file} onChange={event => {
        void upload(event.currentTarget.files?.[0])
        event.currentTarget.value = ''
      }} />
      {link !== null && <form className="dubl-editor-link" onSubmit={submitLink}>
        <label><span className="dubl-editor-sr">Адрес ссылки</span><input type="text" value={link} onChange={event => setLink(event.target.value)}
          placeholder="https://…" autoFocus onKeyDown={event => { if (event.key === 'Escape') { setLink(null); editor.commands.focus() } }} /></label>
        <button type="submit">{link.trim() ? 'Вставить' : 'Убрать'}</button>
        <button type="button" onClick={() => { setLink(null); editor.commands.focus() }}>Отмена</button>
      </form>}
    </div>}
    <EditorContent editor={editor} className="dubl-editor-content" />
    {message && <p className="dubl-editor-feedback" role="status">{message}</p>}
    {canEdit && <DragHandle editor={editor} computePositionConfig={{ placement: 'left-start' }}>
      <span className="dubl-editor-handle" aria-hidden="true"><GripVertical size={16} /></span>
    </DragHandle>}
    {(canEdit || onCommentSelection) && <BubbleMenu editor={editor} className="dubl-editor-bubble"
      options={{ placement: 'top', offset: 8 }}
      shouldShow={({ editor: current, state }) => current.isFocused && state.selection instanceof TextSelection && !state.selection.empty}>
      {canEdit && formatActions.slice(0, 4).map(({ label, icon: Icon, active, run }) =>
        <IconButton key={label} label={label} pressed={editor.isActive(active)} onClick={() => run(editor)}><Icon size={16} /></IconButton>)}
      {onCommentSelection && <IconButton label="Комментировать выделение" onClick={comment}><MessageSquarePlus size={16} /></IconButton>}
    </BubbleMenu>}
    {options.length > 0 && slash && <div ref={slashElement} className="dubl-editor-slash" role="group" aria-label="Блоки редактора"
      style={{ left: slash.left, top: slash.top }}>
      {options.map((action, index) => <button type="button" key={action.label} data-selected={index === selectedOption}
        onMouseDown={event => event.preventDefault()} onClick={() => chooseSlash(editor, action, slash)}>{action.label}</button>)}
    </div>}
    <span className="dubl-editor-sr" role="status">
      {options.length > 0 ? `${options[selectedOption]?.label ?? ''}, ${selectedOption + 1} из ${options.length}` : ''}
    </span>
    <footer className="dubl-editor-footer">
      <span>{wordLabel(words)}</span>
      {kind === 'video' && comparison && comparison.length > 0 && <details className="dubl-word-comparison">
        <summary>Сравнить с последними сценариями</summary>
        <ul>{comparison.slice(0, 3).map(({ title, words: previous }, index) =>
          <li key={title + index}><span>{title}</span><span>{wordDifference(words, previous)}</span></li>)}</ul>
      </details>}
    </footer>
  </section>
})

function IconButton({ label, onClick, pressed, disabled, children }: {
  label: string
  onClick: () => void
  pressed?: boolean
  disabled?: boolean
  children: React.ReactNode
}) {
  return <button type="button" className="dubl-editor-icon" title={label} aria-label={label}
    aria-pressed={pressed} disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={onClick}>
    {children}
  </button>
}
