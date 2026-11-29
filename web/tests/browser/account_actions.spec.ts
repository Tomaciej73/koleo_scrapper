import User from '#models/user'
import testUtils from '@adonisjs/core/services/test_utils'
import mail from '@adonisjs/mail/services/main'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

test.group('Account actions', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('navigates security pages and changes the password in the browser', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const user = await User.create({
      email: 'security-navigation@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })
    const page = await visit('/account')

    await page.getByRole('link', { name: 'Weryfikacja dwuetapowa' }).click()
    assert.include(page.url(), '/account/security/2fa')
    assert.isTrue(
      await page.getByRole('heading', { name: 'Uwierzytelnianie dwuskładnikowe' }).isVisible()
    )

    await page.getByRole('link', { name: 'Sesje i historia' }).click()
    assert.include(page.url(), '/account/security/sessions')
    assert.isNull(await page.locator('#account-session-history').getAttribute('open'))
    await page.locator('#account-session-history > summary').click()
    assert.isNotNull(await page.locator('#account-session-history').getAttribute('open'))

    await page.getByRole('link', { name: 'Hasło', exact: true }).click()
    assert.include(page.url(), '/account/security/password')
    await page.locator('input[name="currentPassword"]').fill('Qa-Test-2026!')
    await page.locator('input[name="password"]').fill('New-Qa-Test-2026!')
    await page.locator('input[name="passwordConfirmation"]').fill('New-Qa-Test-2026!')
    await Promise.all([
      page.waitForURL('**/login'),
      page.getByRole('button', { name: 'Zmień hasło' }).click(),
    ])
    const verifiedUser = await User.verifyCredentials(user.email, 'New-Qa-Test-2026!')
    assert.equal(verifiedUser.id, user.id)
  })

  test('separates profile and account deletion actions into their own pages', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const user = await User.create({
      email: 'account-actions@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })

    const page = await visit('/account')
    const emailInput = page.locator('#change-email input[name="email"]')
    const deletePassword = page.locator('#delete-account input[name="password"]')
    assert.isFalse(await emailInput.isVisible())
    assert.equal(await deletePassword.count(), 0)

    await page.locator('#change-email > summary').click()
    assert.isTrue(await emailInput.isVisible())
    assert.equal(await deletePassword.count(), 0)

    await page.getByRole('link', { name: 'Dane i konto' }).click()
    assert.include(page.url(), '/account/data')
    await page.locator('#delete-account > summary').click()
    assert.isTrue(await deletePassword.isVisible())
    assert.equal(await emailInput.count(), 0)
  })

  test('keeps the email action open after an incorrect password', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const user = await User.create({
      email: 'email-action-error@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })

    const page = await visit('/account')
    await page.locator('#change-email > summary').click()
    await page.locator('#change-email input[name="email"]').fill('updated@example.test')
    await page.locator('#change-email input[name="currentPassword"]').fill('wrong-password')
    await Promise.all([
      page.waitForEvent('load'),
      page.locator('#change-email button[type="submit"]').click(),
    ])

    assert.isTrue((await page.locator('#change-email').getAttribute('open')) !== null)
    assert.isTrue(await page.locator('#change-email input[name="email"]').isVisible())
    assert.isFalse(await page.locator('#delete-account input[name="password"]').isVisible())
  })

  test('keeps the email action open after invalid form data', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const user = await User.create({
      email: 'email-action-validation@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })

    const page = await visit('/account')
    await page.locator('#change-email > summary').click()
    await page.locator('#change-email input[name="email"]').fill('')
    await page.locator('#change-email input[name="currentPassword"]').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForEvent('load'),
      page.locator('#change-email button[type="submit"]').click(),
    ])

    assert.isTrue((await page.locator('#change-email').getAttribute('open')) !== null)
    assert.isTrue(await page.locator('#change-email input[name="email"]').isVisible())
  })

  test('keeps the delete action open without deleting the account after an incorrect password', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const user = await User.create({
      email: 'delete-action-error@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })

    const page = await visit('/account/data')
    await page.locator('#delete-account > summary').click()
    await page.locator('#delete-account input[name="password"]').fill('wrong-password')
    await page.locator('#delete-account input[name="confirmation"]').fill('USUŃ')
    page.once('dialog', (dialog) => dialog.accept())
    await Promise.all([
      page.waitForEvent('load'),
      page.locator('#delete-account button[type="submit"]').click(),
    ])

    assert.isTrue((await page.locator('#delete-account').getAttribute('open')) !== null)
    assert.isTrue(await page.locator('#delete-account input[name="password"]').isVisible())
    assert.isNotNull(await User.find(user.id))
  })
})
