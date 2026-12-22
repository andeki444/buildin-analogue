import { getSchema, mergeAttributes, Node, type JSONContent } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import Highlight from '@tiptap/extension-highlight'
import Image from '@tiptap/extension-image'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { Color, TextStyle } from '@tiptap/extension-text-style'
import StarterKit from '@tiptap/starter-kit'
import { prosemirrorJSONToYDoc } from '@tiptap/y-tiptap'
import * as Y from 'yjs'
import { createVideoSection, isVideoSection, videoExtensions } from './video-layout'

export { validateVideoLayout } from './video-layout'

export type DocumentKind = 'document' | 'screenplay' | 'video'

export const screenplayTypes = {
  title: 'Заголовок сценария',
  logline: 'Логлайн',
  scene: 'Сцена',
  heading: 'Заголовок сцены',
  location: 'Место действия',
  time: 'Время действия',
  action: 'Описание действия',
  character: 'Персонаж',
  dialogue: 'Реплика',
  parenthetical: 'Ремарка',
  transition: 'Переход',
  note: 'Авторская заметка',
} as const

export const videoTypes = {
  shot: 'Номер кадра',
  hook: 'Хук',
  visual: 'Визуальный ряд',
  voiceover: 'Текст диктора',
  presenter: 'Текст ведущего',
  movement: 'Действие в кадре',
  duration: 'Продолжительность',
  edit: 'Заметки для монтажа',
  reference: 'Референсы',
} as const

export type ScriptKind = keyof typeof screenplayTypes | keyof typeof videoTypes
const scriptKinds = { ...screenplayTypes, ...videoTypes }

export const scriptKindLabel = (value: unknown) =>
  typeof value === 'string' && Object.hasOwn(scriptKinds, value) ? scriptKinds[value as ScriptKind] : screenplayTypes.action

export const normalizeScriptKind = (value: unknown): ScriptKind =>
  typeof value === 'string' && Object.hasOwn(scriptKinds, value) ? value as ScriptKind : 'action'

export const continuesWith: Record<ScriptKind, ScriptKind> = {
  title: 'logline', logline: 'scene', scene: 'action', heading: 'action',
  location: 'time', time: 'action', action: 'action', character: 'dialogue',
  dialogue: 'action', parenthetical: 'dialogue', transition: 'scene', note: 'action',
  shot: 'hook', hook: 'visual', visual: 'voiceover', voiceover: 'presenter',
  presenter: 'movement', movement: 'duration', duration: 'edit', edit: 'reference', reference: 'shot',
}

export const scriptNode = (kind: ScriptKind, text = ''): JSONContent => ({
  type: 'scriptLine',
  attrs: { kind },
  ...(text ? { content: [{ type: 'text', text }] } : {}),
})

const ScriptLine = Node.create({
  name: 'scriptLine',
  group: 'block',
  content: 'inline*',
  defining: true,
  addAttributes() {
    return {
      kind: {
        default: 'action',
        parseHTML: element => normalizeScriptKind(element.getAttribute('data-script-kind')),
        renderHTML: attrs => ({ 'data-script-kind': normalizeScriptKind(attrs.kind) }),
      },
    }
  },
  parseHTML() { return [{ tag: 'p[data-script-kind]', priority: 80 }] },
  renderHTML({ node, HTMLAttributes }) {
    return ['p', mergeAttributes(HTMLAttributes, { 'data-script-label': scriptKindLabel(node.attrs.kind) }), 0]
  },
})

export const isFileUrl = (value: unknown): value is `/api/files/${string}` =>
  typeof value === 'string' && /^\/api\/files\/[a-f0-9-]{36}$/i.test(value)

export function isSafeLink(value: unknown): value is string {
  if (typeof value !== 'string' || /[\u0000-\u0020\u007f\\]/u.test(value)) return false
  if (/^\/(?!\/)/.test(value) || value.startsWith('#') || /^mailto:.+$/i.test(value)) return true
  if (!/^https?:\/\//i.test(value)) return false
  try {
    const url = new URL(value)
    return Boolean(url.hostname && !url.username && !url.password)
  } catch {
    return false
  }
}

const isImageUrl = (value: unknown): value is string =>
  isFileUrl(value) || (isSafeLink(value) && /^https:\/\//i.test(value))

const SafeImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      src: {
        default: null,
        parseHTML: element => {
          const src = element.getAttribute('src')
          return isImageUrl(src) ? src : null
        },
        renderHTML: attrs => isImageUrl(attrs.src) ? { src: attrs.src } : {},
      },
    }
  },
}).configure({ allowBase64: false, HTMLAttributes: { loading: 'lazy', referrerpolicy: 'no-referrer' } })

