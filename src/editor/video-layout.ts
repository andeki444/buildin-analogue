import { Node, type Editor, type JSONContent, type NodeViewRendererProps } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import type { ViewMutationRecord } from '@tiptap/pm/view'

export const videoSections = {
  storyboard: { title: 'Раскадровка', headers: ['Кадр', 'Что в кадре', 'На монтаже'], row: 'storyboardRow' },
  props: { title: 'Реквизит', headers: ['Реквизит', 'Готово'], row: 'propRow' },
} as const

export type VideoSection = keyof typeof videoSections

export const isVideoSection = (node: string): node is VideoSection => Object.hasOwn(videoSections, node)

const paragraph = (): JSONContent => ({ type: 'paragraph' })

export function createVideoRow(section: VideoSection): JSONContent {
  const cell = (type: string): JSONContent => ({ type, content: [paragraph()] })
  if (section === 'props') {
    return { type: 'propRow', content: [cell('propCell'), { type: 'propCheck', attrs: { checked: false } }] }
  }
  return { type: 'storyboardRow', content: videoSections.storyboard.headers.map(() => cell('storyboardCell')) }
}

export function createVideoSection(section: VideoSection): JSONContent {
  return { type: section, content: [createVideoRow(section)] }
}

export function validateVideoLayout(doc: ProseMirrorNode) {
  if (doc.childCount < 3 || doc.child(doc.childCount - 2).type.name !== 'storyboard' ||
    doc.lastChild?.type.name !== 'props') return false
  let sections = 0
  let checkedValid = true
  doc.descendants(node => {
    if (isVideoSection(node.type.name)) sections += 1
    if (node.type.name === 'propCheck' && typeof node.attrs.checked !== 'boolean') checkedValid = false
  })
  return sections === 2 && checkedValid
}

function selectedRow(editor: Editor, section: VideoSection, sectionPosition: number | undefined) {
  if (sectionPosition === undefined) return null
  const { $from } = editor.state.selection
  const { row } = videoSections[section]
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name === row && $from.before(depth - 1) === sectionPosition) {
      return { from: $from.before(depth), to: $from.after(depth) }
    }
  }
  return null
}

function addRow(editor: Editor, node: ProseMirrorNode, position: number, section: VideoSection) {
  const row = editor.schema.nodeFromJSON(createVideoRow(section))
  const end = position + node.nodeSize - 1
  const tr = editor.state.tr.insert(end, row)
  tr.setSelection(TextSelection.near(tr.doc.resolve(end + 1)))
  editor.view.dispatch(tr.scrollIntoView())
  editor.view.focus()
}

function sectionView(section: VideoSection, props: NodeViewRendererProps) {
  let current = props.node
  const { editor, getPos } = props
  const { title, headers } = videoSections[section]
  const dom = document.createElement('section')
  dom.dataset.videoSection = section
  dom.setAttribute('aria-label', title)
  const heading = document.createElement('h2')
  heading.contentEditable = 'false'
  heading.textContent = title
  const scroll = document.createElement('div')
  scroll.className = 'dubl-video-scroll'
  scroll.setAttribute('aria-label', 'Таблица «' + title + '»')
  scroll.setAttribute('role', 'region')
  scroll.tabIndex = 0
  const table = document.createElement('table')
  table.className = 'dubl-video-table'
  table.setAttribute('aria-label', title)
  const row = table.createTHead().insertRow()
  row.contentEditable = 'false'
  for (const label of headers) {
    const header = document.createElement('th')
    header.scope = 'col'
    header.textContent = label
    row.append(header)
  }
  const contentDOM = table.createTBody()
  scroll.append(table)

  const actions = document.createElement('div')
  actions.contentEditable = 'false'
  actions.className = 'dubl-video-actions'
  const insert = document.createElement('button')
  insert.type = 'button'
  insert.textContent = 'Добавить строку'
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.textContent = 'Удалить выбранную строку'
  actions.append(insert, remove)
  dom.append(heading, scroll, actions)

  const refresh = () => {
    actions.hidden = !editor.isEditable
    remove.disabled = current.childCount <= 1 || !selectedRow(editor, section, getPos())
  }
  insert.addEventListener('click', () => {
    const pos = getPos()
    if (editor.isEditable && pos !== undefined) addRow(editor, current, pos, section)
  })
  remove.addEventListener('click', () => {
    const range = selectedRow(editor, section, getPos())
    if (!editor.isEditable || current.childCount <= 1 || !range) return
    editor.view.dispatch(editor.state.tr.delete(range.from, range.to).scrollIntoView())
    editor.view.focus()
  })
  editor.on('transaction', refresh)
  editor.on('update', refresh)
  refresh()

  return {
    dom,
    contentDOM,
    update(node: ProseMirrorNode) {
      if (node.type !== current.type) return false
      current = node
      refresh()
      return true
    },
    stopEvent: (event: Event) => event.target instanceof HTMLElement && actions.contains(event.target),
    ignoreMutation: ({ target }: ViewMutationRecord) => !contentDOM.contains(target),
    destroy() { editor.off('transaction', refresh); editor.off('update', refresh) },
  }
}

