import User from '#models/user'
import SmsGatewayService from '#services/sms_gateway_service'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

test.group('Phone settings', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())

  test('shows the phone entry only after choosing to change a verified number', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const user = await User.create({
      email: 'phone-settings@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
      phoneNumber: '+48500600700',
      phoneVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })

    const page = await visit('/account')
    const phoneInput = page.locator('#smsPhoneNumber')
    const removePassword = page.locator('#removePhonePassword')
    assert.isFalse(await phoneInput.isVisible())
    assert.isFalse(await removePassword.isVisible())

    await page.locator('#change-phone > summary').click()
    assert.isTrue(await phoneInput.isVisible())
    assert.isFalse(await removePassword.isVisible())

    await page.locator('#remove-phone > summary').click()
    assert.isTrue(await removePassword.isVisible())
    assert.include(
      (await page.locator('#remove-phone > summary').getAttribute('class')) ?? '',
      'btn--danger-outline'
    )
    assert.include(
      (await page.locator('#remove-phone button[type="submit"]').getAttribute('class')) ?? '',
      'btn--danger'
    )
  })

  test('shows the phone entry immediately when no number is verified or pending', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const user = await User.create({
      email: 'phone-new@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })

    const page = await visit('/account')
    assert.isTrue(await page.locator('#smsPhoneNumber').isVisible())
    assert.equal(await page.locator('#change-phone').count(), 0)
    assert.equal(await page.locator('#remove-phone').count(), 0)
  })

  test('shows only code entry until the user chooses to resend or the code expires', async ({
    assert,
    browserContext,
    visit,
  }) => {
    const user = await User.create({
      email: 'phone-pending@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })

    const sentTo: string[] = []
    const send = SmsGatewayService.prototype.send
    SmsGatewayService.prototype.send = async (recipient) => {
      sentTo.push(recipient)
    }

    try {
      const page = await visit('/account')
      const phone = page.locator('#smsPhoneNumber')
      const password = page.locator('#smsCurrentPassword')
      const code = page.locator('#smsVerificationCode')
      const request = page.getByRole('button', { name: 'Wyślij kod SMS', exact: true })
      await phone.fill('+48500600700')
      await password.fill('Qa-Test-2026!')
      await request.click()
      await code.waitFor({ state: 'visible' })
      assert.deepEqual(sentTo, ['+48500600700'])
      await user.refresh()
      assert.isNull(user.phoneNumber)
      assert.isFalse(await phone.isVisible())
      assert.isFalse(await password.isVisible())
      assert.isFalse(await request.isVisible())

      await page.getByText('Ponów SMS lub zmień numer', { exact: true }).click()
      await phone.fill('+48500600700')
      await password.fill('nieprawidlowe-haslo')
      await request.click()
      await page.getByText('Aktualne hasło jest nieprawidłowe.', { exact: true }).waitFor()
      assert.isTrue(await phone.isVisible())
      assert.lengthOf(sentTo, 1)

      await db
        .from('phone_verifications')
        .where('user_id', user.id)
        .update({ expires_at: DateTime.utc().minus({ seconds: 1 }).toSQL() })
      await page.reload()
      assert.isFalse(await code.isVisible())
      assert.isTrue(await request.isVisible())
    } finally {
      SmsGatewayService.prototype.send = send
    }
  })
})
