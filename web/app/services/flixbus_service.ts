import env from '#start/env'
import { createHash } from 'node:crypto'
import { DateTime } from 'luxon'
import {
  ConnectionSearchError,
  type ConnectionResult,
  type ConnectionSearchInput,
} from '#services/connection_search_service'

const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
export const flixBusStationIdPattern = new RegExp(`^${uuid}:${uuid}$`, 'i')
type FlixBusTrip = ConnectionResult & { scheduledDepartureAt: DateTime }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asCents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  const cents = Math.round(value * 100)
  return cents > 0 && cents <= 2_147_483_647 && Math.abs(value * 100 - cents) < 0.00001
    ? cents
    : null
}

export default class FlixBusService {
  private readonly searches = new Map<string, Promise<FlixBusTrip[]>>()

  static configured() {
    const timeoutMs = Number(env.get('FLIXBUS_REQUEST_TIMEOUT_MS'))
    return Boolean(
      env.get('FLIXBUS_ENABLED') &&
      FlixBusService.isHttpsEndpoint(env.get('FLIXBUS_STATIONS_URL')) &&
      FlixBusService.isHttpsEndpoint(env.get('FLIXBUS_SEARCH_URL')) &&
      Number.isSafeInteger(timeoutMs) &&
      timeoutMs > 0 &&
      timeoutMs <= 2_147_483_647
    )
  }

  private static isHttpsEndpoint(value: string | undefined) {
    const url = value && URL.parse(value)
    return Boolean(url && url.protocol === 'https:' && !url.username && !url.password)
  }

  async stations(query: string, limit: number, exactId?: string) {
    const cities = await this.request('stations', {
      q: query,
      lang: 'pl',
      country: 'pl',
      stations: 'true',
      flixbus_cities_only: 'true',
      is_train_only: 'false',
      popular_stations: 'false',
    })
    if (!Array.isArray(cities)) throw this.invalidResponse()
    const stations = new Map<string, { id: string; name: string; slug: null }>()
    for (const city of cities) {
      if (!isRecord(city) || typeof city.id !== 'string' || !Array.isArray(city.stations)) continue
      for (const row of city.stations) {
        if (!isRecord(row) || row.is_train !== false || typeof row.id !== 'string') continue
        const id = `${city.id}:${row.id}`.toLowerCase()
        if (
          !flixBusStationIdPattern.test(id) ||
          (exactId && id !== exactId) ||
          typeof row.name !== 'string'
        )
          continue
        const name = row.name.trim()
        if (!name || name.length > 120) continue
        stations.set(id, { id, name, slug: null })
        if (stations.size >= limit) return [...stations.values()]
      }
    }
    return [...stations.values()]
  }

  async search(input: ConnectionSearchInput) {
    const results = await this.trips(input)
    const now = DateTime.utc()
    return results
      .filter(
        (trip) =>
          trip.scheduledDepartureAt > now &&
          (!input.onlyDirect || trip.changes === 0) &&
          (!input.departureTime || trip.departure >= input.departureTime)
      )
      .slice(0, env.get('SEARCH_RESULT_LIMIT') ?? 20)
  }

  async trips(input: ConnectionSearchInput) {
    if (
      typeof input.originStationId !== 'string' ||
      typeof input.destinationStationId !== 'string' ||
      !flixBusStationIdPattern.test(input.originStationId) ||
      !flixBusStationIdPattern.test(input.destinationStationId)
    ) {
      throw new ConnectionSearchError('Wybierz przystanki FlixBus z podpowiedzi.', 'flixbusStops')
    }

    const origin = input.originStationId.toLowerCase()
    const destination = input.destinationStationId.toLowerCase()
    const key = JSON.stringify([origin, destination, input.travelDate])
    let pending = this.searches.get(key)
    if (!pending) {
      pending = this.loadTrips(origin, destination, input.travelDate)
      this.searches.set(key, pending)
    }
    try {
      return await pending
    } catch (error) {
      this.searches.delete(key)
      throw error
    }
  }

  private async loadTrips(origin: string, destination: string, date: string) {
    const [originCity, originStation] = origin.split(':')
    const [destinationCity, destinationStation] = destination.split(':')
    const body = await this.request('trips', {
      from_city_id: originCity,
      to_city_id: destinationCity,
      from_station_id: originStation,
      to_station_id: destinationStation,
      departure_date: DateTime.fromISO(date, { zone: 'utc' }).toFormat('dd.LL.yyyy'),
      search_by: 'stations',
      products: JSON.stringify({ adult: 1 }),
      currency: 'PLN',
      locale: 'pl',
      include_after_midnight_rides: '1',
      disable_distribusion_trips: '0',
      disable_global_trips: '0',
      disable_trips: '[]',
    })
    if (!isRecord(body) || !Array.isArray(body.trips)) throw this.invalidResponse()
    const brands = isRecord(body.brands) ? body.brands : {}
    const results = new Map<string, FlixBusTrip>()
    for (const group of body.trips) {
      if (!isRecord(group) || !isRecord(group.results)) throw this.invalidResponse()
      for (const row of Object.values(group.results)) {
        const trip = this.mapTrip(row, origin, destination, date, brands, body.currency)
        if (trip && !results.has(trip.uuid)) results.set(trip.uuid, trip)
      }
    }
    return [...results.values()].sort((a, b) => a.departureMinutes - b.departureMinutes)
  }

