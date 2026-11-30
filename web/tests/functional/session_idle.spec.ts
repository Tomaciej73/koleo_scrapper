import User from '#models/user'
import { SESSION_LAST_USER_ACTIVITY_KEY } from '#services/session_idle_service'
import env from '#start/env'
import testUtils from '@adonisjs/core/services/test_utils'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

test.group('Session inactivity', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())

  test('status and background requests do not extend user activity', async ({ client, assert }) => {
    const user = await User.create({
      email: 'idle-status@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const lastActivityAt = Date.now() - 60_000
    const session = {
      authVersion: user.authVersion,
      [SESSION_LAST_USER_ACTIVITY_KEY]: lastActivityAt,
    }
    const status = await client.get('/session/status').withSession(session).loginAs(user)
    status.assertStatus(200)
    assert.equal(status.body().lastActivityAt, lastActivityAt)

    const sessions = await client.get('/account/sessions').withSession(session).loginAs(user)
    sessions.assertStatus(200)
    const nextStatus = await client.get('/session/status').withSession(session).loginAs(user)
    assert.equal(nextStatus.body().lastActivityAt, lastActivityAt)
  })

  test('explicit activity renews the deadline', async ({ client, assert }) => {
    const user = await User.create({
      email: 'idle-renew@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const lastActivityAt = Date.now() - env.get('SESSION_IDLE_TIMEOUT_SECONDS') * 1000
    const activity = await client
      .post('/session/activity')
      .withCsrfToken()
      .withSession({
        authVersion: user.authVersion,
        [SESSION_LAST_USER_ACTIVITY_KEY]: lastActivityAt,
      })
      .loginAs(user)
    activity.assertStatus(200)
    assert.isAbove(activity.body().lastActivityAt, lastActivityAt)
    assert.equal(
      activity.body().expiresAt - activity.body().warningAt,
      env.get('SESSION_IDLE_WARNING_SECONDS') * 1000
    )
  })

  test('rejects a session after the warning window even when a background request arrives', async ({
    client,
    assert,
  }) => {
    const user = await User.create({
      email: 'idle-expired@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const expiredAt =
      Date.now() -
      (env.get('SESSION_IDLE_TIMEOUT_SECONDS') + env.get('SESSION_IDLE_WARNING_SECONDS')) * 1000 -
      1000
    const response = await client
      .get('/session/status')
      .redirects(0)
      .withSession({ authVersion: user.authVersion, [SESSION_LAST_USER_ACTIVITY_KEY]: expiredAt })
      .loginAs(user)
    response.assertStatus(302)
    assert.equal(response.header('location'), '/login')
  })
})
