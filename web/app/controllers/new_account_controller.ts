import SessionController from '#controllers/session_controller'
import {
  EmailVerificationDeliveryError,
  emailVerificationCodeLength,
} from '#services/email_verification_service'
import SignupVerificationService, {
  SIGNUP_VERIFICATION_SESSION_KEY,
} from '#services/signup_verification_service'
import SecurityEventService from '#services/security_event_service'
import env from '#start/env'
import { completeSignupValidator, signupValidator } from '#validators/user'
import type { HttpContext } from '@adonisjs/core/http'

export default class NewAccountController {
  private verifications = new SignupVerificationService()

  async create({ view }: HttpContext) {
    return view.render('pages/auth/signup', {
      emailMaxLength: env.get('EMAIL_MAX_LENGTH'),
    })
  }

  async store({ request, response, session, logger }: HttpContext) {
    const { email } = await request.validateUsing(signupValidator)
    try {
      await this.verifications.issue(session, email)
    } catch (error) {
      if (!(error instanceof EmailVerificationDeliveryError)) throw error
      logger.error(
        { event: 'signup_code_delivery_failed' },
        'Wysyłka kodu rejestracji nie powiodła się'
      )
      session.flash('error', error.message)
      return response.redirect().toRoute('new_account.create')
    }
    return response.redirect().toRoute('new_account.confirm')
  }

  async confirm({ session, view, response }: HttpContext) {
    const verification = await this.verifications.pending(session)
    if (!verification) return this.restart({ session, response })

    return view.render('pages/auth/confirm_signup', {
      codeIndexes: Array.from({ length: emailVerificationCodeLength() }, (_, index) => index),
      resendAfterSeconds: this.verifications.resendAfterSeconds(verification),
      passwordMinLength: env.get('PASSWORD_MIN_LENGTH'),
      passwordMaxLength: env.get('PASSWORD_MAX_LENGTH'),
      fullNameMaxLength: env.get('FULL_NAME_MAX_LENGTH'),
    })
  }

  async complete(ctx: HttpContext) {
    const { request, response, session, logger } = ctx
    const verification = await this.verifications.pending(session)
    if (!verification) return this.restart(ctx)

    const [validationError, data] = await request.tryValidateUsing(completeSignupValidator, {
      data: request.body(),
    })
    if (validationError) {
      session.flashValidationErrors(validationError, false)
      session.flashOnly(['fullName'])
      return response.redirect().toRoute('new_account.confirm')
    }

    const result = await this.verifications.complete(verification, data)
    switch (result.status) {
      case 'registered':
        session.forget(SIGNUP_VERIFICATION_SESSION_KEY)
        logger.info(
          {
            event: 'account_registered',
            userId: result.user.id,
            emailHash: SecurityEventService.emailHash(result.user.email),
            ...SecurityEventService.requestContext(request),
          },
          'Utworzono konto po potwierdzeniu adresu e-mail'
        )
        session.flash('success', 'Adres e-mail został potwierdzony. Konto jest aktywne.')
        return new SessionController().completeLogin(ctx, result.user, null, false)
      case 'unavailable':
        session.forget(SIGNUP_VERIFICATION_SESSION_KEY)
        session.flash('success', 'Zaloguj się do swojego konta lub skorzystaj z resetu hasła.')
        return response.redirect().toRoute('session.create')
      case 'expired':
        return this.restart(ctx)
      case 'locked':
        session.flash('error', 'Przekroczono limit prób. Wyślij nowy kod.')
        break
      case 'invalid':
        session.flash('error', 'Kod jest nieprawidłowy.')
        break
    }
    return response.redirect().toRoute('new_account.confirm')
  }

  async resend({ session, response, logger }: HttpContext) {
    const verification = await this.verifications.pending(session)
    if (!verification) return this.restart({ session, response })

    try {
      const result = await this.verifications.issue(session, verification.email, verification)
      if (result === 'sent') {
        session.flash('success', 'Wysłaliśmy nowy kod aktywacyjny.')
      } else {
        session.flash('error', 'Poczekaj przed wysłaniem kolejnego kodu.')
      }
    } catch (error) {
      if (!(error instanceof EmailVerificationDeliveryError)) throw error
      logger.error(
        { event: 'signup_code_delivery_failed' },
        'Wysyłka kodu rejestracji nie powiodła się'
      )
      session.flash('error', error.message)
    }
    return response.redirect().toRoute('new_account.confirm')
  }

  private restart({ session, response }: Pick<HttpContext, 'session' | 'response'>) {
    session.forget(SIGNUP_VERIFICATION_SESSION_KEY)
    session.flash('error', 'Weryfikacja wygasła. Wpisz ponownie adres e-mail, aby otrzymać kod.')
    return response.redirect().toRoute('new_account.create')
  }
}
