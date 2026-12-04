import env from '#start/env'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { timingSafeEqual } from 'node:crypto'

export default class MonitoringAuthMiddleware {
  async handle({ request, response }: HttpContext, next: NextFn) {
    const expected = env.get('METRICS_TOKEN')?.release()
    const provided = request.header('authorization')?.match(/^Bearer[ \t]+(\S+)$/i)?.[1]
    if (!expected || !provided) return response.notFound()

    const expectedBuffer = Buffer.from(expected)
    const providedBuffer = Buffer.from(provided)
    if (
      expectedBuffer.length !== providedBuffer.length ||
      !timingSafeEqual(expectedBuffer, providedBuffer)
    ) {
      return response.notFound()
    }

    return next()
  }
}
