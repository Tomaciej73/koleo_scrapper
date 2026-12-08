import WorkerHealthService from '#services/worker_health_service'
import SmsGatewayService from '#services/sms_gateway_service'
import FlixBusService from '#services/flixbus_service'
import env from '#start/env'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'

export default class HealthController {
  async statusPage({ response, view }: HttpContext) {
    let databaseAvailable = false
    let workerStatus: 'ok' | 'error' | 'disabled' | 'unknown' = 'unknown'
    try {
      await db.rawQuery('SELECT 1')
      databaseAvailable = true
    } catch {
      databaseAvailable = false
    }

    const workerEnabled = (env.get('ALERTS_ENABLED') ?? false) || (env.get('MAIL_ENABLED') ?? false)
    if (!workerEnabled) {
      workerStatus = 'disabled'
    } else if (databaseAvailable) {
      try {
        const ready = await new WorkerHealthService().isReady()
        workerStatus = ready ? 'ok' : 'error'
      } catch {
        workerStatus = 'unknown'
      }
    }

    response.header('Cache-Control', 'no-store')
    return view.render('pages/service_status', {
      databaseAvailable,
      workerStatus,
      priceSources: [
        env.get('PRICE_PROVIDER') === 'koleo' ? 'KOLEO' : 'Tryb demo offline',
        ...(env.get('CD_ENABLED') ? ['ČD'] : []),
        ...(FlixBusService.configured() ? ['FlixBus'] : []),
      ].join(', '),
      alertsEnabled: env.get('ALERTS_ENABLED') ?? false,
      mailEnabled: env.get('MAIL_ENABLED') ?? false,
      smsFeatureEnabled: SmsGatewayService.enabled(),
      smsEnabled: SmsGatewayService.configured(),
    })
  }

  async live({ response }: HttpContext) {
    return response.ok({ status: 'ok' })
  }

  async ready({ response }: HttpContext) {
    const checks: Record<string, { status: 'ok' | 'error'; message?: string }> = {}
    try {
      await db.rawQuery('SELECT 1')
      checks.database = { status: 'ok' }
    } catch {
      checks.database = { status: 'error', message: 'Baza danych jest niedostępna' }
    }

    const ready = Object.values(checks).every((check) => check.status === 'ok')
    const report = { status: ready ? 'ok' : 'error', checks }
    return ready ? response.ok(report) : response.serviceUnavailable(report)
  }

  async worker({ response }: HttpContext) {
    try {
      const { ready, report } = await new WorkerHealthService().inspect()
      return ready ? response.ok(report) : response.serviceUnavailable(report)
    } catch {
      return response.serviceUnavailable({
        status: 'error',
        checks: {
          worker: { status: 'error', message: 'Nie udało się odczytać stanu workera' },
        },
      })
    }
  }
}
