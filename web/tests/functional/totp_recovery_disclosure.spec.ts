import User from '#models/user'
import TotpRecoveryDisclosureService from '#services/totp_recovery_disclosure_service'
import TotpService, { totpAt } from '#services/totp_service'
import env from '#start/env'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

test.group('TOTP recovery code disclosure', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())

  test('allows one copy per login and removes the codes after the second logout', async ({
    assert,
  }) => {
    const user = await User.create({
      email: 'recovery-disclosure@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const totp = new TotpService()
    const disclosure = new TotpRecoveryDisclosureService()
    const secret = totp.generateSecret()
    const currentCode = totpAt(
      secret,
      Math.floor(Date.now() / (env.get('LOGIN_TOTP_PERIOD_SECONDS') * 1000)),
      env.get('LOGIN_TOTP_DIGITS')
    )
    const firstSession = 'first-session'
    const codes = await totp.enable(user, secret, currentCode, firstSession)
    assert.isNotNull(codes)
    const initial = await disclosure.available(user.id, firstSession)
    assert.deepEqual(initial?.codes, codes)
    assert.isNull(await disclosure.available(user.id, 'different-session'))

    assert.isTrue(await disclosure.copied(user.id, firstSession))
    assert.isNull(await disclosure.available(user.id, firstSession))
    assert.isFalse(await disclosure.copied(user.id, firstSession))

    await disclosure.onLogout(user.id, firstSession)
    const secondSession = 'second-session'
    await disclosure.onLogin(user.id, secondSession)
    const restored = await disclosure.available(user.id, secondSession)
    assert.equal(restored?.stage, 1)
    assert.deepEqual(restored?.codes, codes)
    assert.isTrue(await disclosure.copied(user.id, secondSession))
    assert.isNull(await disclosure.available(user.id, secondSession))
    assert.isFalse(await disclosure.copied(user.id, secondSession))
    await disclosure.onLogout(user.id, secondSession)
    assert.isNull(await disclosure.available(user.id, secondSession))

    await db
      .table('totp_recovery_disclosures')
      .insert(disclosure.record(user.id, codes!, 'third-session'))
    await disclosure.onLogout(user.id, 'third-session')
    await disclosure.onLogin(user.id, 'fourth-session')
    assert.isNotNull(await disclosure.available(user.id, 'fourth-session'))
    await disclosure.onLogout(user.id, 'fourth-session')
    assert.isNull(await disclosure.available(user.id, 'fourth-session'))
  })
})
