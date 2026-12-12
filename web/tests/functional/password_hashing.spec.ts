import { passwordScrypt } from '#config/hash'
import User from '#models/user'
import { Scrypt } from '@adonisjs/core/hash/drivers/scrypt'
import { PhcFormatter } from '@adonisjs/core/hash/phc_formatter'
import hash from '@adonisjs/core/services/hash'
import testUtils from '@adonisjs/core/services/test_utils'
import limiter from '@adonisjs/limiter/services/main'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'
import { randomBytes } from 'node:crypto'

const password = randomBytes(24).toString('hex')

async function account(parallelization?: number) {
  const user = await User.create({
    email: 'password-upgrade@example.test',
    password,
    emailVerifiedAt: DateTime.utc(),
  })
  if (parallelization !== undefined) {
    const stored = await new Scrypt({ ...passwordScrypt, parallelization }).make(password)
    await db.from('users').where('id', user.id).update({ password: stored })
    await user.refresh()
  }
  return user
}

test.group('Password hashing', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => limiter.clear(['memory']))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('uses the stronger profile only for passwords', async ({ assert }) => {
    const user = await account()
    const formatter = new PhcFormatter()
    const params = formatter.deserialize(user.password).params!
    assert.isAtLeast(Number(params.p), 5)
    assert.equal(params.p, passwordScrypt.parallelization)
    assert.isFalse(hash.needsReHash(user.password))
    const code = await hash.use('verification').make(randomBytes(4).toString('hex'))
    assert.equal(formatter.deserialize(code).params!.p, 1)
  })

  test('upgrades a valid password once without changing the session version', async ({
    client,
    assert,
  }) => {
    const user = await account(1)
    const original = user.password
    const version = user.authVersion
    assert.isTrue(hash.needsReHash(original))
    const login = await client
      .post('/login')
      .redirects(0)
      .withCsrfToken()
      .form({ email: user.email, password })
    login.assertHeader('location', '/dashboard')
    await user.refresh()
    assert.notEqual(user.password, original)
    assert.isFalse(hash.needsReHash(user.password))
    assert.equal(user.authVersion, version)
    const verified = await User.verifyCredentials(user.email, password)
    assert.equal(verified.password, user.password)
    assert.isFalse(verified.$isDirty)
  })

  test('keeps the previous hash after an invalid password', async ({ assert }) => {
    const user = await account(1)
    const stored = user.password
    assert.isFalse(await user.verifyPassword(randomBytes(24).toString('hex')))
    await user.refresh()
    assert.equal(user.password, stored)
  })

  test('does not replace a password changed during verification', async ({ assert }) => {
    const stale = await account(1)
    const replacement = await hash.make(randomBytes(24).toString('hex'))
    await db.from('users').where('id', stale.id).update({ password: replacement })
    assert.isFalse(await stale.verifyPassword(password))
    await stale.refresh()
    assert.equal(stale.password, replacement)
  })

  test('rejects a stale security version even when the old hash is unchanged', async ({
    assert,
  }) => {
    const stale = await account(1)
    const stored = stale.password
    await db.from('users').where('id', stale.id).increment('auth_version', 1)
    assert.isFalse(await stale.verifyPassword(password))
    await stale.refresh()
    assert.equal(stale.password, stored)
  })

  test('never downgrades a stronger password', async ({ assert }) => {
    const user = await account(passwordScrypt.parallelization + 1)
    const stored = user.password
    assert.isTrue(await user.verifyPassword(password))
    await user.refresh()
    assert.equal(user.password, stored)
  })
})
