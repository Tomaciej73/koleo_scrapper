import User from '#models/user'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

test.group('Watch popover', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())

  test('opens only from its controls and fits above or below the trigger', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const user = await User.create({
      email: 'watch-popover@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })
    const page = await visit('/dashboard')
    await page.setViewportSize({ width: 390, height: 480 })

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

    const details = page.locator('.watch-details').first()
    const trigger = details.locator('summary')
    const popover = details.locator('.watch-popover')
    await trigger.waitFor()

    await page.locator('.connection-price').first().click()
    assert.isFalse(await details.evaluate((element) => element.hasAttribute('open')))
    await page.evaluate(() => {
      const browser = globalThis as unknown as {
        document: { querySelector(selector: string): { getBoundingClientRect(): { top: number } } }
        scrollBy(x: number, y: number): void
      }
      const top = browser.document
        .querySelector('.watch-details summary')
        .getBoundingClientRect().top
      browser.scrollBy(0, top - 80)
    })
    await trigger.click()
    await page.waitForFunction(() => {
      const browser = globalThis as unknown as {
        document: { querySelector(selector: string): { dataset: { placement?: string } } }
      }
      return browser.document.querySelector('.watch-details').dataset.placement === 'below'
    })
    let triggerBox = (await trigger.boundingBox())!
    let popoverBox = (await popover.boundingBox())!
    assert.isAtLeast(popoverBox.y, triggerBox.y + triggerBox.height)
    assert.isAtMost(popoverBox.y + popoverBox.height, 480)

    await details.locator('.watch-form__field small').first().click()
    assert.isFalse(
      await page.evaluate(() => {
        const browser = globalThis as unknown as {
          document: {
            activeElement: unknown
            querySelector(selector: string): unknown
          }
        }
        return (
          browser.document.activeElement ===
          browser.document.querySelector('.watch-details select[name=notificationRule]')
        )
      })
    )

    await page.locator('.connection-price').first().click()
    assert.isFalse(await details.evaluate((element) => element.hasAttribute('open')))
    await trigger.focus()
    await trigger.press('Enter')
    assert.isTrue(await details.evaluate((element) => element.hasAttribute('open')))
    await page.keyboard.press('Escape')
    assert.isFalse(await details.evaluate((element) => element.hasAttribute('open')))

    await page.setViewportSize({ width: 320, height: 320 })
    await page.evaluate(() => {
      const browser = globalThis as unknown as {
        document: { querySelector(selector: string): { getBoundingClientRect(): { top: number } } }
        innerHeight: number
        scrollBy(x: number, y: number): void
      }
      const top = browser.document
        .querySelector('.watch-details summary')
        .getBoundingClientRect().top
      browser.scrollBy(0, top - (browser.innerHeight - 70))
    })
    await trigger.click()
    await page.waitForFunction(() => {
      const browser = globalThis as unknown as {
        document: { querySelector(selector: string): { dataset: { placement?: string } } }
      }
      return browser.document.querySelector('.watch-details').dataset.placement === 'above'
    })
    triggerBox = (await trigger.boundingBox())!
    popoverBox = (await popover.boundingBox())!
    assert.isAtMost(popoverBox.y + popoverBox.height, triggerBox.y)
    assert.isAtLeast(popoverBox.y, 0)
    assert.isAtMost(popoverBox.y + popoverBox.height, 320)
    await page.setViewportSize({ width: 240, height: 320 })
    popoverBox = (await popover.boundingBox())!
    assert.isAtLeast(popoverBox.x, 0)
    assert.isAtMost(popoverBox.x + popoverBox.width, 240)
    const horizontalLayout = await page.evaluate(() => {
      const browser = globalThis as unknown as {
        document: {
          documentElement: { scrollWidth: number }
          querySelectorAll(selector: string): ArrayLike<{
            className: string
            tagName: string
            getBoundingClientRect(): { right: number }
          }>
        }
        innerWidth: number
      }
      return {
        overflow: browser.document.documentElement.scrollWidth - browser.innerWidth,
        offenders: Array.from(browser.document.querySelectorAll('*'))
          .filter((element) => element.getBoundingClientRect().right > browser.innerWidth + 1)
          .slice(0, 10)
          .map((element) => ({
            tag: element.tagName,
            className: element.className,
            right: element.getBoundingClientRect().right,
          })),
      }
    })
    assert.isAtMost(horizontalLayout.overflow, 1, JSON.stringify(horizontalLayout.offenders))
  })
})