function sectionNode(section: VideoSection) {
  const { row, title, headers } = videoSections[section]
  return Node.create({
    name: section,
    group: 'block',
    content: row + '+',
    defining: true,
    isolating: true,
    selectable: false,
    parseHTML() {
      return [{ tag: 'section[data-video-section="' + section + '"]', contentElement: 'tbody' }]
    },
    renderHTML() {
      return ['section', { 'data-video-section': section, 'aria-label': title },
        ['h2', { contenteditable: 'false' }, title],
        ['table', { 'aria-label': title },
          ['thead', { contenteditable: 'false' }, ['tr', ...headers.map(label => ['th', { scope: 'col' }, label])]],
          ['tbody', 0]]]
    },
    addNodeView() { return props => sectionView(section, props) },
  })
}

const StoryboardRow = Node.create({
  name: 'storyboardRow',
  content: 'storyboardCell storyboardCell storyboardCell',
  parseHTML() { return [{ tag: 'tr[data-storyboard-row]' }] },
  renderHTML() { return ['tr', { 'data-storyboard-row': '' }, 0] },
})

const StoryboardCell = Node.create({
  name: 'storyboardCell',
  content: 'paragraph+',
  isolating: true,
  parseHTML() { return [{ tag: 'td[data-storyboard-cell]' }] },
  renderHTML() { return ['td', { 'data-storyboard-cell': '' }, 0] },
})

const PropRow = Node.create({
  name: 'propRow',
  content: 'propCell propCheck',
  parseHTML() { return [{ tag: 'tr[data-prop-row]' }] },
  renderHTML() { return ['tr', { 'data-prop-row': '' }, 0] },
})

const PropCell = Node.create({
  name: 'propCell',
  content: 'paragraph+',
  isolating: true,
  parseHTML() { return [{ tag: 'td[data-prop-cell]' }] },
  renderHTML() { return ['td', { 'data-prop-cell': '' }, 0] },
})

const PropCheck = Node.create({
  name: 'propCheck',
  atom: true,
  selectable: false,
  addAttributes() {
    return { checked: { default: false, parseHTML: element => element.getAttribute('data-checked') === 'true' } }
  },
  parseHTML() { return [{ tag: 'td[data-prop-check]' }] },
  renderHTML({ node }) {
    return ['td', { 'data-prop-check': '', 'data-checked': node.attrs.checked === true ? 'true' : 'false', contenteditable: 'false' },
      ['input', { type: 'checkbox', disabled: '', 'aria-label': 'Готово', ...(node.attrs.checked === true ? { checked: '' } : {}) }]]
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node
      const dom = document.createElement('td')
      dom.dataset.propCheck = ''
      dom.contentEditable = 'false'
      const label = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'checkbox'
      const text = document.createElement('span')
      text.textContent = 'Готово'
      text.className = 'dubl-editor-sr'
      label.append(input, text)
      dom.append(label)
      const refresh = () => {
        if (input.disabled === editor.isEditable) input.disabled = !editor.isEditable
      }
      input.checked = current.attrs.checked === true
      input.addEventListener('change', () => {
        const pos = getPos()
        if (!editor.isEditable || pos === undefined) {
          input.checked = current.attrs.checked === true
          return
        }
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { checked: input.checked }))
      })
      editor.on('update', refresh)
      refresh()
      return {
        dom,
        update(next) {
          if (next.type !== current.type) return false
          current = next
          input.checked = current.attrs.checked === true
          refresh()
          return true
        },
        stopEvent: () => true,
        ignoreMutation: () => true,
        destroy() { editor.off('update', refresh) },
      }
    }
  },
})

export const videoExtensions = [
  sectionNode('storyboard'), StoryboardRow, StoryboardCell,
  sectionNode('props'), PropRow, PropCell, PropCheck,
]