  private mapTrip(
    row: unknown,
    origin: string,
    destination: string,
    date: string,
    brands: Record<string, unknown>,
    responseCurrency: unknown
  ): FlixBusTrip | null {
    if (
      !isRecord(row) ||
      typeof row.uid !== 'string' ||
      !row.uid ||
      row.uid.length > 1024 ||
      row.provider !== 'flixbus' ||
      !Array.isArray(row.legs) ||
      row.legs.length === 0 ||
      !row.legs.every((leg: unknown) => this.isFlixBusLeg(leg, brands)) ||
      !isRecord(row.departure) ||
      !isRecord(row.arrival) ||
      this.locationId(row.departure) !== origin ||
      this.locationId(row.arrival) !== destination ||
      typeof row.departure.date !== 'string' ||
      typeof row.arrival.date !== 'string'
    ) {
      return null
    }

    if (
      !/(Z|[+-]\d{2}:\d{2})$/i.test(row.departure.date) ||
      !/(Z|[+-]\d{2}:\d{2})$/i.test(row.arrival.date)
    )
      return null
    const departure = DateTime.fromISO(row.departure.date, { setZone: true })
    const arrival = DateTime.fromISO(row.arrival.date, { setZone: true })
    if (
      !departure.isValid ||
      !arrival.isValid ||
      arrival < departure ||
      departure.toISODate() !== date
    ) {
      return null
    }

    const quote =
      isRecord(row.price) && (row.price.currency ?? responseCurrency ?? 'PLN') === 'PLN'
        ? row.price
        : null
    const fare = asCents(quote?.total)
    const total = asCents(quote?.total_with_platform_fee)
    const priceCents = total !== null && (fare === null || total >= fare) ? total : null
    const seats = isRecord(row.available) ? row.available.seats : null
    const restricted = isRecord(row.restrictions) && row.restrictions.sale_restriction === true
    const soldOut =
      seats === 0 || ['sold_out', 'unavailable', 'not_available'].includes(String(row.status))
    const purchasable = soldOut || restricted ? false : row.status === 'available' ? true : null
    const identity = JSON.stringify([row.uid, origin, destination, departure.toMillis()])
    return {
      uuid: `flixbus-${createHash('sha256').update(identity).digest('hex')}`,
      provider: 'flixbus',
      departure: departure.toFormat('HH:mm'),
      departureMinutes: departure.hour * 60 + departure.minute,
      departureDate: date,
      scheduledDepartureAt: departure.toUTC(),
      arrival: arrival.toFormat('HH:mm'),
      arrivalDate: arrival.toISODate()!,
      arrivalDateLabel: arrival.toFormat('dd.LL.yyyy'),
      arrivalDayOffset: Math.max(
        0,
        DateTime.fromISO(arrival.toISODate()!, { zone: 'utc' }).diff(
          DateTime.fromISO(date, { zone: 'utc' }),
          'days'
        ).days
      ),
      durationMinutes: Math.round(arrival.diff(departure, 'minutes').minutes),
      trains: 'FlixBus',
      changes: row.legs.length - 1,
      priceCents,
      serviceFeeCents: fare !== null && priceCents !== null ? priceCents - fare : null,
      purchasable,
      ticketAvailability:
        purchasable === true ? 'available' : purchasable === false ? 'unavailable' : 'unknown',
      availabilityMessage:
        priceCents === null ? 'FlixBus nie podał pełnej ceny w PLN z opłatą.' : null,
    }
  }

  private locationId(location: Record<string, unknown>) {
    if (typeof location.city_id !== 'string' || typeof location.station_id !== 'string') return null
    return `${location.city_id}:${location.station_id}`.toLowerCase()
  }

  private isFlixBusLeg(leg: unknown, brands: Record<string, unknown>) {
    if (
      !isRecord(leg) ||
      leg.means_of_transport !== 'bus' ||
      leg.is_marketplace === true ||
      typeof leg.brand_id !== 'string'
    )
      return false
    const brand = brands[leg.brand_id]
    return isRecord(brand) && brand.name === 'FlixBus'
  }

  private invalidResponse() {
    return new ConnectionSearchError(
      'Źródło FlixBus zwróciło nieprawidłową odpowiedź.',
      'flixbusResponse'
    )
  }

  private async request(type: 'stations' | 'trips', params: Record<string, string>) {
    if (!FlixBusService.configured()) {
      throw new ConnectionSearchError(
        'Źródło FlixBus nie jest skonfigurowane.',
        'flixbusNotConfigured'
      )
    }

    const url = new URL(
      env.get(type === 'stations' ? 'FLIXBUS_STATIONS_URL' : 'FLIXBUS_SEARCH_URL')!
    )
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    let response: Response
    try {
      response = await fetch(url, {
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(Number(env.get('FLIXBUS_REQUEST_TIMEOUT_MS'))),
        redirect: 'error',
      })
    } catch {
      throw new ConnectionSearchError(
        'Nie udało się połączyć ze źródłem FlixBus.',
        'flixbusTransport'
      )
    }

    if (!response.ok) {
      throw new ConnectionSearchError(
        'Źródło FlixBus jest chwilowo niedostępne.',
        'flixbusHttp',
        undefined,
        response.status
      )
    }
    const body: unknown = await response.json().catch(() => null)
    if (body === null) throw this.invalidResponse()
    return body
  }
}
