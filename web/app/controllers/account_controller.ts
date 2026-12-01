import PriceObservation from '#models/price_observation'
import PriceWatch from '#models/price_watch'
import User from '#models/user'
import EmailVerificationService, {
  EMAIL_VERIFICATION_SESSION_KEY,
} from '#services/email_verification_service'
import NotificationService from '#services/notification_service'
import SecurityEventService from '#services/security_event_service'
import SessionManagementService from '#services/session_management_service'
import {
  accountDeleteValidator,
  accountEmailValidator,
  accountPasswordValidator,
  sessionRevocationValidator,
} from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'
import { errors as authErrors } from '@adonisjs/auth'
import { DateTime } from 'luxon'
import env from '#start/env'
import PhoneVerificationService from '#services/phone_verification_service'
import SmsGatewayService from '#services/sms_gateway_service'
import LoginSecurityService from '#services/login_security_service'
import TotpService from '#services/totp_service'
import {
  clearPendingTotp,
  PENDING_TOTP_CREATED_AT_KEY,
  PENDING_TOTP_MODE_KEY,
  PENDING_TOTP_SECRET_KEY,
} from '#controllers/totp_controller'
import { toDataURL } from 'qrcode'
import TotpRecoveryDisclosureService from '#services/totp_recovery_disclosure_service'
import db from '@adonisjs/lucid/services/db'
import SecurityMailContextService from '#services/security_mail_context_service'

export default class AccountController {
  async index(context: HttpContext) {
    return this.renderSettings(context, 'profile')
  }

  async twoFactor(context: HttpContext) {
    return this.renderSettings(context, 'totp')
  }

  async sessionPage(context: HttpContext) {
    return this.renderSettings(context, 'sessions')
  }

  async passwordPage(context: HttpContext) {
    return this.renderSettings(context, 'password')
  }

  async dataPage(context: HttpContext) {
    return this.renderSettings(context, 'data')
  }

  private async renderSettings(
    { auth, session, view }: HttpContext,
    section: 'profile' | 'totp' | 'sessions' | 'password' | 'data'
  ) {
    const user = auth.getUserOrFail()
    const sessionData = section === 'sessions' ? await this.sessionViewData(user.id, session) : {}
    const pendingPhone =
      section === 'profile' ? await new PhoneVerificationService().pending(user.id) : null
    const secret = session.get(PENDING_TOTP_SECRET_KEY)
    const mode = session.get(PENDING_TOTP_MODE_KEY)
    const createdAt = session.get(PENDING_TOTP_CREATED_AT_KEY)
    const pendingTotpValid =
      !user.totpSecret &&
      typeof secret === 'string' &&
      /^[A-Z2-7]{32}$/.test(secret) &&
      (mode === 'qr' || mode === 'manual') &&
      typeof createdAt === 'number' &&
      Date.now() - createdAt <= env.get('LOGIN_CHALLENGE_TTL_MINUTES') * 60_000
    if (!pendingTotpValid) clearPendingTotp(session)
    const pendingTotpQr =
      section === 'totp' && pendingTotpValid && mode === 'qr'
        ? await toDataURL(new TotpService().provisioningUrl(user, secret), {
            errorCorrectionLevel: 'M',
            margin: 2,
            width: 256,
          })
        : null
    const recoveryDisclosure =
      section === 'totp' && user.totpSecret
        ? await new TotpRecoveryDisclosureService().available(user.id, session.sessionId)
        : null
    return view.render('pages/settings/account', {
      section,
      user,
      smsEnabled: SmsGatewayService.configured(),
      pendingPhone: pendingPhone?.phone_number ?? null,
      ...sessionData,
      emailMaxLength: env.get('EMAIL_MAX_LENGTH'),
      passwordMinLength: env.get('PASSWORD_MIN_LENGTH'),
      passwordMaxLength: env.get('PASSWORD_MAX_LENGTH'),
      pendingTotpSecret: pendingTotpValid && mode === 'manual' ? secret : null,
      pendingTotpQr,
      pendingTotpMode: pendingTotpValid ? mode : null,
      totpRecoveryCodes: recoveryDisclosure?.codes ?? null,
      totpRecoveryFinalChance: recoveryDisclosure?.stage === 1,
      totpRecoveryDisplayTtlHours: env.get('LOGIN_RECOVERY_DISPLAY_TTL_HOURS'),
      totpDigits: env.get('LOGIN_TOTP_DIGITS'),
      loginChallengeTtlMinutes: env.get('LOGIN_CHALLENGE_TTL_MINUTES'),
      totpIssuer: env.get('MAIL_FROM_NAME'),
      sessionHistoryDisplayLimit: env.get('SESSION_HISTORY_DISPLAY_LIMIT'),
    })
  }

