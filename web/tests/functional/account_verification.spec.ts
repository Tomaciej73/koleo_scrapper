import User from '#models/user'
import { EMAIL_VERIFICATION_SESSION_KEY } from '#services/email_verification_service'
import { SIGNUP_VERIFICATION_SESSION_KEY } from '#services/signup_verification_service'
import testUtils from '@adonisjs/core/services/test_utils'
import db from '@adonisjs/lucid/services/db'
import mail from '@adonisjs/mail/services/main'
import { test } from '@japa/runner'
import limiter from '@adonisjs/limiter/services/main'
import edge from 'edge.js'
import { DateTime } from 'luxon'

test.group('Account verification', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => limiter.clear(['memory']))
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('sends a code and activates the account after valid confirmation', async ({
    client,
    assert,
  }) => {
    const fakeMailer = mail.fake()
    const signup = await client.post('/signup').redirects(0).withCsrfToken().form({
      email: ' VERIFY@example.test ',
    })

    signup.assertStatus(302)
    signup.assertHeader('location', '/signup/confirm')
    assert.isNull(await User.findBy('email', 'verify@example.test'))
    const challenge = await db
      .from('signup_verifications')
      .where('email', 'verify@example.test')
      .firstOrFail()
    signup.assertSession(SIGNUP_VERIFICATION_SESSION_KEY, challenge.id)

    const sentMessages = fakeMailer.messages.sent()
    assert.lengthOf(sentMessages, 1)
    sentMessages[0].assertTo('verify@example.test')
    sentMessages[0].assertSubject('Kod aktywacyjny - Koleo Watch')

    const content = String(sentMessages[0].nodeMailerMessage.text)
    const code = content.match(/\b\d{6}\b/)?.[0]
    assert.match(code ?? '', /^\d{6}$/)
    const html = String(sentMessages[0].nodeMailerMessage.html)
    assert.include(html, '<html lang="pl">')
    assert.include(html, '<title>Potwierdź adres e-mail - Koleo Watch</title>')
    assert.include(html, code!)
    assert.include(html, 'style=')

    const verificationPage = await client
      .get('/signup/confirm')
      .withSession({ [SIGNUP_VERIFICATION_SESSION_KEY]: challenge.id })
    verificationPage.assertStatus(200)
    assert.include(verificationPage.text(), 'data-code-index="0"')
    assert.include(verificationPage.text(), 'data-code-index="5"')
    assert.include(verificationPage.text(), 'data-seconds=')

    const fields = {
      code,
      fullName: "  Anna Kowalska-Nowak O'Connor  ",
      password: `${'A'.repeat(62)}1!`,
      passwordConfirmation: `${'A'.repeat(62)}1!`,
    }
    const verification = await client
      .post('/signup/confirm')
      .redirects(0)
      .withSession({ [SIGNUP_VERIFICATION_SESSION_KEY]: challenge.id })
      .withCsrfToken()
      .form(fields)

    verification.assertStatus(302)
    verification.assertHeader('location', '/dashboard')

    const user = await User.verifyCredentials('verify@example.test', fields.password)
    assert.isNotNull(user.emailVerifiedAt)
    assert.equal(user.fullName, "Anna Kowalska-Nowak O'Connor")
    assert.isNull(await db.from('signup_verifications').where('id', challenge.id).first())

    const replay = await client
      .post('/signup/confirm')
      .redirects(0)
      .withSession({ [SIGNUP_VERIFICATION_SESSION_KEY]: challenge.id })
      .withCsrfToken()
      .form(fields)
    replay.assertHeader('location', '/signup')
  })

  test('responds equally before proof and lets the verified owner claim a pending email', async ({
    client,
    assert,
  }) => {
    const mailer = mail.fake()
    const active = await User.create({
      email: 'active@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: DateTime.utc(),
      pendingEmail: 'reserved@example.test',
    })
    const attempts = ['available@example.test', ' ACTIVE@EXAMPLE.TEST ', 'reserved@example.test']

    for (const address of attempts) {
      const email = address.trim().toLowerCase()
      const signup = await client
        .post('/signup')
        .redirects(0)
        .withCsrfToken()
        .form({ email: address })
      signup.assertStatus(302)
      signup.assertHeader('location', '/signup/confirm')
      const challenge = await db.from('signup_verifications').where('email', email).firstOrFail()
      const between = await client
        .get('/signup/confirm')
        .withSession({ [SIGNUP_VERIFICATION_SESSION_KEY]: challenge.id })
      between.assertStatus(200)
      between.assertTextIncludes('Wpisz kod z wiadomości e-mail i ustaw hasło')
      assert.notInclude(between.text(), email)
    }
    assert.isNull(await User.findBy('email', 'available@example.test'))
    assert.lengthOf(mailer.messages.sent(), attempts.length)

    for (const [index, email] of ['active@example.test', 'reserved@example.test'].entries()) {
      const message = mailer.messages.sent()[index + 1]
      message.assertTo(email)
      const challenge = await db.from('signup_verifications').where('email', email).firstOrFail()
      const code = String(message.nodeMailerMessage.text).match(/\b\d{6}\b/)?.[0]
      const confirmation = await client
        .post('/signup/confirm')
        .redirects(0)
        .withSession({ [SIGNUP_VERIFICATION_SESSION_KEY]: challenge.id })
        .withCsrfToken()
        .form({
          code,
          fullName: 'Inna osoba',
          password: 'Inne-haslo-2026!',
          passwordConfirmation: 'Inne-haslo-2026!',
        })
      confirmation.assertStatus(302)
      confirmation.assertHeader('location', email === active.email ? '/login' : '/dashboard')
    }
    const unchanged = await User.verifyCredentials(active.email, 'Qa-Test-2026!')
    assert.equal(unchanged.id, active.id)
    await active.refresh()
    assert.equal(active.pendingEmail, 'reserved@example.test')
    const owner = await User.findByOrFail('email', active.pendingEmail!)
    assert.notEqual(owner.id, active.id)
    assert.isNotNull(owner.emailVerifiedAt)
  })

  test('resumes signup verification after the original session is lost', async ({
    client,
    assert,
  }) => {
    const user = await User.create({
      email: 'resume@example.test',
      password: 'Qa-Test-2026!',
      emailVerifiedAt: null,
    })

    const missingSession = await client.get('/verify-email').redirects(0)
    missingSession.assertStatus(302)
    missingSession.assertHeader('location', '/login')

    const login = await client.post('/login').redirects(0).withCsrfToken().form({
      email: user.email,
      password: 'Qa-Test-2026!',
    })
    login.assertStatus(302)
    login.assertHeader('location', '/verify-email')
    login.assertSession(EMAIL_VERIFICATION_SESSION_KEY, user.id)
    assert.isNull(user.emailVerifiedAt)
  })

  test('honors resend cooldown and rejects expired signup codes', async ({ client, assert }) => {
    const mailer = mail.fake()
    const email = 'resend-signup@example.test'
    await client.post('/signup').redirects(0).withCsrfToken().form({ email })
    const challenge = await db.from('signup_verifications').where('email', email).firstOrFail()
    const session = { [SIGNUP_VERIFICATION_SESSION_KEY]: challenge.id }

    const early = await client
      .post('/signup/resend')
      .redirects(0)
      .withSession(session)
      .withCsrfToken()
    early.assertHeader('location', '/signup/confirm')
    early.assertFlashMessage('error', 'Poczekaj przed wysłaniem kolejnego kodu.')
    assert.lengthOf(mailer.messages.sent(), 1)

    await db.from('signup_verifications').where('id', challenge.id).update({ sent_at_ms: 0 })
    const resend = await client
      .post('/signup/resend')
      .redirects(0)
      .withSession(session)
      .withCsrfToken()
    resend.assertHeader('location', '/signup/confirm')
    assert.lengthOf(mailer.messages.sent(), 2)
    const updated = await db.from('signup_verifications').where('id', challenge.id).firstOrFail()
    assert.notEqual(updated.code_hash, challenge.code_hash)

    await db.from('signup_verifications').where('id', challenge.id).update({ expires_at_ms: 0 })
    const code = String(mailer.messages.sent()[1].nodeMailerMessage.text).match(/\b\d{6}\b/)?.[0]
    const expired = await client
      .post('/signup/confirm')
      .redirects(0)
      .withSession(session)
      .withCsrfToken()
      .form({
        code,
        fullName: 'Konto testowe',
        password: 'Qa-Test-2026!',
        passwordConfirmation: 'Qa-Test-2026!',
      })
    expired.assertHeader('location', '/signup')
    assert.isNull(await User.findBy('email', email))
  })

  test('validates email, name and password at the respective signup steps', async ({
    client,
    assert,
  }) => {
    const mailer = mail.fake()
    const longEmail = `${'a'.repeat(245)}@example.test`
    const rejectedEmail = await client.post('/signup').redirects(0).withCsrfToken().form({
      email: longEmail,
    })
    rejectedEmail.assertStatus(302)
    assert.lengthOf(mailer.messages.sent(), 0)

    const email = 'validate-signup@example.test'
    const started = await client.post('/signup').redirects(0).withCsrfToken().form({ email })
    started.assertHeader('location', '/signup/confirm')
    const challenge = await db.from('signup_verifications').where('email', email).firstOrFail()
    const code = String(mailer.messages.sent()[0].nodeMailerMessage.text).match(/\b\d{6}\b/)?.[0]
    const values = [
      { fullName: 'A'.repeat(121), password: 'Qa-Test-2026!', error: 'fullName' },
      { fullName: 'Jan\nKowalski', password: 'Qa-Test-2026!', error: 'fullName' },
      { fullName: 'Jan', password: 'B'.repeat(129), error: 'password' },
    ]
    for (const { fullName, password, error } of values) {
      const response = await client
        .post('/signup/confirm')
        .redirects(0)
        .withSession({ [SIGNUP_VERIFICATION_SESSION_KEY]: challenge.id })
        .withCsrfToken()
        .form({
          code,
          fullName,
          password,
          passwordConfirmation: password,
        })
      response.assertStatus(302)
      assert.property(response.flashMessages().inputErrorsBag, error)
      const oldInput = response.flashMessages().input ?? {}
      assert.notProperty(oldInput, 'code')
      assert.notProperty(oldInput, 'password')
      assert.notProperty(oldInput, 'passwordConfirmation')
    }
    assert.isNull(await User.findBy('email', email))
  })

  test('escapes untrusted text passed to shared view components', async ({ assert }) => {
    const payload = '<img src=x onerror=alert(1)>'
    const rendered = await edge.renderRaw(
      "@!alert.title({ text: payload })\n@!alert.description({ text: payload })\n@!button({ text: payload })\n@!link({ href: '#', text: payload })",
      { payload }
    )
    assert.notInclude(rendered, payload)
    assert.include(rendered, '&lt;img src=x onerror=alert(1)&gt;')
  })

  test('returns autocomplete results through the authenticated HTTP endpoint', async ({
    client,
    assert,
  }) => {
    const user = await User.create({
      fullName: 'Autocomplete tester',
      email: 'stations@example.test',
      password: 'Qa-Test-2026!',
    })

    const response = await client
      .get('/stations/search?q=WROCLAW')
      .withSession({ authVersion: user.authVersion })
      .loginAs(user)

    response.assertStatus(200)
    const names = response.body().stations.map((station: { name: string }) => station.name)
    assert.include(names, 'Wrocław Główny')
    assert.include(names, 'Wrocław Mikołajów')
  })

  test('rate limits expensive station searches per IP and user', async ({ client }) => {
    const user = await User.create({
      fullName: 'Tester limitów',
      email: 'limits@example.test',
      password: 'Qa-Test-2026!',
    })

    for (let attempt = 0; attempt < 30; attempt += 1) {
      const response = await client
        .get('/stations/search?q=WROCLAW')
        .withSession({ authVersion: user.authVersion })
        .loginAs(user)
      response.assertStatus(200)
    }

    const blocked = await client
      .get('/stations/search?q=WROCLAW')
      .withSession({ authVersion: user.authVersion })
      .loginAs(user)
    blocked.assertStatus(429)
    blocked.assertHeader('retry-after')
  })

  test('rate limits failed logins by IP and normalized email', async ({ client }) => {
    await User.create({
      fullName: 'Konto logowania',
      email: 'login-limits@example.test',
      password: 'Qa-Test-2026!',
    })

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await client.post('/login').redirects(0).withCsrfToken().form({
        email: 'LOGIN-LIMITS@example.test',
        password: 'nieprawidłowe-hasło',
      })
    }

    const blocked = await client.post('/login').redirects(0).withCsrfToken().form({
      email: 'login-limits@example.test',
      password: 'nieprawidłowe-hasło',
    })
    blocked.assertStatus(429)
    blocked.assertHeader('retry-after')
  })
})
