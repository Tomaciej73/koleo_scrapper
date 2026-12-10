import SecurityEventService from '#services/security_event_service'
import env from '#start/env'
import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import type { HttpContext } from '@adonisjs/core/http'
import { AddressNotFoundError, Reader } from '@maxmind/geoip2-node'
import type { City, ReaderModel } from '@maxmind/geoip2-node'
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
const countryNames = new Intl.DisplayNames('pl-PL', { type: 'region', fallback: 'none' })

const browsers = [
  ['Edge', /\b(?:Edg|EdgA|EdgiOS|Edge)\/(\d+)/i],
  ['Opera', /\b(?:OPR|OPiOS)\/(\d+)/i],
  ['Samsung Internet', /\bSamsungBrowser\/(\d+)/i],
  ['Firefox', /\b(?:Firefox|FxiOS)\/(\d+)/i],
  ['Chrome', /\b(?:Chrome|CriOS|Chromium)\/(\d+)/i],
  ['Safari', /\bVersion\/(\d+).*\bSafari\//i],
] as const

const platforms = [
  ['Android', /\bAndroid\b/i],
  ['iOS', /\b(?:iPhone|iPad|iPod)\b/i],
  ['Windows', /\bWindows\b/i],
  ['macOS', /\b(?:Macintosh|Mac OS X)\b/i],
  ['ChromeOS', /\bCrOS\b/i],
  ['Linux', /\bLinux\b/i],
] as const

function describeBrowser(header: string): string {
  const userAgent = SecurityEventService.safeText(header, 512)
  const platform = platforms.find(([, pattern]) => pattern.test(userAgent))?.[0]
  for (const [browser, pattern] of browsers) {
    const version = pattern.exec(userAgent)?.[1]
    if (version) return platform ? `${browser} ${version} (${platform})` : `${browser} ${version}`
  }
  return platform ? `Nieznana przeglądarka (${platform})` : 'Nieznana przeglądarka'
}

export function formatGeoIpLocation(result: Pick<City, 'city' | 'country'>): string {
  const city = result.city?.names?.en
  const isoCode = result.country?.isoCode
  const translatedCountry = isoCode && /^[A-Z]{2}$/.test(isoCode) ? countryNames.of(isoCode) : null
  const country = translatedCountry || result.country?.names?.en
  const location = [country, city]
    .map((part) => SecurityEventService.safeText(part ?? '', 80))
    .filter(Boolean)
    .join(', ')
  return location || 'Niedostępna'
}

export default class SecurityMailContextService {
  async describe(request: HttpContext['request']): Promise<SecurityMailContext> {
    const ipAddress = (request.ip() ?? '').replace(/^::ffff:(?=\d+\.)/i, '')
    return {
      ipAddress: isIP(ipAddress) ? ipAddress : 'Nieznany',
      approximateLocation: await this.approximateLocation(ipAddress),
      userAgent: describeBrowser(request.header('user-agent') ?? ''),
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
      return formatGeoIpLocation(result)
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
