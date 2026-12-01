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
