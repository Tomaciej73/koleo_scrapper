import User from '#models/user'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

test.group('Mobile search results', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())

  test('shows journey duration and transfers on a phone without horizontal overflow', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const user = await User.create({
      email: 'mobile-results@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })
    const page = await visit('/dashboard')
    await page.setViewportSize({ width: 393, height: 852 })

    await page.locator('#origin-station').fill('Wroc')
    await page.locator('#origin-stations-list').getByRole('option').first().click()
    await page.locator('#destination-station').fill('Olsz')
    await page.locator('#destination-stations-list').getByRole('option').first().click()
    await page
      .locator('input[name="travelDate"]')
      .fill(DateTime.now().setZone('Europe/Warsaw').plus({ days: 2 }).toISODate()!)
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Szukaj połączeń' }).click(),
    ])

    const cards = page.locator('.connection-card')
    assert.isAtLeast(await cards.count(), 2)
    const directSummary = cards.first().locator('.connection-card__summary')
    const transferSummary = cards.nth(1).locator('.connection-card__summary')
    assert.isTrue(await directSummary.isVisible())
    assert.match(await directSummary.innerText(), /Czas podróży: \d+ godz\. \d+ min/)
    assert.include(await directSummary.innerText(), 'bez przesiadek')
    assert.include(await transferSummary.innerText(), '1 przesiadka')
    assert.isFalse(await cards.first().locator('.connection-card__transfers').isVisible())

    const horizontalOverflow = Number(
      await page.evaluate(
        'document.documentElement.scrollWidth - document.documentElement.clientWidth'
      )
    )
    assert.isAtMost(horizontalOverflow, 1)

    await page.setViewportSize({ width: 1280, height: 800 })
    assert.isFalse(await directSummary.isVisible())
    assert.isTrue(await cards.first().locator('.connection-track').isVisible())
    assert.isTrue(await cards.first().locator('.connection-card__transfers').isVisible())
  })
})
