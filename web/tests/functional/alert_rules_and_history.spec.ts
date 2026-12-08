import AlertOutbox from '#models/alert_outbox'
import PriceWatch from '#models/price_watch'
import PriceObservation from '#models/price_observation'
import User from '#models/user'
import ConnectionSearchService, { type ConnectionResult } from '#services/connection_search_service'
import PriceAlertService from '#services/price_alert_service'
import AlertOutboxService from '#services/alert_outbox_service'
import testUtils from '@adonisjs/core/services/test_utils'
import mail from '@adonisjs/mail/services/main'
import db from '@adonisjs/lucid/services/db'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

const travelDate = () => DateTime.now().setZone('Europe/Warsaw').plus({ days: 2 }).toISODate()!

function connection(
  date: string,
  priceCents: number | null,
  availability: 'available' | 'unavailable'
): ConnectionResult {
  return {
    uuid: 'demo-notification-rule',
    departure: '14:54',
    departureMinutes: 894,
    departureDate: date,
    arrival: '20:01',
    arrivalDate: date,
    arrivalDateLabel: DateTime.fromISO(date).toFormat('dd.LL.yyyy'),
    arrivalDayOffset: 0,
    durationMinutes: 307,
    trains: 'Pociąg testowy',
    changes: 0,
    priceCents,
    purchasable: availability === 'available',
    ticketAvailability: availability,
    availabilityMessage: null,
    provider: 'demo',
  }
}

async function createWatch(
  user: User,
  rule: 'all_changes' | 'drops_only' | 'target_only' | 'availability',
  initialPrice: number | null,
  targetPriceCents: number | null = null
) {
  return PriceWatch.create({
    userId: user.id,
    provider: 'demo',
    origin: 'Wrocław Główny',
    originStationId: 1,
    destination: 'Olsztyn Główny',
    destinationStationId: 4,
    travelDate: DateTime.fromISO(travelDate()),
    departureTime: '14:54',
    connectionUuid: 'demo-notification-rule',
    notificationChannel: 'email',
    notificationDestination: user.email,
    notificationRule: rule,
    lastPriceCents: initialPrice,
    targetPriceCents,
    targetPriceCurrency: 'PLN',
    lastTicketAvailability: rule === 'availability' ? 'unavailable' : 'available',
    status: 'active',
  })
}

