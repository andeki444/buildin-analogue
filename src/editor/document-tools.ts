import type { Editor, JSONContent } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from '@tiptap/y-tiptap'
import type { Content, ContentText, TDocumentDefinitions } from 'pdfmake/interfaces'
import * as Y from 'yjs'
import { fromBase64, toBase64 } from './collaboration'
import { documentExtensions, isFileUrl, isSafeLink } from './schema'
import { isVideoSection, videoSections, type VideoSection } from './video-layout'

export type CommentAnchor = { from: string; to: string; quote: string }
export type ExportFormat = 'markdown' | 'pdf' | 'screenplay'

export function captureAnchor(editor: Editor): CommentAnchor | null {
  const sync = ySyncPluginKey.getState(editor.state)
  if (!sync) return null
  const { from, to } = editor.state.selection
  const relative = (position: number) => toBase64(Y.encodeRelativePosition(
    absolutePositionToRelativePosition(position, sync.type, sync.binding.mapping),
  ))
  return {
    from: relative(from),
    to: relative(to),
    quote: editor.state.doc.textBetween(from, to, '\n').slice(0, 500),
  }
}

export function resolveAnchor(editor: Editor, anchor: CommentAnchor): { from: number; to: number } | null {
  const sync = ySyncPluginKey.getState(editor.state)
  if (!sync) return null
  try {
    const resolve = (value: string) => relativePositionToAbsolutePosition(
      sync.doc, sync.type, Y.decodeRelativePosition(fromBase64(value)), sync.binding.mapping,
    )
    const from = resolve(anchor.from)
    const to = resolve(anchor.to)
    if (from === null || to === null || from > to || (from === to && anchor.quote)) return null
    return { from, to }
  } catch {
    return null
  }
}

const plainText = (node: JSONContent): string =>
  node.text ?? (node.type === 'hardBreak' ? '\n' : (node.content ?? []).map(plainText).join(''))

const statusText = (node: JSONContent) => node.attrs?.checked === true ? 'Да' : 'Нет'

function tableModel(section: VideoSection, node: JSONContent): JSONContent {
  const cell = (text: string, heading: boolean): JSONContent => ({
    type: heading ? 'tableHeader' : 'tableCell',
    content: [{ type: 'paragraph', ...(text ? { content: [{ type: 'text', text }] } : {}) }],
  })
  const header: JSONContent = { type: 'tableRow', content: videoSections[section].headers.map(label => cell(label, true)) }
  const rows: JSONContent[] = (node.content ?? []).map(row => ({
    type: 'tableRow',
    content: (row.content ?? []).map(column => column.type === 'propCheck' ? cell(statusText(column), false) :
      { type: 'tableCell', content: (column.content ?? []).map(portableMarkdown) }),
  }))
  return { type: 'table', content: [header, ...rows] }
}

function markdownBlocks(node: JSONContent): JSONContent[] {
  if (!node.type || !isVideoSection(node.type)) return [portableMarkdown(node)]
  return [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: videoSections[node.type].title }] },
    tableModel(node.type, node)]
}

function portableMarkdown(node: JSONContent): JSONContent {
  if (node.type === 'scriptLine') return { type: 'paragraph', content: node.content?.map(portableMarkdown) }
  if (node.type === 'attachment') {
    const name = typeof node.attrs?.name === 'string' ? node.attrs.name : 'Файл'
    const url = node.attrs?.url
    const marks = isFileUrl(url) ? [{ type: 'link', attrs: { href: url } }] : []
    return { type: 'paragraph', content: [{ type: 'text', text: name, marks }] }
  }
  if (node.type === 'image' && !isSafeLink(node.attrs?.src)) return { type: 'paragraph' }
  return {
    ...node,
    ...(node.content ? { content: node.content.flatMap(markdownBlocks) } : {}),
    ...(node.marks ? { marks: node.marks.filter(mark => mark.type !== 'link' || isSafeLink(mark.attrs?.href)) } : {}),
  }
}

export function exportScreenplay(document: JSONContent, title: string): string {
  return [
    title,
    ...(document.content ?? []).map(block => {
      const text = plainText(block)
      if (block.type && isVideoSection(block.type)) {
        const section = videoSections[block.type]
        const rows = (block.content ?? []).map(row => (row.content ?? []).map(cell =>
          cell.type === 'propCheck' ? statusText(cell) : (cell.content ?? []).map(plainText).join(' ').replace(/[\t\n]/gu, ' '),
        ).join('\t'))
        return [section.title, section.headers.join('\t'), ...rows].join('\n')
      }
      if (block.type === 'attachment') return `[Файл] ${block.attrs?.name ?? ''}`
      return text
    }),
  ].join('\n\n') + '\n'
}

function pdfInline(nodes: JSONContent[]): (string | ContentText)[] {
  return nodes.map((node): string | ContentText => {
    if (node.type === 'hardBreak') return '\n'
    const marks = node.marks ?? []
    const href: unknown = marks.find(mark => mark.type === 'link')?.attrs?.href
    const color: unknown = marks.find(mark => mark.type === 'textStyle')?.attrs?.color
    const highlight: unknown = marks.find(mark => mark.type === 'highlight')?.attrs?.color
    return {
      text: plainText(node),
      bold: marks.some(mark => mark.type === 'bold'),
      italics: marks.some(mark => mark.type === 'italic'),
      ...(marks.some(mark => mark.type === 'strike') ? { decoration: 'lineThrough' } : {}),
      ...(marks.some(mark => mark.type === 'underline') ? { decoration: 'underline' } : {}),
      ...(typeof color === 'string' && /^#[\da-f]{6}$/i.test(color) ? { color } : {}),
      ...(typeof highlight === 'string' && /^#[\da-f]{6}$/i.test(highlight) ? { background: highlight } : {}),
      ...(isSafeLink(href) ? { link: new URL(href, location.origin).href, color: '#604191' } : {}),
    }
  })
}

async function pdfImage(src: string): Promise<string | null> {
  if (!isFileUrl(src)) return null
  try {
    const response = await fetch(src)
    if (!response.ok) return null
    const file = await response.blob()
    if (!['image/png', 'image/jpeg'].includes(file.type)) return null
    return await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null)
      reader.onerror = reject
      reader.readAsDataURL(file)
    })
  } catch {
    return null
  }
}

