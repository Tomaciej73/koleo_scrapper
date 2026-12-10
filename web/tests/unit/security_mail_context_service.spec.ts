import SecurityMailContextService, {
  formatGeoIpLocation,
} from '#services/security_mail_context_service'
import { http } from '#config/app'
import { RequestFactory } from '@adonisjs/core/factories/http'
import type { HttpContext } from '@adonisjs/core/http'
import { test } from '@japa/runner'
import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import proxyAddr from 'proxy-addr'

test.group('Security mail context', () => {
  test('uses a validated client IP and marks unavailable local geolocation honestly', async ({
    assert,
  }) => {
    const request = {
      ip: () => '::ffff:203.0.113.42',
      header: () => 'Test Browser\nInjected: value',
    } as unknown as HttpContext['request']
    const context = await new SecurityMailContextService().describe(request)

    assert.equal(context.ipAddress, '203.0.113.42')
    assert.equal(context.approximateLocation, 'Niedostępna')
    assert.equal(context.userAgent, 'Nieznana przeglądarka')
    assert.match(context.occurredAt, /^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}:\d{2}$/)
  })

  test('uses the trusted proxy client IP and displays a short browser name', async ({ assert }) => {
    const socket = new Socket()
    Object.defineProperty(socket, 'remoteAddress', { value: '172.18.0.1' })
    const incoming = new IncomingMessage(socket)
    incoming.url = '/'
    incoming.headers = {
      'x-forwarded-for': '203.0.113.42',
      'user-agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/159.0.0.0 Safari/537.36',
    }

    const contextService = new SecurityMailContextService()
    const contextWithProxies = (proxies: string[]) =>
      contextService.describe(
        new RequestFactory()
          .merge({ req: incoming, config: { ...http, trustProxy: proxyAddr.compile(proxies) } })
          .create()
      )

    const trusted = await contextWithProxies(['loopback', '172.18.0.1'])
    assert.equal(trusted.ipAddress, '203.0.113.42')
    assert.equal(trusted.userAgent, 'Chrome 159 (Windows)')

    const untrusted = await contextWithProxies(['loopback'])
    assert.equal(untrusted.ipAddress, '172.18.0.1')
  })

  test('displays the country in Polish and preserves the city from GeoIP', ({ assert }) => {
    const country = {
      isoCode: 'CZ',
      geonameId: 3077311,
      isInEuropeanUnion: true,
      names: { en: 'Czechia' },
    }
    const city = { geonameId: 3078610, names: { en: 'Brno' } }
    assert.equal(formatGeoIpLocation({ city, country }), 'Czechy, Brno')
    assert.equal(formatGeoIpLocation({ country }), 'Czechy')
    assert.equal(formatGeoIpLocation({}), 'Niedostępna')
  })
})
