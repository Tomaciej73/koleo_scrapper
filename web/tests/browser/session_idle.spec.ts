import User from '#models/user'
import env from '#start/env'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

test.group('Session inactivity dialog', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())

  test('warns, renews only after confirmation, and logs out after the countdown', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const previousIdle = env.get('SESSION_IDLE_TIMEOUT_SECONDS')
    const previousWarning = env.get('SESSION_IDLE_WARNING_SECONDS')
    env.set('SESSION_IDLE_TIMEOUT_SECONDS', '2')
    env.set('SESSION_IDLE_WARNING_SECONDS', '3')
    try {
      const user = await User.create({
        email: 'idle-browser@example.test',
        password: 'Qa-Test-2026!',
        emailVerifiedAt: DateTime.utc(),
      })
      await browserContext.loginAs(user)
      await browserContext.setSession({ authVersion: user.authVersion })
      const page = await visit('/dashboard')
      await page.getByRole('button', { name: 'Włącz dźwięk ostrzeżeń o sesji' }).click()
      const dialog = page.locator('#session-idle-dialog')
      await dialog.waitFor({ state: 'visible', timeout: 8000 })
      assert.include(await dialog.innerText(), 'Sesja wkrótce wygaśnie')
      await dialog.getByRole('button', { name: 'Kontynuuj' }).click()
      await dialog.waitFor({ state: 'hidden', timeout: 3000 })
      await dialog.waitFor({ state: 'visible', timeout: 8000 })
      await page.waitForURL('**/login', { timeout: 8000 })
      assert.notInclude(await page.locator('body').innerText(), 'Sesja wkrótce wygaśnie')
    } finally {
      env.set('SESSION_IDLE_TIMEOUT_SECONDS', String(previousIdle))
      env.set('SESSION_IDLE_WARNING_SECONDS', String(previousWarning))
    }
  })

  test('logs out immediately when the warning is declined', async ({ browserContext, visit }) => {
    const previousIdle = env.get('SESSION_IDLE_TIMEOUT_SECONDS')
    const previousWarning = env.get('SESSION_IDLE_WARNING_SECONDS')
    env.set('SESSION_IDLE_TIMEOUT_SECONDS', '2')
    env.set('SESSION_IDLE_WARNING_SECONDS', '5')
    try {
      const user = await User.create({
        email: 'idle-decline@example.test',
        password: 'Qa-Test-2026!',
        emailVerifiedAt: DateTime.utc(),
      })
      await browserContext.loginAs(user)
      await browserContext.setSession({ authVersion: user.authVersion })
      const page = await visit('/dashboard')
      const dialog = page.locator('#session-idle-dialog')
      await dialog.waitFor({ state: 'visible', timeout: 8000 })
      await dialog.getByRole('button', { name: 'Wyloguj teraz' }).click()
      await page.waitForURL('**/login', { timeout: 3000 })
    } finally {
      env.set('SESSION_IDLE_TIMEOUT_SECONDS', String(previousIdle))
      env.set('SESSION_IDLE_WARNING_SECONDS', String(previousWarning))
    }
  })
})