test.group('Alert rules and delivery history', (group) => {
  group.setup(() => testUtils.db().migrate())
  group.each.setup(() => testUtils.db().truncate())
  group.each.setup(() => {
    mail.fake()
    return () => mail.restore()
  })

  test('notifies about drops but not increases in drops-only mode', async ({ assert }) => {
    const user = await User.create({
      fullName: 'Spadki',
      email: 'drops@example.test',
      password: 'Qa-Test-2026!',
    })
    const watch = await createWatch(user, 'drops_only', 10_000)
    let currentPrice = 12_000
    const originalSearch = ConnectionSearchService.prototype.search
    ConnectionSearchService.prototype.search = async () => [
      connection(travelDate(), currentPrice, 'available'),
    ]
    try {
      const increased = await new PriceAlertService().checkForUser(user.id)
      assert.equal(increased.priceIncreases, 1)
      assert.equal(increased.alertsQueued, 0)
      currentPrice = 9_000
      const dropped = await new PriceAlertService().checkForUser(user.id)
      assert.equal(dropped.priceDrops, 1)
      assert.equal(dropped.alertsQueued, 1)
      assert.equal(dropped.delivered, 1)
      assert.equal(
        await AlertOutbox.query()
          .where('priceWatchId', watch.id)
          .count('* as total')
          .then((rows) => Number(rows[0].$extras.total)),
        1
      )
    } finally {
      ConnectionSearchService.prototype.search = originalSearch
    }
  })

  test('rolls back the price and history on an outbox write failure and retries the alert', async ({
    assert,
  }) => {
    const user = await User.create({ email: 'retry-price@example.test', password: 'Qa-Test-2026!' })
    const watch = await createWatch(user, 'all_changes', 10_000)
    const originalSearch = ConnectionSearchService.prototype.search
    ConnectionSearchService.prototype.search = async () => [
      connection(travelDate(), 9_000, 'available'),
    ]
    try {
      await db.rawQuery(`
        CREATE TRIGGER test_fail_outbox_insert BEFORE INSERT ON alert_outbox
        BEGIN SELECT RAISE(ABORT, 'outbox write failed in test'); END
      `)
      const service = new PriceAlertService()
      try {
        const failed = await service.checkForUser(user.id)
        assert.equal(failed.errors, 1)
        assert.equal(failed.alertsQueued, 0)
        await watch.refresh()
        assert.equal(watch.lastPriceCents, 10_000)
        assert.isNotNull(watch.lastErrorAt)
        assert.lengthOf(await PriceObservation.query().where('priceWatchId', watch.id), 0)
        assert.lengthOf(await AlertOutbox.query().where('priceWatchId', watch.id), 0)
      } finally {
        await db.rawQuery('DROP TRIGGER test_fail_outbox_insert')
      }

      const retried = await service.checkForUser(user.id)
      assert.equal(retried.alertsQueued, 1)
      assert.equal(retried.delivered, 1)
      await watch.refresh()
      assert.equal(watch.lastPriceCents, 9_000)
      assert.lengthOf(await PriceObservation.query().where('priceWatchId', watch.id), 1)
      assert.lengthOf(await AlertOutbox.query().where('priceWatchId', watch.id), 1)
    } finally {
      ConnectionSearchService.prototype.search = originalSearch
    }
  })

  test('sends target-only alerts only when the price crosses the threshold', async ({ assert }) => {
    const user = await User.create({
      fullName: 'Próg',
      email: 'target-only@example.test',
      password: 'Qa-Test-2026!',
    })
    const watch = await createWatch(user, 'target_only', 12_000, 10_000)
    let currentPrice = 11_000
    const originalSearch = ConnectionSearchService.prototype.search
    ConnectionSearchService.prototype.search = async () => [
      connection(travelDate(), currentPrice, 'available'),
    ]
    try {
      const first = await new PriceAlertService().checkForUser(user.id)
      assert.equal(first.alertsQueued, 0)
      currentPrice = 10_000
      const reached = await new PriceAlertService().checkForUser(user.id)
      assert.equal(reached.alertsQueued, 1)
      currentPrice = 9_000
      const stillBelow = await new PriceAlertService().checkForUser(user.id)
      assert.equal(stillBelow.alertsQueued, 0)
      currentPrice = 12_000
      const above = await new PriceAlertService().checkForUser(user.id)
      assert.equal(above.alertsQueued, 0)
      currentPrice = 10_000
      const reachedAgain = await new PriceAlertService().checkForUser(user.id)
      assert.equal(reachedAgain.alertsQueued, 1)
      const alerts = await AlertOutbox.query().where('priceWatchId', watch.id)
      assert.lengthOf(alerts, 2)
      assert.isTrue(alerts.every((alert) => alert.subject.includes('próg')))
    } finally {
      ConnectionSearchService.prototype.search = originalSearch
    }
  })

  test('notifies about a newly available ticket even without an exact price', async ({
    assert,
  }) => {
    const user = await User.create({
      fullName: 'Dostępność',
      email: 'available@example.test',
      password: 'Qa-Test-2026!',
    })
    const watch = await createWatch(user, 'availability', null)
    let availability: 'available' | 'unavailable' = 'available'
    const originalSearch = ConnectionSearchService.prototype.search
    ConnectionSearchService.prototype.search = async () => [
      connection(travelDate(), null, availability),
    ]
    try {
      const first = await new PriceAlertService().checkForUser(user.id)
      await watch.refresh()
      assert.equal(first.alertsQueued, 1)
      assert.equal(first.delivered, 1)
      assert.isNotNull(watch.lastNotifiedAt)
      assert.isNull(watch.lastNotifiedPriceCents)
      assert.isNull(watch.availabilityAlertEventId)
      const unchanged = await new PriceAlertService().checkForUser(user.id)
      assert.equal(unchanged.alertsQueued, 0)
      availability = 'unavailable'
      const unavailable = await new PriceAlertService().checkForUser(user.id)
      assert.equal(unavailable.alertsQueued, 0)
      availability = 'available'
      const availableAgain = await new PriceAlertService().checkForUser(user.id)
      assert.equal(availableAgain.alertsQueued, 1)
      const alerts = await AlertOutbox.query().where('priceWatchId', watch.id)
      assert.lengthOf(alerts, 2)
      assert.isTrue(
        alerts.every((alert) => alert.alertType === 'availability' && alert.priceCents === null)
      )
    } finally {
      ConnectionSearchService.prototype.search = originalSearch
    }
  })

  test('shows only the owner safe delivery states and rejects a target-only rule without a threshold', async ({
    client,
    assert,
  }) => {
    const owner = await User.create({
      fullName: 'Właściciel',
      email: 'owner@example.test',
      password: 'Qa-Test-2026!',
    })
    const other = await User.create({
      fullName: 'Inny użytkownik',
      email: 'other@example.test',
      password: 'Qa-Test-2026!',
    })
    const watch = await createWatch(owner, 'all_changes', 10_000)
    const otherWatch = await createWatch(other, 'all_changes', 10_000)
    otherWatch.origin = 'Gdańsk Główny'
    await otherWatch.save()
    const queue = new AlertOutboxService()
    await queue.enqueuePriceAlert(watch, 11_000, 10_000, 'sent-test')
    await queue.processPending(owner.id)
    await queue.enqueuePriceAlert(watch, 10_000, 9_000, 'retry-test')
    const retry = await AlertOutbox.query()
      .where('priceWatchId', watch.id)
      .where('status', 'pending')
      .firstOrFail()
    retry.status = 'retry'
    retry.lastError = 'SMTP SECRET token and internal host'
    await retry.save()
    await queue.enqueuePriceAlert(otherWatch, 10_000, 8_000, 'other-test')

    const rejected = await client
      .post(`/favorites/${watch.id}/settings`)
      .redirects(0)
      .withSession({ authVersion: owner.authVersion })
      .loginAs(owner)
      .withCsrfToken()
      .form({ notificationRule: 'target_only', targetPrice: '0', checkIntervalMinutes: '30' })
    rejected.assertStatus(302)
    await watch.refresh()
    assert.equal(watch.notificationRule, 'all_changes')

    const page = await client
      .get('/favorites')
      .withSession({ authVersion: owner.authVersion })
      .loginAs(owner)
    page.assertStatus(200)
    page.assertTextIncludes('Historia powiadomień (2)')
    page.assertTextIncludes('Przekazano')
    page.assertTextIncludes('Ponowna próba')
    page.assertTextIncludes('Kolejna próba około')
    assert.notInclude(page.text(), retry.lastError!)
    assert.notInclude(page.text(), other.email)
    assert.notInclude(page.text(), 'Gdańsk Główny')

    const changed = await client
      .post(`/favorites/${watch.id}/settings`)
      .redirects(0)
      .withSession({ authVersion: owner.authVersion })
      .loginAs(owner)
      .withCsrfToken()
      .form({ notificationRule: 'drops_only', targetPrice: '0', checkIntervalMinutes: '30' })
    changed.assertStatus(302)
    await watch.refresh()
    await retry.refresh()
    assert.equal(watch.notificationRule, 'drops_only')
    assert.equal(retry.status, 'cancelled')
    const changedPage = await client
      .get('/favorites')
      .withSession({ authVersion: owner.authVersion })
      .loginAs(owner)
    changedPage.assertTextIncludes('Anulowano')
    changedPage.assertTextIncludes('tylko spadki ceny')
  })
})
