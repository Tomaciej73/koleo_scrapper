import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { Authenticators } from '@adonisjs/auth/types'
import { AUTH_VERSION_SESSION_KEY } from '#services/auth_session_service'
import SecurityEventService from '#services/security_event_service'
import SessionManagementService from '#services/session_management_service'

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
    await new SessionManagementService().track(ctx.session, ctx.request, user.id)
    return next()
  }
}
