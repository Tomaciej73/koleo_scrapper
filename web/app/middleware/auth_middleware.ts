import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { Authenticators } from '@adonisjs/auth/types'
import { AUTH_VERSION_SESSION_KEY } from '#services/auth_session_service'
import SecurityEventService from '#services/security_event_service'
import SessionManagementService from '#services/session_management_service'
import SessionIdleService from '#services/session_idle_service'
import TotpRecoveryDisclosureService from '#services/totp_recovery_disclosure_service'

/**
 * Auth middleware is used authenticate HTTP requests and deny
 * access to unauthenticated users.
 */
export default class AuthMiddleware {
  /**
   * The URL to redirect to, when authentication fails
   */
  redirectTo = '/login'

  async handle(
    ctx: HttpContext,
    next: NextFn,
    options: {
      guards?: (keyof Authenticators)[]
    } = {}
  ) {
    // Private HTML must never be reused from an HTTP cache after logout.
    ctx.response.header('Cache-Control', 'private, no-store, max-age=0')
    ctx.response.header('Pragma', 'no-cache')
    ctx.response.header('Expires', '0')
    await ctx.auth.authenticateUsing(options.guards, { loginRoute: this.redirectTo })
    const user = ctx.auth.user!
    const sessionAuthVersion = Number(ctx.session.get(AUTH_VERSION_SESSION_KEY))
    if (!Number.isSafeInteger(sessionAuthVersion) || sessionAuthVersion !== user.authVersion) {
      ctx.logger.warn(
        {
          event: 'auth_session_version_rejected',
          userId: user.id,
          ...SecurityEventService.requestContext(ctx.request),
        },
        'Odrzucono unieważnioną sesję użytkownika'
      )
      await ctx.auth.use('web').logout()
      ctx.session.forget(AUTH_VERSION_SESSION_KEY)
      ctx.session.flash('error', 'Sesja wygasła. Zaloguj się ponownie.')
      return ctx.response.redirect(this.redirectTo)
    }
    const idle = new SessionIdleService()
    if (idle.expired(ctx.session)) {
      const sessionId = ctx.session.sessionId
      if (ctx.session.supportsTagging()) await ctx.session.untag(String(user.id))
      await new TotpRecoveryDisclosureService().onLogout(user.id, sessionId)
      await ctx.auth.use('web').logout()
      await new SessionManagementService().endCurrent(user.id, sessionId, 'idle_timeout')
      ctx.session.clear()
      ctx.session.flash('error', 'Sesja wygasła z powodu bezczynności. Zaloguj się ponownie.')
      ctx.logger.info(
        {
          event: 'auth_session_idle_timeout',
          userId: user.id,
          reason: 'idle_timeout',
          ...SecurityEventService.requestContext(ctx.request),
        },
        `Użytkownik #${user.id} został wylogowany z powodu bezczynności`
      )
      return ctx.response.redirect(this.redirectTo)
    }
    if (
      ctx.request.header('sec-fetch-mode') === 'navigate' ||
      !['GET', 'HEAD'].includes(ctx.request.method())
    ) {
      idle.touch(ctx.session)
    }
    await new SessionManagementService().track(ctx.session, ctx.request, user.id)
    return next()
  }
}
