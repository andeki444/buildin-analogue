import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'

const password = 'Test-local-password-2026'
const uniqueEmail = () => `${randomUUID()}@test.example`
const editor = (page: Page) => page.locator('.tiptap[contenteditable=true]')
const bodyText = (page: Page) => editor(page).locator('p').first()
const documentText = (page: Page) => editor(page).evaluate(element => {
  const copy = element.cloneNode(true) as HTMLElement
  copy.querySelectorAll('.collaboration-carets__caret').forEach(caret => caret.remove())
  return copy.textContent
})

async function api<T>(request: APIRequestContext, origin: string, method: string, path: string, data?: unknown) {
  const response = await request.fetch(`/api${path}`, { method, data, headers: { Origin: origin } })
  expect(response.ok(), `${method} ${path} ${response.status()} ${await response.text()}`).toBeTruthy()
  return await response.json() as T
}

test('registration, team invitation, simultaneous typing, offline outbox, reload and access revocation', async ({ browser, baseURL }) => {
  const origin = baseURL ?? 'http://localhost:3000'
  const first = await browser.newContext({ baseURL: origin })
  const second = await browser.newContext({ baseURL: origin })
  const owner = await first.newPage()
  const guest = await second.newPage()
  try {
    const email = uniqueEmail()
    await owner.goto('/')
    await owner.getByRole('button', { name: /зарегистрироваться|создать аккаунт/i }).click()
    await owner.locator('input[name=name]').fill('Автор сценария')
    await owner.locator('input[type=email]').fill(email)
    await owner.locator('input[type=password]').fill(password)
    await owner.locator('form button[type=submit]').click()
    await expect.poll(async () => (await first.request.get('/api/session').then(response => response.json())).user?.name).toBe('Автор сценария')

    const workspace = await api<{ id: string }>(first.request, origin, 'POST', '/workspaces', { name: 'Мастерская команды' })
    const project = await api<{ id: string }>(first.request, origin, 'POST', '/projects', { workspaceId: workspace.id, name: 'Первый выпуск' })
    const doc = await api<{ id: string }>(first.request, origin, 'POST', '/documents', { projectId: project.id, title: 'Ролик о мосте', kind: 'video' })
    const guestEmail = uniqueEmail()
    const { user: member } = await api<{ user: { id: string } }>(second.request, origin, 'POST', '/auth/register', { name: 'Соавтор', email: guestEmail, password })
    const path = `/documents/${doc.id}`
    expect((await second.request.get(`/api${path}`)).status()).toBe(404)
    const invitation = await api<{ url: string }>(first.request, origin, 'POST', `/workspaces/${workspace.id}/invites`, { email: guestEmail, role: 'editor' })
    const token = new URL(invitation.url).searchParams.get('invite')
    expect(token).toBeTruthy()
    await api(second.request, origin, 'POST', `/invitations/${token}`)

    await Promise.all([owner.goto(path), guest.goto(path)])
    await expect(editor(owner)).toBeVisible()
    await expect(editor(guest)).toBeVisible()
    await Promise.all([editor(owner).press('Control+Home'), editor(guest).press('Control+Home')])
    await Promise.all([owner.keyboard.insertText('Кедровый мост '), guest.keyboard.insertText('Лунный свет ')])
    for (const page of [owner, guest]) {
      await expect.poll(() => documentText(page)).toContain('Кедровый мост')
      await expect.poll(() => documentText(page)).toContain('Лунный свет')
    }
    await expect.poll(async () => (await documentText(owner)) === (await documentText(guest))).toBe(true)
    await expect(guest.getByTitle('Автор сценария')).toBeVisible()
    await guest.bringToFront()
    await bodyText(guest).click()
    await guest.keyboard.press('End')
    await guest.keyboard.press('Shift+ArrowLeft')
    await expect(owner.locator('.collaboration-carets__label').filter({ hasText: 'Соавтор' })).toBeVisible()
    await expect(owner.locator('.ProseMirror-yjs-selection').first()).toBeVisible()

    await first.setOffline(true)
    await owner.bringToFront()
    await bodyText(owner).press('End')
    await owner.keyboard.insertText('Правка без сети')
    await expect.poll(() => documentText(owner)).toContain('Правка без сети')
    expect(await documentText(guest)).not.toContain('Правка без сети')
    await bodyText(guest).press('End')
    await guest.keyboard.insertText('Параллельная правка')
    await first.setOffline(false)
    await expect.poll(() => documentText(guest)).toContain('Правка без сети')
    await expect.poll(() => documentText(owner)).toContain('Параллельная правка')
    await expect(owner.getByTitle('Синхронизировано')).toBeVisible()
    await owner.reload()
    await expect.poll(() => documentText(owner)).toContain('Правка без сети')
    await expect.poll(() => documentText(owner)).toContain('Параллельная правка')

    await api(first.request, origin, 'DELETE', `/workspaces/${workspace.id}/members/${member.id}`)
    await expect(guest.locator('.tiptap')).toHaveCount(0)
    expect((await second.request.get(`/api${path}`)).status()).toBe(404)
    await api(first.request, origin, 'POST', '/auth/logout')
    await owner.goto('/')
    await owner.locator('input[type=email]').fill(email)
    await owner.locator('input[type=password]').fill(password)
    await owner.locator('form button[type=submit]').click()
    await expect.poll(async () => (await first.request.get('/api/session').then(response => response.json())).user?.name).toBe('Автор сценария')
  } finally {
    await first.close()
    await second.close()
  }
})

