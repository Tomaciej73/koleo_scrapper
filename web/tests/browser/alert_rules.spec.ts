import User from '#models/user'
import PriceWatch from '#models/price_watch'
import AlertOutboxService from '#services/alert_outbox_service'
import testUtils from '@adonisjs/core/services/test_utils'
import mail from '@adonisjs/mail/services/main'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

test.group('Alert rule controls', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('opens delivery history and changes a rule on a narrow screen', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const user = await User.create({
      email: 'mobile-alerts@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const watch = await PriceWatch.create({
      userId: user.id,
      provider: 'demo',
      origin: 'Wrocław Główny',
      originStationId: 1,
      destination: 'Olsztyn Główny',
      destinationStationId: 4,
      travelDate: DateTime.now().plus({ days: 2 }),
      departureTime: '14:54',
      notificationChannel: 'email',
      notificationDestination: user.email,
      notificationRule: 'all_changes',
      status: 'active',
    })
    const outbox = new AlertOutboxService()
    await outbox.enqueuePriceAlert(watch, 10_000, 9_000, 'browser-history')
    await outbox.processPending(user.id)
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })
    const page = await visit('/favorites')
    await page.setViewportSize({ width: 320, height: 700 })
    await page.locator('.delivery-history > summary').click()
    assert.isTrue(await page.getByText('Wiadomość przyjęła bramka pocztowa.').isVisible())
    const horizontalOverflow = await page.evaluate(() => {
      const browser = globalThis as unknown as {
        document: { documentElement: { scrollWidth: number } }
        innerWidth: number
      }
      return browser.document.documentElement.scrollWidth > browser.innerWidth
    })
    assert.isFalse(horizontalOverflow)

    await page.locator('.watch-settings > summary').click()
    await page
      .locator('.watch-settings select[name="notificationRule"]')
      .selectOption('availability')
    await page.locator('.watch-settings input[name="targetPrice"]').fill('0')
    await Promise.all([
      page.waitForEvent('load'),
      page.locator('.watch-settings button[type="submit"]').click(),
    ])
    await watch.refresh()
    assert.equal(watch.notificationRule, 'availability')
    assert.isTrue(await page.getByText('bilet znów dostępny', { exact: true }).isVisible())
  })
})
