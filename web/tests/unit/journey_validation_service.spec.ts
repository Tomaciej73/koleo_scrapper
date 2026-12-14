import JourneyValidationService, {
  JourneyValidationError,
} from '#services/journey_validation_service'
import StationSearchService from '#services/station_search_service'
import env from '#start/env'
import { test } from '@japa/runner'
import { DateTime } from 'luxon'

const validInput = () => ({
  origin: 'Wrocław Główny',
  originStationId: 1,
  destination: 'Olsztyn Główny',
  destinationStationId: 4,
  travelDate: DateTime.now().setZone('Europe/Warsaw').plus({ days: 2 }).toISODate()!,
  departureTime: '14:54',
})

test.group('Journey validation service', () => {
  test('accepts a real future date and station identifiers from suggestions', async () => {
    await new JourneyValidationService().validate(validInput())
  })

  test('rejects a calendar date that does not exist', async ({ assert }) => {
    await assert.rejects(
      () =>
        new JourneyValidationService().validate({
          ...validInput(),
          travelDate: `${DateTime.now().year}-02-30`,
        }),
      JourneyValidationError
    )
  })

  test('rejects the same station and a date beyond the configured sales horizon', async ({
    assert,
  }) => {
    await assert.rejects(
      () =>
        new JourneyValidationService().validate({
          ...validInput(),
          destination: 'Wrocław Główny',
          destinationStationId: 1,
        }),
      /muszą być różne/
    )
    await assert.rejects(
      () =>
        new JourneyValidationService().validate({
          ...validInput(),
          travelDate: DateTime.now()
            .setZone(env.get('APP_TIMEZONE'))
            .plus({ days: env.get('TICKET_SALES_MAX_ADVANCE_DAYS')! + 1 })
            .toISODate()!,
        }),
      /maksymalnie/
    )
  })

  test('rejects a mismatched station name and identifier', async ({ assert }) => {
    await assert.rejects(
      () =>
        new JourneyValidationService().validate({
          ...validInput(),
          originStationId: 5,
        }),
      /listy podpowiedzi/
    )
  })

  test('applies the railway provider limit inclusively before looking up stations', async ({
    assert,
  }) => {
    const originalSearch = StationSearchService.prototype.search
    const originalMode = env.get('PRICE_PROVIDER')
    const selection = validInput()
    const today = DateTime.now().setZone(env.get('APP_TIMEZONE')).startOf('day')
    let queries = 0
    StationSearchService.prototype.search = async (name) => {
      queries += 1
      return [
        {
          id:
            name === selection.origin ? selection.originStationId : selection.destinationStationId,
          name,
          slug: null,
        },
      ]
    }

    try {
      env.set('PRICE_PROVIDER', 'koleo')
      const service = new JourneyValidationService()
      for (const [provider, days, label] of [
        ['koleo', 30, 'KOLEO'],
        ['cd', 180, 'ČD'],
      ] as const) {
        await service.validate({
          ...selection,
          provider,
          travelDate: today.plus({ days }).toISODate()!,
        })
        const previousQueries = queries
        await assert.rejects(
          () =>
            service.validate({
              ...selection,
              provider,
              travelDate: today.plus({ days: days + 1 }).toISODate()!,
            }),
          new RegExp(`${label} można wyszukiwać maksymalnie ${days} dni`)
        )
        assert.equal(queries, previousQueries)
      }
      assert.equal(queries, 4)
    } finally {
      StationSearchService.prototype.search = originalSearch
      env.set('PRICE_PROVIDER', originalMode)
      if (originalMode === undefined) delete process.env.PRICE_PROVIDER
    }
  })
})
