import { getSchema } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { yDocToProsemirrorJSON } from '@tiptap/y-tiptap'
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { fromBase64, toBase64 } from './collaboration'
import { exportScreenplay } from './document-tools'
import { appendVideoSections, countScriptWords, createInitialUpdate, documentExtensions, fragmentName, isSafeLink, validateVideoLayout } from './schema'

describe('формат редактора', () => {
  it('сохраняет обычный текст, две обязательные таблицы и настоящий статус реквизита', () => {
    const doc = new Y.Doc()
    try {
      Y.applyUpdate(doc, createInitialUpdate('video', 'Как записать первый ролик?'))
      const fragment = doc.getXmlFragment(fragmentName)
      const storyboard = fragment.get(1) as Y.XmlElement
      const row = storyboard.get(0) as Y.XmlElement
      const cell = row.get(1) as Y.XmlElement
      const paragraph = cell.get(0) as Y.XmlElement
      const cellText = new Y.XmlText()
      paragraph.insert(0, [cellText])
      cellText.insert(0, 'Слова из раскадровки')
      const props = fragment.get(2) as Y.XmlElement
      const ready = (props.get(0) as Y.XmlElement).get(1) as Y.XmlElement<{ checked: boolean }>
      ready.setAttribute('checked', true)
      const json = yDocToProsemirrorJSON(doc, fragmentName)
      const model = getSchema(documentExtensions).nodeFromJSON(json)
      model.check()
      expect(validateVideoLayout(model)).toBe(true)
      expect(countScriptWords(model)).toBe(4)
      const text = exportScreenplay(json, 'План выпуска')
      expect(text).toContain('Раскадровка\nКадр\tЧто в кадре\tНа монтаже')
      expect(text).toContain('Слова из раскадровки')
      expect(text).toContain('Реквизит\tГотово\n\tДа')
    } finally {
      doc.destroy()
    }
  })

  it('добавляет секции к старому сценарию без замены исходного текста', () => {
    const doc = new Y.Doc()
    try {
      Y.applyUpdate(doc, createInitialUpdate('screenplay', 'Существующий текст'))
      const fragment = doc.getXmlFragment(fragmentName)
      const original = fragment.get(0) as Y.XmlElement
      const text = original.get(0) as Y.XmlText
      const anchor = Y.createRelativePositionFromTypeIndex(text, 3)
      appendVideoSections(doc)
      appendVideoSections(doc)
      expect(fragment.get(0)).toBe(original)
      expect(fragment.length).toBe(5)
      expect(Y.createAbsolutePositionFromRelativePosition(anchor, doc)).toMatchObject({ type: text, index: 3 })
      expect(validateVideoLayout(getSchema(documentExtensions).nodeFromJSON(yDocToProsemirrorJSON(doc, fragmentName)))).toBe(true)
    } finally {
      doc.destroy()
    }
  })

  it('импортирует Markdown с форматированием и таблицей', () => {
    const markdown = new MarkdownManager({ extensions: documentExtensions })
    const input = '# Глава\n\n**Жирный** и *курсив*.\n\n| Имя | Роль |\n| - | - |\n| Ирина | Редактор |'
    const json = markdown.parse(input)
    getSchema(documentExtensions).nodeFromJSON(json).check()
    expect(json.content?.map(block => block.type)).toEqual(['heading', 'paragraph', 'table'])
    expect(markdown.serialize(json)).toContain('**Жирный**')
  })

  it('отклоняет небезопасные URI и разрешает документы и веб-ссылки', () => {
    expect(isSafeLink('javascript:alert(1)')).toBe(false)
    expect(isSafeLink('https:\\example.org')).toBe(false)
    expect(isSafeLink('https://')).toBe(false)
    expect(isSafeLink('https://example.org')).toBe(true)
    expect(isSafeLink('/api/files/723abcdb-c0ee-41e2-a8a3-4526941876d1')).toBe(true)
  })

  it('кодирует бинарный WebSocket-кадр без потери байтов', () => {
    const bytes = Uint8Array.from({ length: 80_000 }, (_, index) => index % 256)
    expect(fromBase64(toBase64(bytes))).toEqual(bytes)
  })

  it('сохраняет привязку к тексту после удалённой вставки до выделения', () => {
    const local = new Y.Doc()
    const remote = new Y.Doc()
    try {
      const combined = createInitialUpdate('document', 'Ирина приехала.')
      Y.applyUpdate(local, combined)
      Y.applyUpdate(remote, combined)
      const text = (local.getXmlFragment(fragmentName).get(0) as Y.XmlElement).get(0) as Y.XmlText
      const cursor = Y.createRelativePositionFromTypeIndex(text, 0)
      const remoteText = (remote.getXmlFragment(fragmentName).get(0) as Y.XmlElement).get(0) as Y.XmlText
      remoteText.insert(0, 'Сегодня ')
      Y.applyUpdate(local, Y.encodeStateAsUpdate(remote))
      const position = Y.createAbsolutePositionFromRelativePosition(cursor, local)
      expect(position?.index).toBe('Сегодня '.length)
      expect(text.toString().slice(position?.index)).toBe('Ирина приехала.')
    } finally {
      local.destroy()
      remote.destroy()
    }
  })
})
