import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

const password = 'Valid local test passphrase!';
const lane = (page: Page, name: string) => page.getByRole('navigation', { name: 'Этапы работы' }).getByRole('button', { name, exact: true });
const nextIdea = 'Далее · в сценарий';
const nextScript = 'Далее · на отсмотр';

async function register(page: Page, name: string, email: string) {
  await page.getByLabel('Имя', { exact: true }).fill(name);
  await page.getByLabel('Электронная почта', { exact: true }).fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Создать аккаунт', exact: true }).click();
}

test('идея проходит все этапы ролика с совместным отсмотром, доской и заметками', async ({ page, browser }, testInfo) => {
  const guestEmail = `${randomUUID()}@test.example`;
  const savedOnLeave = 'Редактура, сделанная непосредственно перед выходом.';
  const latestIdea = 'Уточнённая идея, сохранённая перед переходом к сценарию.';
  await page.goto('/');
  await page.getByRole('button', { name: 'Зарегистрироваться', exact: true }).click();
  await register(page, 'Автор Дубля', `${randomUUID()}@test.example`);
  await page.getByRole('button', { name: 'Создать пространство', exact: true }).click();
  const setup = page.getByRole('dialog', { name: 'Новое пространство' });
  await setup.getByLabel('Название', { exact: true }).fill('Комната авторов');
  await setup.getByRole('button', { name: 'Создать', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Комната авторов' })).toBeVisible();

  await lane(page, 'Новая идея').click();
  const newIdea = page.getByRole('dialog', { name: 'Новая идея' });
  await expect(newIdea.locator('input,textarea,select')).toHaveCount(2);
  await newIdea.getByLabel('Название', { exact: true }).fill('Заметка о съёмке');
  await newIdea.getByRole('button', { name: 'Создать идею', exact: true }).click();
  const ideaRow = page.getByRole('main').getByRole('button', { name: /Заметка о съёмке/ });
  await ideaRow.click();
  await expect(page.getByRole('heading', { name: 'Карточка идеи' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Описание', exact: true }).fill(savedOnLeave);
  await lane(page, 'Сценарии').click();
  const session = await page.request.get('/api/session').then((response) => response.json());
  const workspaceId = session.workspaces[0].id as string;
  await expect.poll(async () => {
    const workspace = await page.request.get(`/api/workspaces/${workspaceId}`).then((response) => response.json());
    return workspace.ideas[0].description;
  }).toBe(savedOnLeave);
  await lane(page, 'Идеи').click();
  await ideaRow.click();
  await expect(page.getByRole('textbox', { name: 'Описание', exact: true })).toHaveValue(savedOnLeave);
  await page.getByLabel('Название', { exact: true }).fill('Сценарий из идеи');
  await page.getByRole('textbox', { name: 'Описание', exact: true }).fill(latestIdea);
  await page.getByRole('button', { name: nextIdea, exact: true }).click();
  await expect(page.getByLabel('Название документа')).toHaveValue('Сценарий из идеи');
  const path = new URL(page.url()).pathname;
  expect(path).toMatch(/^\/documents\/[0-9a-f-]+$/);
  const editor = page.locator('.tiptap[contenteditable=true]');
  await expect(editor).toContainText(latestIdea);
  await expect(editor.locator('[data-video-section=storyboard]')).toBeVisible();
  await expect(editor.locator('[data-video-section=props]')).toBeVisible();
  await expect(page.getByRole('button', { name: nextScript, exact: true })).toBeEnabled();
  await page.screenshot({ path: testInfo.outputPath('desktop-script.png') });
  await page.getByRole('button', { name: 'Скрыть боковую панель' }).click();
  await expect(page.locator('.desktop-sidebar')).toBeHidden();
  await page.getByRole('button', { name: 'Показать боковую панель' }).click();
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog', { name: 'Быстрый поиск' });
  await search.getByLabel('Поиск по пространству').fill('Сценарий из идеи');
  await expect(search.getByRole('link', { name: /Сценарий из идеи/ })).toHaveAttribute('href', path);
  await page.keyboard.press('Escape');
  await expect(search).toBeHidden();
  await expect(editor).toContainText(latestIdea);

  await page.getByRole('button', { name: 'История версий', exact: true }).click();
  const history = page.getByRole('complementary', { name: 'История версий' });
  await history.getByLabel('Название версии').fill('Перед отсмотром');
  await history.getByRole('button', { name: 'Сохранить версию' }).click();
  await history.getByRole('button', { name: 'Просмотреть версию «Перед отсмотром»' }).click();
  const preview = page.getByRole('dialog', { name: 'Перед отсмотром' });
  await expect(preview.getByLabel('Текст сохранённой версии')).toContainText(latestIdea);
  await preview.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await history.getByRole('button', { name: 'Закрыть панель' }).click();

  await page.getByRole('button', { name: 'Пригласить', exact: true }).click();
  const invite = page.getByRole('dialog', { name: 'Пригласить участника' });
  await invite.getByLabel('Электронная почта').fill(guestEmail);
  await invite.getByRole('button', { name: 'Создать ссылку' }).click();
  const invitation = invite.getByLabel('Ссылка-приглашение');
  await expect(invitation).toBeVisible();
  const url = await invitation.inputValue();
  await invite.getByRole('button', { name: 'Закрыть', exact: true }).click();

  const guestContext = await browser.newContext({ viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  try {
    const guest = await guestContext.newPage();
    await guest.goto(url);
    await register(guest, 'Второй автор', guestEmail);
    await guest.getByRole('button', { name: 'Принять приглашение' }).click();
    await expect(guest.getByRole('heading', { name: 'Комната авторов' })).toBeVisible();
    await guest.goto(new URL(path, url).href);
    await expect(guest.locator('.tiptap[contenteditable=true]')).toBeVisible();

    const title = page.getByLabel('Название документа');
    await title.fill('Сценарий для отсмотра');
    await title.press('Tab');
    const sendToReview = page.getByRole('button', { name: nextScript, exact: true });
    await expect(sendToReview).toBeEnabled();
    await sendToReview.click();
    await expect(page.getByRole('heading', { name: 'Отсмотр', exact: true })).toBeVisible();
    const reviewRow = page.getByRole('main').getByRole('link', { name: /Сценарий для отсмотра/ });
    await expect(reviewRow).toHaveAttribute('href', path);
    await expect(guest.locator('.tiptap[contenteditable=true]')).toBeVisible();
    await expect(guest.getByLabel('Этап ролика', { exact: true })).toHaveValue('review');
    await guest.getByRole('button', { name: 'Открыть навигацию' }).click();
    const drawer = guest.getByRole('dialog', { name: 'Навигация' });
    await expect(drawer).toBeVisible();
    await guest.screenshot({ path: testInfo.outputPath('mobile-navigation.png') });
    await drawer.getByRole('button', { name: 'Отсмотр', exact: true }).click();
    await expect(drawer).not.toBeVisible();
    await guest.getByRole('main').getByRole('link', { name: /Сценарий для отсмотра/ }).click();
    await expect(guest.locator('.tiptap[contenteditable=true]')).toContainText(latestIdea);
    await expect(guest.locator('[data-video-section=storyboard]')).toBeVisible();
    await expect(guest.locator('[data-video-section=props]')).toBeVisible();
    expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await guest.screenshot({ path: testInfo.outputPath('mobile-review.png') });

    await reviewRow.click();
    await expect(page.locator('.tiptap[contenteditable=true]')).toBeVisible();
    await editor.locator(':scope > p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(' Правка при отсмотре');
    await expect(guest.locator('.tiptap')).toContainText('Правка при отсмотре');
    for (const [action, heading] of [['Далее · на съёмку', 'Съёмка'], ['Далее · на монтаж', 'Монтаж'], ['Завершить ролик', 'Завершённые']]) {
      await page.getByRole('button', { name: action, exact: true }).click();
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      await reviewRow.click();
      await expect(editor).toContainText(latestIdea);
      expect(new URL(page.url()).pathname).toBe(path);
    }
    await expect(guest.getByLabel('Этап ролика', { exact: true })).toHaveValue('completed');
    await page.locator('.video-notes summary').click();
    await page.locator('.video-notes').getByRole('button', { name: 'Добавить заметку' }).click();
    const note = page.getByRole('dialog', { name: 'Новая заметка' });
    await note.getByLabel('Название', { exact: true }).fill('Что исправить в звуке');
    await note.getByRole('button', { name: 'Создать', exact: true }).click();
    await expect(page.getByLabel('Название документа')).toHaveValue('Что исправить в звуке');
    await editor.locator('p').first().click();
    await page.keyboard.insertText('Приглушить музыку');
    await expect(page.getByTitle('Синхронизировано')).toBeVisible();
    await page.reload();
    await expect(editor).toContainText('Приглушить музыку');
    await page.locator('.note-parent').click();
    await expect(editor).toContainText('Правка при отсмотре');
    await lane(page, 'Идеи').click();
    await expect(page.getByRole('heading', {name: 'Идеи', exact: true})).toBeVisible();
    await expect(ideaRow).toHaveCount(0);
    await expect(page.getByText('Показать идеи со сценарием')).toHaveCount(0);
    await page.getByRole('button', { name: 'Доска роликов', exact: true }).click();
    await expect(page.locator('.production-board article')).toHaveCount(1);
    const board = page.locator('.production-board');
    await board.locator('article').dragTo(board.locator('[data-stage=editing]'));
    await expect(board.locator('[data-stage=editing] article')).toHaveCount(1);
    await page.getByRole('button', { name: 'Таблица', exact: true }).click();
    await page.locator('.production-table select').selectOption('review');
    await expect(page.locator('.production-table select')).toHaveValue('review');
    await expect(guest.getByLabel('Этап ролика', { exact: true })).toHaveValue('review');
    await page.getByRole('button', { name: 'Заметки', exact: true }).click();
    await expect(page.getByRole('main').getByRole('link', { name: /Что исправить в звуке/ })).toBeVisible();
  } finally {
    await guestContext.close();
  }
});
