import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

/** Dynamic responses may include session state or CSRF tokens. */
export default class AppCacheControlMiddleware {
  async handle({ response }: HttpContext, next: NextFn) {
    response.header('Cache-Control', 'private, no-store, max-age=0')
    await next()
  }
}
