import User from '#models/user'
import testUtils from '@adonisjs/core/services/test_utils'
import mail from '@adonisjs/mail/services/main'
import limiter from '@adonisjs/limiter/services/main'
import { test } from '@japa/runner'

test.group('Public pages', () => {
  test('keeps the landing page within a phone viewport', async ({ visit, assert }) => {
    const page = await visit('/')
    await page.setViewportSize({ width: 390, height: 844 })

    const overflow = Number(
      await page.evaluate(
        'document.documentElement.scrollWidth - document.documentElement.clientWidth'
      )
    )
    assert.isAtMost(overflow, 1)
  })

  test('opens the service status page without horizontal overflow on a phone', async ({
    visit,
    assert,
  }) => {
    const page = await visit('/')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('link', { name: 'Stan usług' }).click()
    assert.include(page.url(), '/status')

    const overflow = Number(
      await page.evaluate(
        'document.documentElement.scrollWidth - document.documentElement.clientWidth'
      )
    )
    assert.isAtMost(overflow, 1)
  })

  test('requires the basic account fields before submission', async ({ visit, assert }) => {
    for (const path of ['/signup', '/login']) {
      const page = await visit(path)
      await page.locator('button[type="submit"]').first().click()
      assert.isAbove(await page.locator('input:invalid').count(), 0)
      assert.include(page.url(), path)
    }
  })
})

test.group('Signup from the browser', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => limiter.clear(['memory']))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('verifies the emailed code before creating the account', async ({ visit, assert }) => {
    const mailer = mail.fake()
    const email = 'browser-signup@example.test'
    const page = await visit('/signup')
    await page.getByRole('textbox', { name: 'Adres e-mail' }).fill(email)
    await Promise.all([
      page.waitForURL('**/signup/confirm'),
      page.getByRole('button', { name: 'Wyślij kod' }).click(),
    ])
    assert.isNull(await User.findBy('email', email))
    const code = String(mailer.messages.sent()[0].nodeMailerMessage.text).match(/\b\d{6}\b/)?.[0]
    assert.match(code ?? '', /^\d{6}$/)
    for (const [index, digit] of Array.from(code!).entries()) {
      await page.locator(`[data-code-index="${index}"]`).fill(digit)
    }
    await page.getByLabel('Imię i nazwisko').fill('Rejestracja testowa')
    await page.getByLabel('Hasło', { exact: true }).fill('Qa-Test-2026!')
    await page.getByLabel('Powtórz hasło').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForURL('**/dashboard'),
      page.getByRole('button', { name: 'Załóż konto' }).click(),
    ])
    const user = await User.findByOrFail('email', email)
    assert.isNotNull(user.emailVerifiedAt)
  })
})
