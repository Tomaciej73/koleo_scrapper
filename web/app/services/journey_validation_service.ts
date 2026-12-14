import StationSearchService from '#services/station_search_service'
import env from '#start/env'
import { DateTime } from 'luxon'
import {
  resolvePriceProvider,
  type JourneyStationId,
  type PriceProviderName,
} from '#services/connection_search_service'
import { flixBusStationIdPattern } from '#services/flixbus_service'
import { journeyDateLimit } from '#services/journey_date_limit'

export interface JourneySelection {
  provider?: PriceProviderName
  origin: string
  originStationId: JourneyStationId
  destination: string
  destinationStationId: JourneyStationId
  travelDate: string
  departureTime?: string
}

export class JourneyValidationError extends Error {}

export default class JourneyValidationService {
  async validate(input: JourneySelection) {
    const timezone = env.get('APP_TIMEZONE') ?? 'Europe/Warsaw'
    const now = DateTime.now().setZone(timezone)
    const travelDate = DateTime.fromFormat(input.travelDate, 'yyyy-MM-dd', {
      zone: timezone,
      setZone: true,
    })

    if (!travelDate.isValid || travelDate.toFormat('yyyy-MM-dd') !== input.travelDate) {
      throw new JourneyValidationError('Podaj prawidłową datę podróży.')
    }

    const today = now.startOf('day')
    if (travelDate < today) {
      throw new JourneyValidationError('Data podróży nie może być w przeszłości.')
    }
    const provider = resolvePriceProvider(input.provider)
    const dateLimit = journeyDateLimit(provider, today)
    if (dateLimit.latestDate && travelDate > dateLimit.latestDate) {
      throw new JourneyValidationError(
        `${dateLimit.hint} Wybierz datę do ${dateLimit.latestDate.toFormat('dd.MM.yyyy')} włącznie.`
      )
    }

    if (input.departureTime !== undefined && provider !== 'flixbus') {
      const departure = DateTime.fromFormat(
        `${input.travelDate} ${input.departureTime}`,
        'yyyy-MM-dd HH:mm',
        { zone: timezone, setZone: true }
      )
      if (
        !departure.isValid ||
        departure.toFormat('yyyy-MM-dd HH:mm') !== `${input.travelDate} ${input.departureTime}`
      ) {
        throw new JourneyValidationError('Podaj prawidłową godzinę odjazdu.')
      }
      if (departure < now.startOf('minute')) {
        throw new JourneyValidationError('Godzina odjazdu nie może być w przeszłości.')
      }
    }

    if (
      input.originStationId === input.destinationStationId ||
      this.normalize(input.origin) === this.normalize(input.destination)
    ) {
      throw new JourneyValidationError('Stacje początkowa i końcowa muszą być różne.')
    }

    const stations = new StationSearchService(provider)
    if (
      provider === 'flixbus' &&
      [input.originStationId, input.destinationStationId].some(
        (id) => typeof id !== 'string' || !flixBusStationIdPattern.test(id)
      )
    ) {
      throw new JourneyValidationError('Wybierz przystanki FlixBus z listy podpowiedzi.')
    }
    await Promise.all([
      this.validateStation(stations, input.origin, input.originStationId, 'początkową'),
      this.validateStation(stations, input.destination, input.destinationStationId, 'końcową'),
    ])
  }

  private async validateStation(
    service: StationSearchService,
    name: string,
    stationId: JourneyStationId,
    label: string
  ) {
    const matches = await service.search(
      name,
      typeof stationId === 'string' ? stationId : undefined
    )
    const exact = matches.some(
      (station) => station.id === stationId && this.normalize(station.name) === this.normalize(name)
    )
    if (!exact) {
      throw new JourneyValidationError(
        `Wybierz stację ${label} z listy podpowiedzi zamiast wpisywać dowolny tekst.`
      )
    }
  }

  private normalize(value: string) {
    return value
      .normalize('NFKD')
      .replace(/\p{Diacritic}/gu, '')
      .toLocaleLowerCase('pl-PL')
      .replaceAll('ł', 'l')
      .trim()
  }
}
