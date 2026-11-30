import User from '#models/user'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

test.group('Application navigation', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())

  test('wraps every navigation link without its own scrollbar', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const user = await User.create({
      email: 'navigation@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })
    const page = await visit('/dashboard')

    for (const viewport of [
      { width: 240, height: 320 },
      { width: 320, height: 480 },
      { width: 390, height: 844 },
      { width: 768, height: 480 },
      { width: 1280, height: 360 },
    ]) {
      await page.setViewportSize(viewport)
      const layout = await page.evaluate(() => {
        type Bounds = { left: number; right: number }
        type Link = { getBoundingClientRect(): Bounds }
        type Navigation = Link & {
          scrollWidth: number
          clientWidth: number
          scrollHeight: number
          clientHeight: number
          querySelectorAll(selector: string): ArrayLike<Link>
        }
        const browser = globalThis as unknown as {
          document: {
            documentElement: { scrollWidth: number }
            querySelector(selector: string): Navigation | null
          }
          innerWidth: number
        }
        const nav = browser.document.querySelector('.subnav')!
        const bounds = nav.getBoundingClientRect()
        const links = Array.from(nav.querySelectorAll('.subnav__item'))
        return {
          horizontalScroll: nav.scrollWidth - nav.clientWidth,
          verticalScroll: nav.scrollHeight - nav.clientHeight,
          pageOverflow: browser.document.documentElement.scrollWidth - browser.innerWidth,
          linksInside: links.every((link) => {
            const linkBounds = link.getBoundingClientRect()
            return linkBounds.left >= bounds.left - 1 && linkBounds.right <= bounds.right + 1
          }),
          linkCount: links.length,
        }
      })
      assert.isAtMost(layout.horizontalScroll, 1)
      assert.isAtMost(layout.verticalScroll, 1)
      assert.isAtMost(layout.pageOverflow, 1)
      assert.isTrue(layout.linksInside)
      assert.equal(layout.linkCount, 3)
    }

    await page.setViewportSize({ width: 240, height: 320 })
    await page.locator('.subnav__item').nth(1).click()
    assert.include(page.url(), '/favorites')
  })
})
