import User from '#models/user'
import TotpService, { totpAt } from '#services/totp_service'
import env from '#start/env'
import testUtils from '@adonisjs/core/services/test_utils'
import mail from '@adonisjs/mail/services/main'
import limiter from '@adonisjs/limiter/services/main'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

test.group('New-device login security', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => limiter.clear(['memory']))
  group.each.setup(() => {
    mail.fake()
    env.set('NEW_DEVICE_CHALLENGE_ENABLED', 'true')
    return () => {
      env.set('NEW_DEVICE_CHALLENGE_ENABLED', 'false')
      mail.restore()
    }
  })

  test('requires an email code before creating a session and lets the alert revoke it', async ({
    visit,
    assert,
  }) => {
    const fakeMailer = mail.fake()
    const user = await User.create({
      email: 'new-device@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const page = await visit('/login')
    await page.locator('input[name="email"]').fill(user.email)
    await page.locator('input[name="password"]').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForURL('**/login/confirm'),
      page.locator('button[type="submit"]').first().click(),
    ])
    assert.include(page.url(), '/login/confirm')
    const messages = fakeMailer.messages.sent()
    assert.lengthOf(messages, 1)
    const code = String(messages[0].nodeMailerMessage.text).match(/\b\d{6}\b/)?.[0]
    assert.match(code ?? '', /^\d{6}$/)
    await page.locator('input[name="code"]').fill('99999999')
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Potwierdź i zaloguj się' }).click(),
    ])
    assert.include(page.url(), '/login/confirm')
    await page.locator('input[name="code"]').fill(code!)
    await Promise.all([
      page.waitForURL('**/dashboard'),
      page.getByRole('button', { name: 'Potwierdź i zaloguj się' }).click(),
    ])
    assert.lengthOf(fakeMailer.messages.sent(), 2)
    const alertText = String(fakeMailer.messages.sent()[1].nodeMailerMessage.text)
    assert.include(alertText, 'Adres IP:')
    assert.include(alertText, 'Przybliżona lokalizacja IP:')
    assert.include(alertText, 'GeoLite Data created by MaxMind')
    const revokeUrl = new URL(
      alertText.match(/Jeśli to nie Ty, otwórz (https?:\/\/\S+)/)?.[1] ?? ''
    )
    assert.equal(revokeUrl.search, '')
    assert.match(revokeUrl.hash, /^#token=[a-f0-9]{64}$/)
    const revokePage = await page.goto(`${revokeUrl.pathname}${revokeUrl.hash}`)
    assert.equal(revokePage?.headers()['referrer-policy'], 'no-referrer')
    assert.equal(revokePage?.headers()['cache-control'], 'no-store')
    await page.waitForURL('**/login-alert/revoke')
    const revokeText = await page.locator('body').innerText()
    assert.include(revokeText, 'To nie Twoje logowanie?')
    assert.notInclude(revokeText, '@svg(')
    assert.notInclude(revokeText, '@link(')
    assert.equal(await page.getByRole('link', { name: 'Zresetuj hasło' }).count(), 1)
    await Promise.all([
      page.waitForURL('**/login'),
      page.getByRole('button', { name: 'Unieważnij tę sesję' }).click(),
    ])
    await page.goto('/dashboard')
    assert.include(page.url(), '/login')
  })

  test('does not email a code again for the same trusted browser', async ({ visit, assert }) => {
    const fakeMailer = mail.fake()
    const user = await User.create({
      email: 'trusted-browser@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const page = await visit('/login')
    await page.locator('input[name="email"]').fill(user.email)
    await page.locator('input[name="password"]').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForURL('**/login/confirm'),
      page.locator('button[type="submit"]').first().click(),
    ])
    const code = String(fakeMailer.messages.sent()[0].nodeMailerMessage.text).match(
      /\b\d{6}\b/
    )?.[0]
    await page.locator('input[name="code"]').fill(code!)
    await Promise.all([
      page.waitForURL('**/dashboard'),
      page.getByRole('button', { name: 'Potwierdź i zaloguj się' }).click(),
    ])
    assert.lengthOf(fakeMailer.messages.sent(), 2)
    await Promise.all([
      page.waitForURL('**/login'),
      page.locator('header').getByRole('button', { name: 'Wyloguj', exact: true }).click(),
    ])
    await page.locator('input[name="email"]').fill(user.email)
    await page.locator('input[name="password"]').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForURL('**/dashboard'),
      page.locator('button[type="submit"]').first().click(),
    ])
    assert.lengthOf(fakeMailer.messages.sent(), 2)
  })

  test('revokes the reported session from a different browser', async ({ visit, assert }) => {
    const fakeMailer = mail.fake()
    const user = await User.create({
      email: 'remote-revoke@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const page = await visit('/login')
    await page.locator('input[name="email"]').fill(user.email)
    await page.locator('input[name="password"]').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForURL('**/login/confirm'),
      page.locator('button[type="submit"]').first().click(),
    ])
    const code = String(fakeMailer.messages.sent()[0].nodeMailerMessage.text).match(
      /\b\d{6}\b/
    )?.[0]
    await page.locator('input[name="code"]').fill(code!)
    await Promise.all([
      page.waitForURL('**/dashboard'),
      page.getByRole('button', { name: 'Potwierdź i zaloguj się' }).click(),
    ])
    const text = String(fakeMailer.messages.sent()[1].nodeMailerMessage.text)
    const revokeUrl = new URL(text.match(/Jeśli to nie Ty, otwórz (https?:\/\/\S+)/)?.[1] ?? '')
    const browser = page.context().browser()!
    const otherContext = await browser.newContext()
    try {
      const otherPage = await otherContext.newPage()
      const legacyUrl = new URL(revokeUrl.pathname, page.url())
      legacyUrl.search = revokeUrl.hash.slice(1)
      await otherPage.goto(legacyUrl.toString())
      await otherPage.waitForURL('**/login-alert/revoke')
      const [submission] = await Promise.all([
        otherPage.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            new URL(response.url()).pathname === revokeUrl.pathname
        ),
        otherPage.getByRole('button', { name: 'Unieważnij tę sesję' }).click(),
      ])
      assert.equal(submission.status(), 302)
      await otherPage.waitForURL('**/login')
      await page.waitForURL('**/login')
      assert.notInclude(await page.locator('body').innerText(), 'Wyszukiwanie połączeń')
    } finally {
      await otherContext.close()
    }
  })

  test('updates the session list after another browser logs in and out without reloading', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const fakeMailer = mail.fake()
    const user = await User.create({
      email: 'two-sessions@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })
    const desktop = await visit('/account/security/sessions')
    const before = await desktop.locator('#account-sessions .session-item').count()
    assert.isAtLeast(before, 1)
    await desktop.locator('#account-session-history > summary').click()

    const secondContext = await desktop.context().browser()!.newContext({
      userAgent: 'Koleo Watch test phone browser',
    })
    try {
      const phone = await secondContext.newPage()
      await phone.goto(new URL('/login', desktop.url()).toString())
      await phone.locator('input[name="email"]').fill(user.email)
      await phone.locator('input[name="password"]').fill('Qa-Test-2026!')
      await Promise.all([
        phone.waitForURL('**/login/confirm'),
        phone.locator('button[type="submit"]').first().click(),
      ])
      const code = String(fakeMailer.messages.sent()[0].nodeMailerMessage.text).match(
        /\b\d{6}\b/
      )?.[0]
      assert.match(code ?? '', /^\d{6}$/)
      await phone.locator('input[name="code"]').fill(code!)
      await Promise.all([
        phone.waitForURL('**/dashboard'),
        phone.getByRole('button', { name: 'Potwierdź i zaloguj się' }).click(),
      ])
      await desktop
        .locator('#account-sessions .session-item')
        .filter({
          hasText: 'test phone browser',
        })
        .waitFor({ state: 'visible' })
      assert.equal(await desktop.locator('#account-sessions .session-item').count(), before + 1)
      assert.equal(await desktop.getByText('Ta sesja').count(), 1)
      assert.include(
        await desktop.locator('#account-sessions .session-list').innerText(),
        'test phone browser'
      )

      await Promise.all([
        phone.waitForURL('**/login'),
        phone.locator('header').getByRole('button', { name: 'Wyloguj', exact: true }).click(),
      ])
      await desktop
        .locator('#account-sessions .session-item')
        .filter({
          hasText: 'test phone browser',
        })
        .waitFor({ state: 'detached' })
      assert.equal(await desktop.locator('#account-sessions .session-item').count(), before)
      await desktop
        .locator('#account-session-history .session-item')
        .filter({
          hasText: 'test phone browser',
        })
        .waitFor({ state: 'visible' })
      assert.include(
        await desktop.locator('#account-session-history').innerText(),
        'test phone browser'
      )
      assert.include(await desktop.locator('#account-session-history').innerText(), 'Wylogowano')
      assert.notInclude(
        await desktop.locator('#account-session-history').innerText(),
        'brak danych'
      )
    } finally {
      await secondContext.close()
    }
  })

  test('does not reveal a private page when going back after logout', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const user = await User.create({
      email: 'logout-back@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })
    const page = await visit('/account/security/sessions')
    const privateResponse = await page.goto('/account/security/sessions')
    assert.include(privateResponse?.headers()['cache-control'] ?? '', 'no-store')
    assert.include(await page.locator('body').innerText(), 'Aktywne sesje')
    await Promise.all([
      page.waitForURL('**/login'),
      page.locator('header').getByRole('button', { name: 'Wyloguj', exact: true }).click(),
    ])
    await page.goBack()
    await page.waitForURL('**/login')
    assert.notInclude(await page.locator('body').innerText(), 'Aktywne sesje')
  })

  test('rejects a pending code after all sessions are invalidated', async ({ visit, assert }) => {
    const fakeMailer = mail.fake()
    const user = await User.create({
      email: 'stale-challenge@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const page = await visit('/login')
    await page.locator('input[name="email"]').fill(user.email)
    await page.locator('input[name="password"]').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForURL('**/login/confirm'),
      page.locator('button[type="submit"]').first().click(),
    ])
    const code = String(fakeMailer.messages.sent()[0].nodeMailerMessage.text).match(
      /\b\d{6}\b/
    )?.[0]
    user.authVersion += 1
    await user.save()
    await page.locator('input[name="code"]').fill(code!)
    await Promise.all([
      page.waitForURL('**/login'),
      page.getByRole('button', { name: 'Potwierdź i zaloguj się' }).click(),
    ])
    assert.lengthOf(fakeMailer.messages.sent(), 1)
  })

  test('requires TOTP and consumes a recovery code exactly once', async ({ visit, assert }) => {
    const fakeMailer = mail.fake()
    const user = await User.create({
      email: 'totp@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const totp = new TotpService()
    const secret = totp.generateSecret()
    const counter = Math.floor(Date.now() / (env.get('LOGIN_TOTP_PERIOD_SECONDS') * 1000))
    const codes = await totp.enable(
      user,
      secret,
      totpAt(secret, counter, env.get('LOGIN_TOTP_DIGITS')),
      'test-totp-session'
    )
    assert.isArray(codes)
    const page = await visit('/login')
    await page.locator('input[name="email"]').fill(user.email)
    await page.locator('input[name="password"]').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForURL('**/login/confirm'),
      page.locator('button[type="submit"]').first().click(),
    ])
    assert.lengthOf(fakeMailer.messages.sent(), 0)
    await page.locator('input[name="code"]').fill(codes![0])
    await Promise.all([
      page.waitForURL('**/dashboard'),
      page.getByRole('button', { name: 'Potwierdź i zaloguj się' }).click(),
    ])
    assert.isFalse(await totp.consumeRecovery(user, codes![0]))
  })

  test('accepts a fresh TOTP code once and rejects replay', async ({ visit, assert }) => {
    const user = await User.create({
      email: 'totp-replay@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const totp = new TotpService()
    const secret = totp.generateSecret()
    const counter = Math.floor(Date.now() / (env.get('LOGIN_TOTP_PERIOD_SECONDS') * 1000))
    await totp.enable(
      user,
      secret,
      totpAt(secret, counter - 1, env.get('LOGIN_TOTP_DIGITS')),
      'test-totp-replay-session'
    )
    const code = totpAt(secret, counter, env.get('LOGIN_TOTP_DIGITS'))
    const page = await visit('/login')
    await page.locator('input[name="email"]').fill(user.email)
    await page.locator('input[name="password"]').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForURL('**/login/confirm'),
      page.locator('button[type="submit"]').first().click(),
    ])
    await page.locator('input[name="code"]').fill(code)
    await Promise.all([
      page.waitForURL('**/dashboard'),
      page.getByRole('button', { name: 'Potwierdź i zaloguj się' }).click(),
    ])
    await Promise.all([
      page.waitForURL('**/login'),
      page.getByRole('button', { name: 'Wyloguj', exact: true }).click(),
    ])
    await page.locator('input[name="email"]').fill(user.email)
    await page.locator('input[name="password"]').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForURL('**/login/confirm'),
      page.locator('button[type="submit"]').first().click(),
    ])
    await page.locator('input[name="code"]').fill(code)
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Potwierdź i zaloguj się' }).click(),
    ])
    assert.include(page.url(), '/login/confirm')
  })

  test('enables and disables TOTP in account settings with password and recovery code', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const fakeMailer = mail.fake()
    const user = await User.create({
      email: 'totp-settings@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })
    const page = await visit('/account/security/2fa')
    assert.equal(await page.locator('#totp-setup-secret').count(), 0)
    await page.getByText('Wygeneruj klucz konfiguracji').click()
    await page.locator('#totpManualPassword').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Potwierdź i pokaż klucz' }).click(),
    ])
    const secret = await page.locator('#totp-setup-secret').innerText()
    assert.match(secret, /^[A-Z2-7]{32}$/)
    assert.include(
      String(fakeMailer.messages.sent()[0].nodeMailerMessage.text),
      'Rozpoczęto konfigurację'
    )
    const counter = Math.floor(Date.now() / (env.get('LOGIN_TOTP_PERIOD_SECONDS') * 1000))
    await page
      .locator('#totpConfirmCode')
      .fill(totpAt(secret, counter, env.get('LOGIN_TOTP_DIGITS')))
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Włącz TOTP' }).click(),
    ])
    await user.refresh()
    assert.isString(user.totpSecret)
    assert.notInclude(user.totpSecret!, secret)
    assert.include(
      String(fakeMailer.messages.sent()[1].nodeMailerMessage.text),
      'Włączono uwierzytelnianie'
    )
    const recoveryText = await page.locator('#totp-recovery-codes').inputValue()
    const firstRecovery = recoveryText.split(/\s+/)[0]
    assert.match(firstRecovery, /^[a-f0-9]{24}$/)
    await page.reload()
    assert.equal(await page.locator('#totp-recovery-codes').count(), 1)
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    let copyResponseStatus: number | null = null
    let copyResponseLocation = ''
    page.on('response', (result) => {
      if (result.url().includes('/account/totp/recovery/copied')) {
        copyResponseStatus = result.status()
        copyResponseLocation = result.headers().location ?? ''
      }
    })
    await page.getByRole('button', { name: 'Skopiuj kody' }).click()
    await page.getByRole('alertdialog').waitFor()
    assert.equal(copyResponseStatus, 200, copyResponseLocation)
    assert.include(await page.getByRole('alertdialog').innerText(), 'Kody skopiowane')
    assert.equal(await page.locator('#totp-recovery-codes').inputValue(), '')
    await page.reload()
    assert.equal(await page.locator('#totp-recovery-codes').count(), 0)
    await page.getByText('Wyłącz uwierzytelnianie dwuskładnikowe').click()
    await page.locator('#account-totp input[name="currentPassword"]').fill('Qa-Test-2026!')
    await page.locator('#account-totp input[name="code"]').fill(firstRecovery)
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Wyłącz TOTP' }).click(),
    ])
    await user.refresh()
    assert.isNull(user.totpSecret)
    assert.include(
      String(fakeMailer.messages.sent()[2].nodeMailerMessage.text),
      'Wyłączono uwierzytelnianie'
    )
  })

  test('reveals a QR code only after a valid password and never prints the provisioning URL', async ({
    browserContext,
    visit,
    assert,
  }) => {
    const fakeMailer = mail.fake()
    const user = await User.create({
      email: 'totp-qr@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    await browserContext.loginAs(user)
    await browserContext.setSession({ authVersion: user.authVersion })
    const page = await visit('/account/security/2fa')
    await page.getByText('Wygeneruj kod QR').click()
    await page.locator('#totpQrPassword').fill('wrong-password')
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Potwierdź i pokaż kod QR' }).click(),
    ])
    assert.equal(await page.locator('#totp-setup-qr').count(), 0)
    await page.getByText('Wygeneruj kod QR').click()
    await page.locator('#totpQrPassword').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Potwierdź i pokaż kod QR' }).click(),
    ])
    const qrSrc = await page.locator('#totp-setup-qr').getAttribute('src')
    assert.match(qrSrc ?? '', /^data:image\/png;base64,/)
    assert.equal(await page.locator('#totp-setup-secret').count(), 0)
    assert.notInclude(await page.locator('body').innerText(), 'otpauth://')
    await page.getByText('Wygeneruj klucz konfiguracji').click()
    await page.locator('#totpManualPassword').fill('wrong-password')
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Potwierdź i pokaż klucz' }).click(),
    ])
    assert.equal(await page.locator('#totp-setup-secret').count(), 0)
    assert.equal(await page.locator('#totp-setup-qr').count(), 1)
    await page.getByText('Wygeneruj klucz konfiguracji').click()
    await page.locator('#totpManualPassword').fill('Qa-Test-2026!')
    await Promise.all([
      page.waitForEvent('load'),
      page.getByRole('button', { name: 'Potwierdź i pokaż klucz' }).click(),
    ])
    assert.match(await page.locator('#totp-setup-secret').innerText(), /^[A-Z2-7]{32}$/)
    assert.equal(await page.locator('#totp-setup-qr').count(), 0)
    assert.lengthOf(fakeMailer.messages.sent(), 2)
    assert.include(
      String(fakeMailer.messages.sent()[1].nodeMailerMessage.text),
      'Ponownie wygenerowano'
    )
  })
})
