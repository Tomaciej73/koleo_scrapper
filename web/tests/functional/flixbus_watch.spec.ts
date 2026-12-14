import AlertOutbox from '#models/alert_outbox'
import PriceObservation from '#models/price_observation'
import PriceWatch from '#models/price_watch'
import User from '#models/user'
import PriceAlertService from '#services/price_alert_service'
import env from '#start/env'
import testUtils from '@adonisjs/core/services/test_utils'
import mail from '@adonisjs/mail/services/main'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

test.group('FlixBus watches', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())

  test('tracks each exact bus using the fee-inclusive fare and ignores partial or foreign prices', async ({
    client,
    assert,
  }) => {
    const user = await User.create({
      email: 'flixbus@example.test',
      password: 'Allowed-Test-Password-27!',
      emailVerifiedAt: DateTime.utc(),
    })
    // A published trip can be available past the former shared 90-day limit.
    const date = DateTime.now().setZone(env.get('APP_TIMEZONE')).plus({ days: 120 }).toISODate()!
    const origin = 'Brno (Grand Hotel)'
    const destination = 'Wrocław, Dworzec Autobusowy'
    const originCity = '423dba3a-baa4-439b-9121-08d4f05075a4'
    const destinationCity = '36e2be86-fc23-4c48-b03b-9414095ea2b1'
    const originStop = 'c0c789a4-f5fc-423e-b62e-d2bbeefe93de'
    const destinationStop = 'ddca0561-2db0-47c3-bcbf-659e221150db'
    const originId = `${originCity}:${originStop}`
    const destinationId = `${destinationCity}:${destinationStop}`
    const configs = {
      FLIXBUS_ENABLED: 'true',
      FLIXBUS_SEARCH_URL: 'https://flixbus.example.test/search',
      FLIXBUS_STATIONS_URL: 'https://flixbus.example.test/stations',
      FLIXBUS_REQUEST_TIMEOUT_MS: '1000',
    } as const
    const keys = Object.keys(configs) as Array<keyof typeof configs>
    const old = keys.map((key) => env.get(key))
    for (const key of keys) env.set(key, configs[key])

    mail.fake()
    const originalFetch = globalThis.fetch
    let tripRequests = 0
    let firstPrice: { total: number; total_with_platform_fee?: number; currency?: string } = {
      total: 102.99,
      total_with_platform_fee: 108.68,
    }
    const firstTrip = {
      uid: 'direct:first',
      provider: 'flixbus',
      status: 'available',
      available: { seats: 4 },
      legs: [{ brand_id: 'flix', means_of_transport: 'bus', is_marketplace: false }],
      departure: { city_id: originCity, station_id: originStop, date: `${date}T02:05:00+01:00` },
      arrival: {
        city_id: destinationCity,
        station_id: destinationStop,
        date: `${date}T06:25:00+01:00`,
      },
    }

    globalThis.fetch = async (input, init) => {
      const requestUrl = new URL(String(input))
      assert.equal(requestUrl.hostname, 'flixbus.example.test')
      assert.isNull(new Headers(init?.headers).get('x-api-key'))
      assert.equal(init?.redirect, 'error')
      if (requestUrl.pathname === '/stations') {
        return Response.json([
          { id: originCity, stations: [{ id: originStop, name: origin, is_train: false }] },
          {
            id: destinationCity,
            stations: [{ id: destinationStop, name: destination, is_train: false }],
          },
        ])
      }
      assert.equal(requestUrl.pathname, '/search')
      assert.equal(requestUrl.searchParams.get('currency'), 'PLN')
      assert.equal(requestUrl.searchParams.get('from_city_id'), originCity)
      assert.equal(requestUrl.searchParams.get('to_city_id'), destinationCity)
      assert.equal(requestUrl.searchParams.get('from_station_id'), originStop)
      assert.equal(requestUrl.searchParams.get('to_station_id'), destinationStop)
      assert.equal(requestUrl.searchParams.get('products'), '{"adult":1}')
      tripRequests += 1
      return Response.json({
        brands: { flix: { name: 'FlixBus' }, other: { name: 'Greyhound' } },
        trips: [
          {
            results: {
              first: { ...firstTrip, price: firstPrice },
              second: {
                ...firstTrip,
                uid: 'direct:second',
                price: { total: 114.31, total_with_platform_fee: 120, currency: 'PLN' },
              },
              other: {
                ...firstTrip,
                uid: 'direct:third-party',
                legs: [{ brand_id: 'other', means_of_transport: 'bus' }],
                price: { total: 1, total_with_platform_fee: 2, currency: 'PLN' },
              },
            },
          },
        ],
      })
    }

    const session = { authVersion: user.authVersion }
    const form = {
      provider: 'flixbus',
      origin,
      originStationId: originId,
      destination,
      destinationStationId: destinationId,
      travelDate: date,
      departureTime: '02:05',
    }
    try {
      const stops = await client
        .get('/stations/search')
        .qs({ provider: 'flixbus', q: 'Brno' })
        .withSession(session)
        .loginAs(user)
      stops.assertStatus(200)
      assert.equal(stops.body().stations[0].id, originId)

      const page = await client
        .post('/search')
        .form(form)
        .withCsrfToken()
        .withSession(session)
        .loginAs(user)
      page.assertStatus(200)
      page.assertTextIncludes('FlixBus · PLN')
      page.assertTextIncludes('Dostępne daty zależą od trasy i opublikowanego rozkładu.')
      page.assertTextIncludes('108,68')
      page.assertTextIncludes('W tym opłata 5,69')

      const ids = [
        ...page.text().matchAll(/name="connectionUuid"\s+value="(flixbus-[0-9a-f]{64})"/g),
      ].map((match) => match[1])
      assert.lengthOf(ids, 2)

      for (const connectionUuid of [...ids, ids[0]]) {
        const saved = await client
          .post('/favorites')
          .redirects(0)
          .form({
            ...form,
            connectionUuid,
            priceCents: 1,
            targetPrice: 100,
            notificationRule: 'target_only',
          })
          .withCsrfToken()
          .withSession(session)
          .loginAs(user)
        saved.assertStatus(302)
      }

      const watches = await PriceWatch.query().where('userId', user.id).orderBy('id')
      assert.lengthOf(watches, 2)
      assert.equal(watches[0].baselinePriceCents, 10_868)
      assert.equal(watches[0].originProviderStationId, originId)
      assert.equal(watches[0].scheduledDepartureAt?.toUTC().toFormat('HH:mm'), '01:05')
      assert.equal(watches[1].baselinePriceCents, 12_000)

      const beforeWorker = tripRequests
      firstPrice = { total: 89.31, currency: 'PLN' }
      const partialPriceCheck = await new PriceAlertService().checkForUser(user.id)
      assert.equal(partialPriceCheck.alertsQueued, 0)
      assert.equal(tripRequests, beforeWorker + 1)

      firstPrice = { total: 89.31, total_with_platform_fee: 95, currency: 'EUR' }
      const foreignPriceCheck = await new PriceAlertService().checkForUser(user.id)
      assert.equal(foreignPriceCheck.alertsQueued, 0)
      await watches[0].refresh()
      assert.equal(watches[0].lastPriceCents, 10_868)

      firstPrice = { ...firstPrice, currency: 'PLN' }
      const summary = await new PriceAlertService().checkForUser(user.id)
      assert.equal(summary.priceDrops, 1)
      assert.equal(summary.delivered, 1)
      const alert = await AlertOutbox.query().where('priceWatchId', watches[0].id).firstOrFail()
      assert.equal(alert.priceCents, 9_500)
      assert.include(alert.body, 'FlixBus - cena z opłatą za obsługę')
      const observations = await PriceObservation.query().where('priceWatchId', watches[0].id)
      assert.deepEqual(
        observations.map((observation) => observation.priceCents),
        [10_868, 9_500]
      )
    } finally {
      globalThis.fetch = originalFetch
      mail.restore()
      keys.forEach((key, index) => {
        env.set(key, old[index] === undefined ? undefined : String(old[index]))
        if (old[index] === undefined) delete process.env[key]
      })
    }
  })
})
