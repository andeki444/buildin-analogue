import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

test('сценарий хранит обычный текст, фиксированные таблицы и отметки реквизита', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  async function create<T>(endpoint: string, data: unknown): Promise<T> {
    const response = await page.request.post(endpoint, { data, headers: { origin } })
    expect(response.status(), await response.text()).toBe(201)
    return response.json() as Promise<T>
  }

  await create('/api/auth/register', {
    name: 'Сценарист', email: `script-${randomUUID().slice(0, 8)}@example.test`, password: 'Script-test-password-24',
  })
  const workspace = await create<{ id: string }>('/api/workspaces', { name: 'Команда' })
  const project = await create<{ id: string }>('/api/projects', { workspaceId: workspace.id, name: 'Ролики' })
  const idea = await create<{ id: string }>('/api/ideas', { workspaceId: workspace.id, projectId: project.id, title: 'Предыдущий сценарий', description: 'Вступление' })
  const baseline = await create<{ id: string }>('/api/ideas/' + idea.id + '/convert', { projectId: project.id })
  expect((await page.request.patch('/api/documents/' + baseline.id + '/review', { headers: { origin }, data: { review: true } })).status()).toBe(200)
  const script = await create<{ id: string }>('/api/documents', { projectId: project.id, title: 'План ролика', kind: 'video' })

  await page.goto(`/documents/${script.id}`)
  const editor = page.getByRole('textbox', { name: 'Текст документа', exact: true })
  await expect(editor).toBeEditable({ timeout: 15_000 })
  const body = editor.locator(':scope > p').first()
  await body.click({ position: { x: 3, y: 10 } })
  await page.keyboard.insertText('Как записать первый ролик?')
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+End')
  const bold = page.getByRole('button', { name: 'Жирный', exact: true }).first()
  await bold.click()
  await expect(bold).toHaveAttribute('aria-pressed', 'true')
  await expect(body.locator('strong')).toHaveText('Как записать первый ролик?')
  await page.getByText('Сравнить с последними сценариями').click()
  await expect(page.getByText('Предыдущий сценарий', { exact: true }).last()).toBeVisible()
  await expect(page.getByText('Длиннее на 3 слова', { exact: true })).toBeVisible()

  const storyboard = editor.locator('[data-video-section="storyboard"]')
  await expect(storyboard.getByRole('columnheader')).toHaveText(['Кадр', 'Что в кадре', 'На монтаже'])
  await storyboard.getByRole('button', { name: 'Добавить строку' }).click()
  await expect(storyboard.locator('tbody tr')).toHaveCount(2)
  await storyboard.locator('tbody tr').last().locator('td p').nth(1).click()
  await page.keyboard.insertText('На экране открывается редактор')
  await expect(storyboard.getByRole('cell', { name: 'На экране открывается редактор' })).toBeVisible()

  await storyboard.locator('tbody tr').last().locator('td p').nth(2).click()
  await page.keyboard.insertText('Плавное приближение и подсветка заголовка')
  const props = editor.locator('[data-video-section="props"]')
  await expect(props.getByRole('columnheader')).toHaveText(['Реквизит', 'Готово'])
  await props.getByRole('button', { name: 'Добавить строку' }).click()
  await props.locator('tbody tr').last().locator('[data-prop-cell] p').click()
  await page.keyboard.insertText('Кружка ведущего')
  await props.getByRole('checkbox', { name: 'Готово' }).last().check()
  await expect(props.getByRole('checkbox', { name: 'Готово' }).last()).toBeChecked()
  await body.click({ position: { x: 3, y: 10 } })
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('Новый текст сценария')
  await expect(body).toHaveText('Новый текст сценария')
  await expect(page.getByText('Длиннее на 2 слова', { exact: true })).toBeVisible()
  await expect(storyboard.getByRole('cell', { name: 'На экране открывается редактор' })).toBeVisible()
  await expect(props.getByRole('checkbox', { name: 'Готово' }).last()).toBeChecked()

  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('/цитата')
  await expect(page.getByRole('button', { name: 'Цитата', exact: true })).toBeVisible()
  await page.keyboard.press('Enter')
  await editor.evaluate((element) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/html', '<p><em>Текст для</em> <strong>диктора</strong></p>')
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  await expect(editor.locator('blockquote em')).toHaveText('Текст для')
  await expect(editor.locator('blockquote strong')).toHaveText('диктора')

  const chooseAttachment = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Прикрепить файл или изображение' }).click()
  const attachment = await chooseAttachment
  await attachment.setFiles({ name: 'notice.txt', mimeType: 'text/plain', buffer: Buffer.from('Файл команды', 'utf8') })
  const fileLink = editor.getByRole('link', { name: 'notice.txt' })
  await expect(fileLink).toBeVisible()
  const fileResponse = await page.request.get((await fileLink.getAttribute('href'))!)
  expect(await fileResponse.text()).toBe('Файл команды')

  await page.getByRole('button', { name: 'Действия с документом' }).click()
  const transfer = page.getByRole('dialog')
  await transfer.getByLabel('Импорт Markdown').setInputFiles({
    name: 'intro.md', mimeType: 'text/markdown', buffer: Buffer.from('## Финал\n\n**Новая строка**.', 'utf8'),
  })
  await transfer.getByRole('button', { name: 'Импортировать' }).click()
  await expect(editor.getByRole('heading', { name: 'Финал' })).toBeVisible()
  await expect(editor.locator('strong').last()).toHaveText('Новая строка')

  await page.getByRole('button', { name: 'Действия с документом' }).click()
  const markdownDownload = page.waitForEvent('download')
  await transfer.getByRole('button', { name: 'Экспорт Markdown' }).click()
  const markdown = await markdownDownload
  expect(markdown.suggestedFilename()).toBe('План ролика.md')
  const markdownText = await readFile((await markdown.path())!, 'utf8')
  expect(markdownText).toContain('**Новая строка**')
  expect(markdownText).toContain('На экране открывается редактор')
  expect(markdownText).toContain('Кружка ведущего')

  const textDownload = page.waitForEvent('download')
  await transfer.getByRole('button', { name: 'Экспорт сценария TXT' }).click()
  const screenplay = await textDownload
  expect(await readFile((await screenplay.path())!, 'utf8')).toContain('Кружка ведущего\tДа')

  const pdfDownload = page.waitForEvent('download')
  await transfer.getByRole('button', { name: 'Экспорт PDF' }).click()
  const pdf = await pdfDownload
  expect(pdf.suggestedFilename()).toBe('План ролика.pdf')
  expect((await readFile((await pdf.path())!)).subarray(0, 5).toString()).toBe('%PDF-')

  await page.setViewportSize({ width: 320, height: 720 })
  await expect(editor).toBeEditable()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await editor.getByText('Новая строка').click()
  await page.keyboard.press('End')
  await page.keyboard.insertText(' с телефона')
  await expect(editor.getByText('Новая строка. с телефона')).toBeVisible()

  await expect(page.locator('.mobile-save')).toHaveText('Синхронизировано')
  await page.reload()
  await expect(storyboard.getByText('Плавное приближение и подсветка заголовка')).toBeVisible()
  await expect(props.getByRole('checkbox', { name: 'Готово' }).last()).toBeChecked()
  await expect(storyboard.getByRole('cell', { name: 'На экране открывается редактор' })).toBeVisible()
  await editor.getByText('Новая строка. с телефона').click()
  await page.keyboard.press('End')

  const probe = ' timingprobe'
  await editor.evaluate((element, expected) => {
    const name = 'dubl-beforeinput-dom'
    performance.clearMeasures(name)
    let started: number | undefined
    let remaining = expected
    const controller = new AbortController()
    const observer = new MutationObserver(() => {
      if (started === undefined) return
      performance.measure(name, { start: started, end: performance.now() })
      started = undefined
      if (--remaining > 0) return
      observer.disconnect()
      controller.abort()
    })
    observer.observe(element, { subtree: true, childList: true, characterData: true })
    element.addEventListener('beforeinput', () => { started = performance.now() }, { signal: controller.signal })
  }, probe.length)
  await page.keyboard.type(probe, { delay: 16 })
  const timings = await page.evaluate(() => performance.getEntriesByName('dubl-beforeinput-dom')
    .map(entry => entry.duration).sort((a, b) => a - b))
  expect(timings).toHaveLength(probe.length)
  const p95 = timings[Math.ceil(timings.length * 0.95) - 1]
  console.log(`Локальный ввод 320px, beforeinput → изменение DOM: p95=${p95.toFixed(1)} мс, n=${timings.length}`)
})
