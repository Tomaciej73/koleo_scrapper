import SecurityMailContextService from '#services/security_mail_context_service'
import type { HttpContext } from '@adonisjs/core/http'
import { test } from '@japa/runner'

test.group('Security mail context', () => {
  test('uses a validated client IP and marks unavailable local geolocation honestly', async ({
    assert,
  }) => {
    const request = {
      ip: () => '203.0.113.42',
      header: () => 'Test Browser\nInjected: value',
    } as unknown as HttpContext['request']
    const context = await new SecurityMailContextService().describe(request)

    assert.equal(context.ipAddress, '203.0.113.42')
    assert.equal(context.approximateLocation, 'Niedostępna')
    assert.notInclude(context.userAgent, '\n')
    assert.match(context.occurredAt, /^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}:\d{2}$/)
  })
})
