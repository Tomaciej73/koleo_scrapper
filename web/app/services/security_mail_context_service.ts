import SecurityEventService from '#services/security_event_service'
import env from '#start/env'
import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import type { HttpContext } from '@adonisjs/core/http'
import { AddressNotFoundError, Reader } from '@maxmind/geoip2-node'
import type { ReaderModel } from '@maxmind/geoip2-node'
import { DateTime } from 'luxon'
import { isIP } from 'node:net'

export interface SecurityMailContext {
  ipAddress: string
  approximateLocation: string
  userAgent: string
  occurredAt: string
}

let readerPromise: Promise<ReaderModel> | null = null
let databaseFailureReported = false

export default class SecurityMailContextService {
  async describe(request: HttpContext['request']): Promise<SecurityMailContext> {
    const ipAddress = request.ip()
    return {
      ipAddress: isIP(ipAddress) ? ipAddress : 'Nieznany',
      approximateLocation: await this.approximateLocation(ipAddress),
      userAgent: SecurityEventService.safeText(
        request.header('user-agent') ?? 'Nieznana przeglądarka',
        160
      ),
      occurredAt: DateTime.now().setZone(env.get('APP_TIMEZONE')).toFormat('dd.LL.yyyy HH:mm:ss'),
    }
  }

  private async approximateLocation(ipAddress: string): Promise<string> {
    const databasePath = env.get('GEOIP_CITY_DB_PATH')?.trim()
    if (!databasePath || !isIP(ipAddress)) return 'Niedostępna'
    let reader: ReaderModel
    try {
      readerPromise ??= Reader.open(app.makePath(databasePath), { watchForUpdates: true })
      reader = await readerPromise
    } catch (error) {
      readerPromise = null
      this.reportDatabaseFailure(error)
      return 'Niedostępna'
    }
    try {
      const result = reader.city(ipAddress)
      databaseFailureReported = false
      const city = result.city?.names?.en
      const country = result.country?.names?.en
      const parts = [city, country]
        .filter((part): part is string => Boolean(part))
        .map((part) => SecurityEventService.safeText(part, 80))
      return parts.length ? parts.join(', ') : 'Niedostępna'
    } catch (error) {
      if (!(error instanceof AddressNotFoundError)) {
        readerPromise = null
        this.reportDatabaseFailure(error)
      }
      return 'Niedostępna'
    }
  }

  private reportDatabaseFailure(error: unknown) {
    if (databaseFailureReported) return
    databaseFailureReported = true
    logger.warn(
      {
        event: 'geoip_database_unavailable',
        reason: error instanceof Error ? error.name : 'unknown',
      },
      'Nie udało się odczytać lokalnej bazy GeoIP; lokalizacja w e-mailu będzie niedostępna'
    )
  }
}
