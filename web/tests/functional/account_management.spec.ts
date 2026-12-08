import PriceObservation from '#models/price_observation'
import PriceWatch from '#models/price_watch'
import PasswordResetToken from '#models/password_reset_token'
import User from '#models/user'
import EmailVerificationService, {
  EMAIL_VERIFICATION_SESSION_KEY,
  EmailVerificationDeliveryError,
} from '#services/email_verification_service'
import NotificationService from '#services/notification_service'
import PasswordResetService from '#services/password_reset_service'
import testUtils from '@adonisjs/core/services/test_utils'
import mail from '@adonisjs/mail/services/main'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

test.group('Account management', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('lists the current session and exports account data without password', async ({
    client,
    assert,
  }) => {
    const user = await User.create({
      fullName: 'Eksport danych',
      email: 'export@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const watch = await PriceWatch.create({
      userId: user.id,
      origin: 'Wrocław Główny',
      destination: 'Olsztyn Główny',
      travelDate: DateTime.utc().plus({ days: 2 }),
      departureTime: '14:54',
      notificationChannel: 'email',
      notificationDestination: user.email,
      status: 'active',
    })
    await PriceObservation.create({
      priceWatchId: watch.id,
      priceCents: 7900,
      observedAt: DateTime.utc(),
    })

    const account = await client
      .get('/account')
      .withSession({ authVersion: user.authVersion })
      .loginAs(user)
    account.assertStatus(200)
    account.assertTextIncludes('Adres e-mail')
    assert.notInclude(account.text(), 'id="account-session-panel"')

    const sessionPage = await client
      .get('/account/security/sessions')
      .withSession({ authVersion: user.authVersion })
      .loginAs(user)
    sessionPage.assertStatus(200)
    sessionPage.assertTextIncludes('Aktywne sesje')
    sessionPage.assertTextIncludes('Ta sesja')
    sessionPage.assertTextIncludes('Historia sesji')

    const twoFactorPage = await client
      .get('/account/security/2fa')
      .withSession({ authVersion: user.authVersion })
      .loginAs(user)
    twoFactorPage.assertStatus(200)
    twoFactorPage.assertTextIncludes('Uwierzytelnianie dwuskładnikowe')
    assert.notInclude(twoFactorPage.text(), 'id="account-session-panel"')

    const sessions = await client
      .get('/account/sessions')
      .withSession({ authVersion: user.authVersion })
      .loginAs(user)
    sessions.assertStatus(200)
    sessions.assertTextIncludes('Aktywne sesje')
    sessions.assertTextIncludes('Historia sesji')
    assert.notInclude(sessions.text(), '@svg(')
    assert.include(sessions.text(), '<svg')

    const exported = await client
      .get('/account/export')
      .withSession({ authVersion: user.authVersion })
      .loginAs(user)
    exported.assertStatus(200)
    exported.assertHeader('content-type', 'application/json; charset=utf-8')
    assert.equal(exported.body().account.email, user.email)
    assert.lengthOf(exported.body().priceWatches, 1)
    assert.lengthOf(exported.body().priceObservations, 1)
    assert.notInclude(exported.text(), user.password)
    assert.notProperty(exported.body().account, 'password')
  })

  test('keeps the old email active until the new address is confirmed', async ({
    client,
    assert,
  }) => {
    const fakeMailer = mail.fake()
    const user = await User.create({
      email: 'old-address@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const previousAuthVersion = user.authVersion
    const watch = await PriceWatch.create({
      userId: user.id,
      origin: 'Wrocław Główny',
      destination: 'Olsztyn Główny',
      travelDate: DateTime.utc().plus({ days: 2 }),
      departureTime: '14:54',
      notificationChannel: 'email',
      notificationDestination: user.email,
      status: 'active',
    })
    await new PasswordResetService().request(user.email)
    assert.lengthOf(await PasswordResetToken.query().where('userId', user.id), 1)
    const response = await client
      .post('/account/email')
      .redirects(0)
      .withSession({ authVersion: user.authVersion })
      .loginAs(user)
      .withCsrfToken()
      .form({ email: 'new-address@example.test', currentPassword: 'Qa-Test-2026!' })

    response.assertStatus(302)
    response.assertHeader('location', '/verify-email')
    await user.refresh()
    assert.equal(user.email, 'old-address@example.test')
    assert.equal(user.pendingEmail, 'new-address@example.test')
    assert.isNotNull(user.emailVerifiedAt)
    assert.equal(user.authVersion, previousAuthVersion)
    const currentResetToken = await PasswordResetToken.query()
      .where('userId', user.id)
      .firstOrFail()
    await new PasswordResetService().request('new-address@example.test')
    const unchangedResetToken = await PasswordResetToken.query()
      .where('userId', user.id)
      .firstOrFail()
    assert.equal(unchangedResetToken.id, currentResetToken.id)

    const sentMessages = fakeMailer.messages.sent()
    assert.lengthOf(sentMessages, 2)
    sentMessages[0].assertTo('new-address@example.test')
    sentMessages[1].assertTo('old-address@example.test')
    assert.include(String(sentMessages[1].nodeMailerMessage.text), 'Adres IP:')
    assert.include(String(sentMessages[1].nodeMailerMessage.text), 'Przybliżona lokalizacja IP:')
    assert.include(
      String(sentMessages[1].nodeMailerMessage.text),
      'GeoLite Data created by MaxMind'
    )
    const code = String(sentMessages[0].nodeMailerMessage.text).match(/\b\d{6}\b/)?.[0]
    assert.match(code ?? '', /^\d{6}$/)

    const reservedAddress = await client.post('/signup').redirects(0).withCsrfToken().form({
      email: 'new-address@example.test',
    })
    reservedAddress.assertStatus(302)
    reservedAddress.assertHeader('location', '/signup/confirm')
    assert.isNull(await User.findBy('email', 'new-address@example.test'))

    const unauthenticatedCode = await client
      .post('/verify-email')
      .redirects(0)
      .withSession({ [EMAIL_VERIFICATION_SESSION_KEY]: user.id })
      .withCsrfToken()
      .form({ code })
    unauthenticatedCode.assertStatus(302)
    unauthenticatedCode.assertHeader('location', '/login')
    await user.refresh()
    assert.equal(user.pendingEmail, 'new-address@example.test')

    const resume = await client.post('/login').redirects(0).withCsrfToken().form({
      email: 'old-address@example.test',
      password: 'Qa-Test-2026!',
    })
    resume.assertStatus(302)
    resume.assertHeader('location', '/verify-email')
    resume.assertSession(EMAIL_VERIFICATION_SESSION_KEY, user.id)

    const verificationPage = await client
      .get('/verify-email')
      .withSession({ authVersion: user.authVersion, [EMAIL_VERIFICATION_SESSION_KEY]: user.id })
      .loginAs(user)
    verificationPage.assertStatus(200)
    verificationPage.assertTextIncludes('potwierdzić nowy adres')

    const verification = await client
      .post('/verify-email')
      .redirects(0)
      .withSession({ authVersion: user.authVersion, [EMAIL_VERIFICATION_SESSION_KEY]: user.id })
      .loginAs(user)
      .withCsrfToken()
      .form({ code })
    verification.assertStatus(302)
    verification.assertHeader('location', '/dashboard')

    await user.refresh()
    await watch.refresh()
    assert.equal(user.email, 'new-address@example.test')
    assert.isNull(user.pendingEmail)
    assert.equal(user.authVersion, previousAuthVersion + 1)
    assert.equal(watch.notificationDestination, user.email)
    assert.lengthOf(await PasswordResetToken.query().where('userId', user.id), 0)

    await new PasswordResetService().request('old-address@example.test')
    assert.lengthOf(await PasswordResetToken.query().where('userId', user.id), 0)
    await new PasswordResetService().request('new-address@example.test')
    assert.lengthOf(await PasswordResetToken.query().where('userId', user.id), 1)
  })

  test('keeps the newest email challenge when an earlier delivery fails', async ({ assert }) => {
    const fakeMailer = mail.fake()
    const user = await User.create({
      email: 'current@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const firstEmail = 'first-change@example.test'
    const secondEmail = 'second-change@example.test'
    const firstSent = Promise.withResolvers<string>()
    const finishFirstDelivery = Promise.withResolvers<void>()
    const originalSend = NotificationService.prototype.sendEmailVerification
    NotificationService.prototype.sendEmailVerification = async function (to, code, ...args) {
      if (to === firstEmail) {
        firstSent.resolve(code)
        await finishFirstDelivery.promise
        return { delivered: false, reason: 'Przerwana wysyłka testowa.' }
      }
      return originalSend.call(this, to, code, ...args)
    }

    const service = new EmailVerificationService()
    const first = service.issueCode(user, { pendingEmail: firstEmail })
    const reportedFailure = assert.rejects(() => first, EmailVerificationDeliveryError)
    try {
      const firstCode = await Promise.race([
        firstSent.promise,
        first.then(() => {
          throw new Error('Nie rozpoczęto pierwszej wysyłki testowej')
        }),
      ])
      const firstSnapshot = await User.findOrFail(user.id)
      assert.equal(firstSnapshot.pendingEmail, firstEmail)
      const second = await service.issueCode(firstSnapshot, { pendingEmail: secondEmail })
      assert.equal(second.status, 'sent')
      const secondSnapshot = await User.findOrFail(user.id)
      assert.equal(secondSnapshot.pendingEmail, secondEmail)
      assert.equal(await service.verifyCode(firstSnapshot, firstCode), 'expired')
      const stale = await service.issueCode(firstSnapshot)
      assert.equal(stale.status, 'stale')

      finishFirstDelivery.resolve()
      await reportedFailure
      await user.refresh()
      assert.equal(user.emailVerificationCodeHash, secondSnapshot.emailVerificationCodeHash)
      const message = fakeMailer.messages.sent()[0]
      message.assertTo(secondEmail)
      const secondCode = String(message.nodeMailerMessage.text).match(/\b\d{6}\b/)![0]
      assert.equal(await service.verifyCode(user, secondCode), 'email_changed')
      assert.equal(user.email, secondEmail)
      assert.equal(await service.verifyCode(secondSnapshot, secondCode), 'expired')
    } finally {
      finishFirstDelivery.resolve()
      NotificationService.prototype.sendEmailVerification = originalSend
      await reportedFailure
    }
  })

  test('lets another account request an address whose previous challenge has expired', async ({
    assert,
  }) => {
    const fakeMailer = mail.fake()
    const pendingEmail = 'expired-change@example.test'
    const previous = await User.create({
      email: 'previous-requester@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
      pendingEmail,
      emailVerificationExpiresAt: DateTime.now().minus({ minutes: 1 }),
    })
    const requester = await User.create({
      email: 'new-requester@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const service = new EmailVerificationService()
    const challenge = await service.issueCode(requester, { pendingEmail })
    assert.equal(challenge.status, 'sent')
    await previous.refresh()
    assert.isNull(previous.pendingEmail)
    assert.equal(previous.email, 'previous-requester@example.test')

    const message = fakeMailer.messages.sent()[0]
    const code = String(message.nodeMailerMessage.text).match(/\b\d{6}\b/)![0]
    const wrongCode = code === '000000' ? '000001' : '000000'
    await requester.refresh()
    assert.equal(await service.verifyCode(requester, wrongCode), 'invalid')
    await requester.refresh()
    assert.equal(requester.emailVerificationAttempts, 1)
    assert.equal(await service.verifyCode(requester, code), 'email_changed')
  })

  test('changes the password only with the current one and invalidates reset links', async ({
    client,
    assert,
  }) => {
    const fakeMailer = mail.fake()
    const user = await User.create({
      email: 'password-change@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const previousAuthVersion = user.authVersion
    await new PasswordResetService().request(user.email)
    assert.lengthOf(await PasswordResetToken.query().where('userId', user.id), 1)

    const rejected = await client
      .post('/account/password')
      .redirects(0)
      .withSession({ authVersion: user.authVersion })
      .loginAs(user)
      .withCsrfToken()
      .form({
        currentPassword: 'wrong-password',
        password: 'New-Qa-Test-2026!',
        passwordConfirmation: 'New-Qa-Test-2026!',
      })
    rejected.assertStatus(302)
    rejected.assertHeader('location', '/account/security/password')
    assert.lengthOf(await PasswordResetToken.query().where('userId', user.id), 1)

    const changed = await client
      .post('/account/password')
      .redirects(0)
      .withSession({ authVersion: user.authVersion })
      .loginAs(user)
      .withCsrfToken()
      .form({
        currentPassword: 'Qa-Test-2026!',
        password: 'New-Qa-Test-2026!',
        passwordConfirmation: 'New-Qa-Test-2026!',
      })
    changed.assertStatus(302)
    changed.assertHeader('location', '/login')
    await user.refresh()
    assert.equal(user.authVersion, previousAuthVersion + 1)
    assert.lengthOf(await PasswordResetToken.query().where('userId', user.id), 0)
    const verifiedUser = await User.verifyCredentials(user.email, 'New-Qa-Test-2026!')
    assert.equal(verifiedUser.id, user.id)
    assert.include(String(fakeMailer.messages.sent().at(-1)?.nodeMailerMessage.text), 'Hasło')
  })

  test('deletes the account only after password and explicit confirmation', async ({
    client,
    assert,
  }) => {
    const user = await User.create({
      email: 'delete@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
    })
    const rejected = await client
      .delete('/account')
      .redirects(0)
      .withSession({ authVersion: user.authVersion })
      .loginAs(user)
      .withCsrfToken()
      .form({ password: 'nieprawidlowe', confirmation: 'USUŃ' })
    rejected.assertStatus(302)
    assert.isNotNull(await User.find(user.id))

    const deleted = await client
      .delete('/account')
      .redirects(0)
      .withSession({ authVersion: user.authVersion })
      .loginAs(user)
      .withCsrfToken()
      .form({ password: 'Qa-Test-2026!', confirmation: 'USUŃ' })
    deleted.assertStatus(302)
    deleted.assertHeader('location', '/')
    assert.isNull(await User.find(user.id))
  })
})
