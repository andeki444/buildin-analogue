import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'

const originalPassword = 'Четыре лампы освещают площадку'
const updatedPassword = 'Тихий зал готов к записи звука'
const uniqueEmail = () => `auth-${randomUUID()}@test.example`

test('password change rotates sessions and revokes an open editor on a second device', async ({ page, browser, baseURL }) => {
  const origin = baseURL ?? 'http://localhost:3000'
  const headers = { Origin: origin }
  const email = uniqueEmail()
  const register = await page.request.post('/api/auth/register', { headers, data: { name: 'Автор', email, password: originalPassword } })
  expect(register.status()).toBe(201)
  const { id: workspaceId } = await page.request.post('/api/workspaces', { headers, data: { name: 'Проверка входа' } }).then(response => response.json())
  const { id: projectId } = await page.request.post('/api/projects', { headers, data: { workspaceId, name: 'Проба' } }).then(response => response.json())
  const { id: documentId } = await page.request.post('/api/documents', { headers, data: { projectId, title: 'Ролик', kind: 'video' } }).then(response => response.json())
  const path = `/documents/${documentId}`
  const second = await browser.newContext({ baseURL: origin })
  try {
    const login = await second.request.post('/api/auth/login', { headers, data: { email, password: originalPassword } })
    expect(login.status()).toBe(200)
    const secondPage = await second.newPage()
    await secondPage.goto(path)
    await expect(secondPage.getByTitle('Синхронизировано')).toBeVisible()
    await expect(secondPage.locator('.tiptap[contenteditable=true]')).toBeVisible()

    const listed = await page.request.get('/api/auth/sessions').then(response => response.json())
    expect(listed).toHaveLength(2)
    expect(listed[0]).toMatchObject({ current: true })
    expect(Object.keys(listed[0]).sort()).toEqual(['createdAt', 'current', 'expiresAt'])
    const crossOrigin = await page.request.post('/api/auth/password', {
      headers: { Origin: 'https://other.example' }, data: { currentPassword: originalPassword, newPassword: updatedPassword },
    })
    expect(crossOrigin.status()).toBe(403)
    const same = await page.request.post('/api/auth/password', { headers, data: { currentPassword: originalPassword, newPassword: originalPassword } })
    expect(same.status()).toBe(400)

    const previous = (await page.context().cookies()).find(cookie => cookie.name.endsWith('dubl_session'))
    expect(previous?.httpOnly).toBe(true)
    expect(previous?.sameSite).toBe('Lax')
    await page.goto('/')
    await page.getByRole('button', { name: 'Настройки', exact: true }).click()
    const form = page.getByRole('region', { name: 'Смена пароля' })
    const current = form.getByLabel('Текущий пароль', { exact: true })
    const next = form.getByLabel('Новый пароль', { exact: true })
    const confirmation = form.getByLabel('Повторите новый пароль', { exact: true })
    const submit = form.getByRole('button', { name: 'Изменить пароль', exact: true })
    await expect(current).toHaveAttribute('autocomplete', 'current-password')
    await expect(next).toHaveAttribute('autocomplete', 'new-password')
    await current.fill('Ошибочный текущий пароль')
    await next.fill(updatedPassword)
    await confirmation.fill(updatedPassword)
    await submit.click()
    await expect(form.getByRole('alert')).toHaveText('Текущий пароль неверный')
    await current.fill(originalPassword)
    await submit.click()
    await expect(form.getByRole('status')).toHaveText('Пароль изменён. Прежние сеансы завершены.')
    await expect(current).toHaveValue('')
    await expect(secondPage.locator('.tiptap')).toHaveCount(0)

    const fresh = (await page.context().cookies()).find(cookie => cookie.name.endsWith('dubl_session'))
    expect(fresh?.value).toBeTruthy()
    expect(fresh?.value).not.toBe(previous?.value)
    expect((await page.request.get(`/api${path}`)).status()).toBe(200)
    expect((await second.request.get(`/api${path}`)).status()).toBe(401)
    expect((await second.request.get('/api/session').then(response => response.json())).user).toBeNull()
    expect((await second.request.post('/api/auth/password', { headers, data: { currentPassword: updatedPassword, newPassword: originalPassword } })).status()).toBe(401)
    expect((await second.request.post('/api/auth/login', { headers, data: { email, password: originalPassword } })).status()).toBe(401)
    expect((await second.request.post('/api/auth/login', { headers, data: { email, password: updatedPassword } })).status()).toBe(200)
    expect((await second.request.get(`/api${path}`)).status()).toBe(200)
    await page.reload()
    await page.getByRole('button', { name: 'Настройки', exact: true }).click()
    await page.getByRole('button', { name: 'Завершить другие сеансы' }).click()
    await expect(page.getByText('Другие сеансы завершены.', { exact: true })).toBeVisible()
    expect((await second.request.get(`/api${path}`)).status()).toBe(401)
    expect((await page.request.get(`/api${path}`)).status()).toBe(200)
  } finally {
    await second.close()
  }
})

test('server rejects weak passwords and caps repeated login attempts', async ({ request, baseURL }) => {
  const headers = { Origin: baseURL ?? 'http://localhost:3000' }
  const email = uniqueEmail()
  for (const [password, error] of [['На 14 символов', 'минимум 15'], ['123451234512345', 'легко угадать'], ['123456789012345', 'легко угадать']]) {
    const rejected = await request.post('/api/auth/register', { headers, data: { name: 'Первый', email, password } })
    expect(rejected.status()).toBe(400)
    expect((await rejected.json()).error).toContain(error)
  }

  const attempts = { headers, data: { email, password: originalPassword } }
  for (let index = 0; index < 12; index += 1) {
    const rejected = await request.post('/api/auth/login', attempts)
    expect(rejected.status()).toBe(401)
    expect((await rejected.json()).error).toBe('Проверьте адрес и пароль')
  }
  const blocked = await request.post('/api/auth/login', attempts)
  expect(blocked.status()).toBe(429)
  expect(Number(blocked.headers()['retry-after'])).toBeGreaterThan(0)
})