async function pdfBlock(block: JSONContent): Promise<Content> {
  const children = block.content ?? []
  if (block.type && isVideoSection(block.type)) {
    const section = videoSections[block.type]
    const table = tableModel(block.type, block)
    const body = (table.content ?? []).map(row => (row.content ?? []).map(cell => ({
      text: (cell.content ?? []).map(plainText).join('\n'), bold: cell.type === 'tableHeader',
    })))
    return { stack: [
      { text: section.title, bold: true, fontSize: 16, margin: [0, 12, 0, 5] },
      { table: { headerRows: 1, widths: block.type === 'props' ? ['*', 60] : [55, '*', 80], body }, layout: 'lightHorizontalLines' },
    ], margin: [0, 8, 0, 8] }
  }
  if (block.type === 'attachment') {
    const name = typeof block.attrs?.name === 'string' ? block.attrs.name : 'Файл'
    return {
      text: name,
      ...(isFileUrl(block.attrs?.url) ? { link: new URL(block.attrs.url, location.origin).href, color: '#604191' } : {}),
    }
  }
  if (block.type === 'image') {
    const src = typeof block.attrs?.src === 'string' ? block.attrs.src : ''
    const image = await pdfImage(src)
    if (image) return { image, fit: [440, 360], margin: [0, 8, 0, 8] }
    const text = typeof block.attrs?.alt === 'string' && block.attrs.alt ? block.attrs.alt : 'Изображение'
    return { text, ...(isSafeLink(src) ? { link: new URL(src, location.origin).href } : {}) }
  }
  if (block.type === 'bulletList' || block.type === 'orderedList') {
    const items = await Promise.all(children.map(async item => ({ stack: await Promise.all((item.content ?? []).map(pdfBlock)) })))
    return block.type === 'bulletList' ? { ul: items } : { ol: items, start: Number(block.attrs?.start) || 1 }
  }
  if (block.type === 'taskList') {
    return { stack: (block.content ?? []).map(item => ({ text: `[${item.attrs?.checked ? 'x' : ' '}] ${plainText(item)}` })) }
  }
  if (block.type === 'table') {
    const width = Math.max(0, ...children.map(row => row.content?.length ?? 0))
    if (!width) return { text: '' }
    const body = children.map(row => Array.from({ length: width }, (_, i) => {
      const cell = row.content?.[i]
      return { text: cell ? plainText(cell) : '', bold: cell?.type === 'tableHeader' }
    }))
    return { table: { body }, layout: 'lightHorizontalLines', margin: [0, 8, 0, 8] }
  }
  if (block.type === 'horizontalRule') {
    return { canvas: [{ type: 'line', x1: 0, y1: 1, x2: 440, y2: 1, lineColor: '#c8c2bf' }], margin: [0, 8, 0, 8] }
  }
  if (block.type === 'blockquote') {
    return { stack: await Promise.all(children.map(pdfBlock)), color: '#514c49', italics: true, margin: [14, 8, 0, 8] }
  }
  const text = pdfInline(children)
  if (block.type === 'heading') {
    const level = Number(block.attrs?.level)
    return { text, bold: true, fontSize: level === 1 ? 20 : level === 2 ? 16 : 13, margin: [0, 12, 0, 5] }
  }
  return { text, margin: [0, 0, 0, 5] }
}

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export function downloadRecovery(content: JSONContent) {
  const markdown = new MarkdownManager({ extensions: documentExtensions })
  download('Черновик.md', new Blob([markdown.serialize(portableMarkdown(content))], { type: 'text/markdown;charset=utf-8' }))
}

export async function exportDocument(editor: Editor, format: ExportFormat, title: string) {
  const content = editor.getJSON()
  const name = title.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_').slice(0, 100).trim() || 'Документ'
  if (format === 'markdown') {
    const markdown = editor.markdown?.serialize(portableMarkdown(content))
    if (markdown === undefined) throw new Error('Редактор Markdown недоступен')
    download(`${name}.md`, new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
    return
  }
  if (format === 'screenplay') {
    download(`${name}.txt`, new Blob([exportScreenplay(content, title)], { type: 'text/plain;charset=utf-8' }))
    return
  }
  const [{ default: pdfMake }, { default: fonts }, blocks] = await Promise.all([
    import('pdfmake/build/pdfmake'),
    import('pdfmake/build/vfs_fonts'),
    Promise.all((content.content ?? []).map(pdfBlock)),
  ])
  const definition: TDocumentDefinitions = {
    info: { title },
    pageSize: 'A4',
    pageMargins: [52, 52, 52, 52],
    defaultStyle: { font: 'Roboto', fontSize: 11, lineHeight: 1.25, color: '#262321' },
    content: [{ text: title, bold: true, fontSize: 25, margin: [0, 0, 0, 17] }, ...blocks],
  }
  pdfMake.createPdf(definition, undefined, undefined, fonts).download(`${name}.pdf`)
}