const Attachment = Node.create({
  name: 'attachment',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      url: { default: '', rendered: false, parseHTML: element => element.getAttribute('href') ?? '' },
      name: { default: 'Файл', rendered: false, parseHTML: element => element.textContent ?? 'Файл' },
    }
  },
  parseHTML() { return [{ tag: 'a[data-attachment]', priority: 1100 }] },
  renderHTML({ node }) {
    const name = typeof node.attrs.name === 'string' ? node.attrs.name.slice(0, 255) : 'Файл'
    return ['a', {
      'data-attachment': '',
      ...(isFileUrl(node.attrs.url) ? { href: node.attrs.url, download: name } : {}),
    }, name]
  },
})

export const fragmentName = 'default'

export const documentExtensions = [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    undoRedo: false,
    trailingNode: { notAfter: ['scriptLine', 'props'] },
    link: {
      defaultProtocol: 'https',
      openOnClick: 'whenNotEditable',
      isAllowedUri: isSafeLink,
      HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
    },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { renderWrapper: true } }),
  TextStyle,
  Color,
  Highlight.configure({ multicolor: true }),
  SafeImage,
  Attachment,
  ScriptLine,
  ...videoExtensions,
]

export function createInitialDocument(kind: DocumentKind, intro?: string): JSONContent {
  if (kind === 'screenplay') {
    return { type: 'doc', content: [
      scriptNode('logline', intro),
      scriptNode('scene'),
      scriptNode('action'),
    ] }
  }
  const paragraph: JSONContent = { type: 'paragraph' }
  if (intro) paragraph.content = [{ type: 'text', text: intro }]
  const content = [paragraph]
  if (kind === 'video') content.push(createVideoSection('storyboard'), createVideoSection('props'))
  return { type: 'doc', content }
}

export function createInitialUpdate(kind: DocumentKind, intro?: string): Uint8Array {
  const document = prosemirrorJSONToYDoc(getSchema(documentExtensions), createInitialDocument(kind, intro), fragmentName)
  try {
    return Y.encodeStateAsUpdate(document)
  } finally {
    document.destroy()
  }
}

export function scriptBodyEnd(doc: ProseMirrorNode) {
  let end = doc.content.size
  doc.forEach((node, offset) => {
    if (isVideoSection(node.type.name)) end = Math.min(end, offset)
  })
  return end
}

export function countScriptWords(doc: ProseMirrorNode) {
  const text = doc.textBetween(0, scriptBodyEnd(doc), '\n')
  return text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0
}

export function hasVideoSections(doc: Y.Doc) {
  const names = doc.getXmlFragment(fragmentName).toArray().flatMap(node => node instanceof Y.XmlElement ? [node.nodeName] : [])
  return names.includes('storyboard') && names.includes('props')
}

export function appendVideoSections(doc: Y.Doc) {
  if (hasVideoSections(doc)) return
  const fragment = doc.getXmlFragment(fragmentName)
  const seed = prosemirrorJSONToYDoc(getSchema(documentExtensions), createInitialDocument('video'), fragmentName)
  try {
    const [paragraph, storyboard, props] = seed.getXmlFragment(fragmentName).toArray() as Y.XmlElement[]
    doc.transact(() => {
      if (!fragment.length) fragment.insert(0, [paragraph.clone()])
      const nodes = fragment.toArray()
      const propsIndex = nodes.findIndex(node => node instanceof Y.XmlElement && node.nodeName === 'props')
      if (!nodes.some(node => node instanceof Y.XmlElement && node.nodeName === 'storyboard')) {
        fragment.insert(propsIndex < 0 ? fragment.length : propsIndex, [storyboard.clone()])
      }
      if (propsIndex < 0) fragment.insert(fragment.length, [props.clone()])
    })
  } finally {
    seed.destroy()
  }
}