  async sessions({ auth, session, view }: HttpContext) {
    const user = auth.getUserOrFail()
    return view.render(
      'partials/account_session_panel',
      await this.sessionViewData(user.id, session)
    )
  }

  async export({ auth, request, response, logger }: HttpContext) {
    const user = auth.getUserOrFail()
    const watches = await PriceWatch.query().where('userId', user.id).orderBy('id', 'asc')
    const observations = watches.length
      ? await PriceObservation.query()
          .whereIn(
            'priceWatchId',
            watches.map((watch) => watch.id)
          )
          .orderBy('observedAt', 'asc')
      : []
    const sessionHistory = await db
      .from('user_session_history')
      .where('user_id', user.id)
      .select('ip_hash', 'user_agent', 'created_at', 'last_seen_at', 'ended_at', 'end_reason')
      .orderBy('created_at', 'asc')
    logger.info(
      {
        event: 'account_data_exported',
        userId: user.id,
        ...SecurityEventService.requestContext(request),
      },
      'Użytkownik wyeksportował swoje dane'
    )

    response.header(
      'content-disposition',
      `attachment; filename="koleo-watch-export-${DateTime.utc().toISODate()}.json"`
    )
    response.type('application/json')
    return response.send({
      exportedAt: DateTime.utc().toISO(),
      account: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        emailVerifiedAt: user.emailVerifiedAt?.toISO() ?? null,
        phoneNumber: user.phoneNumber,
        phoneVerifiedAt: user.phoneVerifiedAt?.toISO() ?? null,
        createdAt: user.createdAt.toISO(),
        updatedAt: user.updatedAt?.toISO() ?? null,
      },
      priceWatches: watches.map((watch) => watch.serialize()),
      priceObservations: observations.map((observation) => observation.serialize()),
      sessionHistory,
    })
  }

  async updateEmail({ auth, request, response, session, logger }: HttpContext) {
    const user = auth.getUserOrFail()
    const { email, currentPassword } = await request.validateUsing(accountEmailValidator)
    const normalizedEmail = email.trim().toLocaleLowerCase('en-US')
    if (!(await this.credentialsValid(user, currentPassword))) {
      session.flash('error', 'Aktualne hasło jest nieprawidłowe.')
      session.flash('accountAction', 'email')
      return response.redirect().back()
    }
    if (normalizedEmail === user.email) {
      session.flash('success', 'To jest już aktualny adres e-mail konta.')
      return response.redirect().back()
    }
    if (
      await User.query()
        .whereNot('id', user.id)
        .where((query) => {
          query
            .whereRaw('LOWER(TRIM(email)) = ?', [normalizedEmail])
            .orWhereRaw('LOWER(TRIM(pending_email)) = ?', [normalizedEmail])
        })
        .first()
    ) {
      session.flash('error', 'Nie można użyć tego adresu e-mail.')
      session.flash('accountAction', 'email')
      return response.redirect().back()
    }
    if (normalizedEmail === user.pendingEmail) {
      session.put(EMAIL_VERIFICATION_SESSION_KEY, user.id)
      return response.redirect().toRoute('email_verification.create')
    }

    const previousEmailHash = SecurityEventService.emailHash(user.email)
    user.pendingEmail = normalizedEmail
    user.emailVerificationCodeHash = null
    user.emailVerificationExpiresAt = null
    user.emailVerificationSentAt = null
    user.emailVerificationAttempts = 0
    try {
      await user.save()
    } catch (error) {
      if (
        (error as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE' ||
        (error as { code?: string }).code === '23505'
      ) {
        session.flash('error', 'Nie można użyć tego adresu e-mail.')
        session.flash('accountAction', 'email')
        return response.redirect().back()
      }
      throw error
    }
    session.put(EMAIL_VERIFICATION_SESSION_KEY, user.id)

    try {
      await new EmailVerificationService().issueCode(user)
      session.flash('success', 'Wysłaliśmy kod potwierdzający na nowy adres e-mail.')
    } catch (error) {
      logger.error(
        { err: error, event: 'account_email_verification_delivery_failed', userId: user.id },
        'Zmiana adresu e-mail została zapisana, ale wysyłka kodu nie powiodła się'
      )
      session.flash(
        'error',
        'Stary adres pozostaje aktywny. Nie udało się wysłać kodu na nowy adres; spróbuj ponownie.'
      )
    }
    try {
      await new NotificationService().sendEmailChangeRequested(
        user.email,
        await new SecurityMailContextService().describe(request)
      )
    } catch (error) {
      logger.warn(
        { err: error, event: 'account_email_change_notice_failed', userId: user.id },
        'Nie udało się powiadomić dotychczasowego adresu e-mail o żądaniu zmiany'
      )
    }
    logger.info(
      {
        event: 'account_email_change_requested',
        userId: user.id,
        previousEmailHash,
        pendingEmailHash: SecurityEventService.emailHash(user.pendingEmail),
        ...SecurityEventService.requestContext(request),
      },
      'Użytkownik rozpoczął zmianę adresu e-mail'
    )
    return response.redirect().toRoute('email_verification.create')
  }

  async updatePassword({ auth, request, response, session, logger }: HttpContext) {
    const user = auth.getUserOrFail()
    const { currentPassword, password } = await request.validateUsing(accountPasswordValidator)
    if (!(await this.credentialsValid(user, currentPassword))) {
      session.flash('error', 'Aktualne hasło jest nieprawidłowe.')
      return response.redirect().toRoute('account.password_page')
    }
    if (await this.credentialsValid(user, password)) {
      session.flash('error', 'Nowe hasło musi różnić się od aktualnego.')
      return response.redirect().toRoute('account.password_page')
    }

    const securityContext = await new SecurityMailContextService().describe(request)
    await db.transaction(async (trx) => {
      const account = await User.query({ client: trx })
        .where('id', user.id)
        .forUpdate()
        .firstOrFail()
      account.password = password
      account.authVersion += 1
      await account.save()
      await trx.from('password_reset_tokens').where('user_id', user.id).delete()
    })
    const sessions = new SessionManagementService()
    await sessions.destroyOthers(user.id, session.sessionId)
    await sessions.endCurrent(user.id, session.sessionId)
    await new LoginSecurityService().forgetAllDevices(user.id)
    await new TotpRecoveryDisclosureService().clear(user.id)
    logger.warn(
      {
        event: 'account_password_changed',
        userId: user.id,
        ...SecurityEventService.requestContext(request),
      },
      'Użytkownik zmienił hasło'
    )
    try {
      await new NotificationService().sendPasswordChanged(user.email, securityContext)
    } catch (error) {
      logger.error(
        { err: error, event: 'account_password_change_notice_failed', userId: user.id },
        'Nie udało się wysłać powiadomienia o zmianie hasła'
      )
    }
    await auth.use('web').logout()
    session.clear()
    session.regenerate()
    session.flash('success', 'Hasło zostało zmienione. Zaloguj się ponownie.')
    return response.redirect().toRoute('session.create')
  }

  async destroy({ auth, request, response, session, logger }: HttpContext) {
    const user = auth.getUserOrFail()
    const { password, confirmation } = await request.validateUsing(accountDeleteValidator)
    if (confirmation !== 'USUŃ' || !(await this.credentialsValid(user, password))) {
      session.flash('error', 'Nieprawidłowe hasło lub potwierdzenie usunięcia konta.')
      session.flash('accountAction', 'delete')
      return response.redirect().back()
    }

    logger.warn(
      {
        event: 'account_deleted',
        userId: user.id,
        emailHash: SecurityEventService.emailHash(user.email),
        ...SecurityEventService.requestContext(request),
      },
      'Użytkownik usunął konto'
    )
    await new SessionManagementService().destroyAll(user.id)
    await new LoginSecurityService().forgetAllDevices(user.id)
    await auth.use('web').logout()
    await user.delete()
    session.clear()
    try {
      await new NotificationService().sendAccountSecurityNotice(
        user.email,
        'account_deleted',
        await new SecurityMailContextService().describe(request)
      )
    } catch (error) {
      logger.error(
        { err: error, event: 'account_deleted_notice_failed', userId: user.id },
        'Nie udało się wysłać potwierdzenia usunięcia konta'
      )
    }
    return response.redirect().toRoute('home')
  }

  async revokeSession({ auth, request, response, session, logger }: HttpContext) {
    const user = auth.getUserOrFail()
    const { sessionId } = await request.validateUsing(sessionRevocationValidator)
    const manager = new SessionManagementService()
    const sessions = await manager.list(user.id, session.sessionId)
    const target = sessions.find((item) => item.id === sessionId)
    const removed = await manager.destroyOwned(user.id, sessionId)
    if (!removed) {
      session.flash('error', 'Nie znaleziono wskazanej sesji.')
      return response.redirect().back()
    }

    logger.info(
      {
        event: 'account_session_revoked',
        userId: user.id,
        sessionIdHash: SecurityEventService.hash(sessionId),
        ...SecurityEventService.requestContext(request),
      },
      'Użytkownik unieważnił sesję'
    )
    if (target?.trustedDeviceId) {
      await new LoginSecurityService().forgetDevice(user.id, target.trustedDeviceId)
    }
    if (sessionId === session.sessionId) {
      await new TotpRecoveryDisclosureService().onLogout(user.id, session.sessionId)
      await auth.use('web').logout()
      session.clear()
      return response.redirect().toRoute('session.create')
    }
    session.flash('success', 'Wybrana sesja została wylogowana.')
    return response.redirect().back()
  }

  async revokeAllSessions({ auth, request, response, session, logger }: HttpContext) {
    const user = auth.getUserOrFail()
    user.authVersion += 1
    await user.save()
    await new SessionManagementService().destroyAll(user.id)
    await new LoginSecurityService().forgetAllDevices(user.id)
    await new TotpRecoveryDisclosureService().clear(user.id)
    logger.warn(
      {
        event: 'account_all_sessions_revoked',
        userId: user.id,
        ...SecurityEventService.requestContext(request),
      },
      'Użytkownik wylogował wszystkie sesje'
    )
    await auth.use('web').logout()
    session.clear()
    return response.redirect().toRoute('session.create')
  }

  private async credentialsValid(user: User, password: string) {
    try {
      const verified = await User.verifyCredentials(user.email, password)
      return verified.id === user.id
    } catch (error) {
      if (error instanceof authErrors.E_INVALID_CREDENTIALS) {
        return false
      }
      throw error
    }
  }

  private async sessionViewData(userId: number, session: HttpContext['session']) {
    const manager = new SessionManagementService()
    const sessions = await manager.list(userId, session.sessionId)
    if (!sessions.some((item) => item.current)) sessions.unshift(manager.describeCurrent(session))
    const history = await manager.history(userId, sessions)
    return {
      sessions: sessions.map((item) => ({
        ...item,
        createdAtLabel: this.dateLabel(item.createdAt),
        lastSeenAtLabel: this.dateLabel(item.lastSeenAt),
      })),
      sessionHistory: history.map((item) => ({
        ...item,
        createdAtLabel: this.dateLabel(item.createdAt),
        lastSeenAtLabel: this.dateLabel(item.lastSeenAt),
        endedAtLabel: item.endedAt ? this.dateLabel(item.endedAt) : null,
        statusLabel: this.sessionEndLabel(item.endReason),
      })),
      sessionTrackingAvailable: session.supportsTagging(),
      sessionHistoryDisplayLimit: env.get('SESSION_HISTORY_DISPLAY_LIMIT'),
    }
  }

  private sessionEndLabel(reason: string | null) {
    switch (reason) {
      case 'logout':
        return 'Wylogowano'
      case 'idle_timeout':
        return 'Wylogowano z powodu bezczynności'
      case 'email_alert':
        return 'Unieważniono z alertu e-mail'
      case 'revoked':
        return 'Unieważniono'
      case 'revoked_all':
        return 'Wylogowano wszystkie sesje'
      default:
        return 'Wygasła lub zakończona'
    }
  }

  private dateLabel(value: string) {
    const date = DateTime.fromISO(value, { zone: 'utc' }).setZone('local')
    return date.isValid ? date.toFormat('dd.LL.yyyy HH:mm') : 'brak danych'
  }
}