test('ideas, versions, comments, full-text search and document tree operations persist in PostgreSQL', async ({ request, baseURL }) => {
  const origin = baseURL ?? 'http://localhost:3000'
  await api(request, origin, 'POST', '/auth/register', { name: 'Редактор', email: uniqueEmail(), password })
  const workspace = await api<{ id: string }>(request, origin, 'POST', '/workspaces', { name: 'Монтажная' })
  const first = await api<{ id: string }>(request, origin, 'POST', '/projects', { workspaceId: workspace.id, name: 'Проект А' })
  const second = await api<{ id: string }>(request, origin, 'POST', '/projects', { workspaceId: workspace.id, name: 'Проект Б' })
  const folder = await api<{ id: string }>(request, origin, 'POST', '/folders', { projectId: first.id, name: 'Материалы' })
  const idea = await api<{ id: string }>(request, origin, 'POST', '/ideas', { workspaceId: workspace.id, projectId: first.id, title: 'Идея', description: 'Белоснежные корабли', tags: ['север'] })
  const doc = await api<{ id: string }>(request, origin, 'POST', `/ideas/${idea.id}/convert`)
  const path = `/documents/${doc.id}`
  const duplicate = await api<{ id: string }>(request, origin, 'POST', `${path}/duplicate`)
  expect(duplicate.id).not.toBe(doc.id)
  await api(request, origin, 'PATCH', `/documents/${duplicate.id}`, { folderId: folder.id, beforeId: null })
  await api(request, origin, 'PATCH', `/folders/${folder.id}`, { projectId: second.id, parentId: null, beforeId: null })
  const moved = await api<{ document: { projectId: string; folderId: string } }>(request, origin, 'GET', `/documents/${duplicate.id}`)
  expect(moved.document).toMatchObject({ projectId: second.id, folderId: folder.id })
  await api(request, origin, 'PATCH', path, { trashedAt: new Date().toISOString() })
  expect((await request.get(`/api${path}`)).status()).toBe(404)
  await api(request, origin, 'PATCH', path, { trashedAt: null })
  await api(request, origin, 'POST', `${path}/favorite`, { favorite: true })
  const saved = await api<{ id: string }>(request, origin, 'POST', `${path}/versions`, { label: 'Версия для монтажа' })
  const preview = await api<{ text: string }>(request, origin, 'GET', `${path}/versions/${saved.id}`)
  expect(preview.text).toContain('Белоснежные корабли')
  await api(request, origin, 'POST', `${path}/versions/${saved.id}/restore`)
  const history = await api<{ versions: Array<{ label: string }> }>(request, origin, 'GET', `${path}/versions`)
  expect(history.versions.map(version => version.label)).toContain('До восстановления')
  const comment = await api<{ id: string }>(request, origin, 'POST', `${path}/comments`, { body: 'Добавить реплику' })
  await api(request, origin, 'POST', `${path}/comments`, { body: 'Добавлено', parentId: comment.id })
  await api(request, origin, 'PATCH', `${path}/comments/${comment.id}`, { resolved: true })
  const threads = await api<{ threads: Array<{ body: string; replies: unknown[]; resolvedAt: string }> }>(request, origin, 'GET', `${path}/comments`)
  expect(threads.threads[0].replies).toHaveLength(1)
  expect(threads.threads[0].resolvedAt).toBeTruthy()
  const search = await api<{ documents: Array<{ id: string }> }>(request, origin, 'GET', `/workspaces/${workspace.id}/search?q=${encodeURIComponent('корабль')}`)
  expect(search.documents.map(item => item.id)).toContain(doc.id)

  const previousIdea = await api<{ id: string }>(request, origin, 'POST', '/ideas', {
    workspaceId: workspace.id, projectId: first.id, title: 'Предыдущий выпуск', description: 'Один два три четыре',
  })
  const previous = await api<{ id: string }>(request, origin, 'POST', `/ideas/${previousIdea.id}/convert`)
  const reviewed = await api<{ reviewAt: string }>(request, origin, 'PATCH', `/documents/${previous.id}/review`, { review: true })
  expect(reviewed.reviewAt).toBeTruthy()
  const comparison = await api<{ comparison: Array<{ title: string; words: number }> }>(request, origin, 'GET', path)
  expect(comparison.comparison).toEqual([expect.objectContaining({ title: 'Предыдущий выпуск', words: 4 })])
  const renamed = await request.patch(`/api/documents/${previous.id}`, { headers: { Origin: origin }, data: { title: 'Изменить в отсмотре' } })
  expect(renamed.status()).toBe(200)
  const returned = await api<{ reviewAt: null }>(request, origin, 'PATCH', `/documents/${previous.id}/review`, { review: false })
  expect(returned.reviewAt).toBeNull()
})
