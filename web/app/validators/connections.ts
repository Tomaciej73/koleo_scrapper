import vine from '@vinejs/vine'
import { priceProviders } from '#services/connection_search_service'
import { flixBusStationIdPattern } from '#services/flixbus_service'

const datePattern = /^\d{4}-\d{2}-\d{2}$/
const timePattern = /^([01]\d|2[0-3]):[0-5]\d$/
const stationId = () =>
  vine.union([
    vine.union.if(
      (value) => typeof value === 'string' && flixBusStationIdPattern.test(value),
      vine.string().toLowerCase()
    ),
    vine.union.else(vine.number().withoutDecimals().positive()),
  ])

export const connectionSearchValidator = vine.create({
  provider: vine.enum(priceProviders).optional(),
  origin: vine.string().trim().minLength(2).maxLength(120),
  originStationId: stationId(),
  destination: vine.string().trim().minLength(2).maxLength(120),
  destinationStationId: stationId(),
  travelDate: vine.string().regex(datePattern),
  departureTime: vine.string().regex(timePattern).optional(),
  onlyDirect: vine.boolean().optional(),
})

export const priceWatchValidator = vine.create({
  notificationChannel: vine.enum(['email', 'sms', 'both'] as const).optional(),
  notificationRule: vine
    .enum(['all_changes', 'drops_only', 'target_only', 'availability'] as const)
    .optional(),
  provider: vine.enum(priceProviders).optional(),
  origin: vine.string().trim().minLength(2).maxLength(120),
  originStationId: stationId(),
  destination: vine.string().trim().minLength(2).maxLength(120),
  destinationStationId: stationId(),
  travelDate: vine.string().regex(datePattern),
  departureTime: vine.string().regex(timePattern),
  arrivalTime: vine.string().regex(timePattern).optional(),
  arrivalDate: vine.string().regex(datePattern).optional(),
  connectionUuid: vine.string().trim().minLength(1).maxLength(80),
  trainName: vine.string().trim().maxLength(255).optional(),
  priceCents: vine.number().min(0).optional(),
  ticketAvailability: vine.enum(['available', 'unavailable', 'unknown'] as const).optional(),
  availabilityMessage: vine.string().trim().maxLength(500).optional(),
  targetPrice: vine.number().positive().optional(),
  checkIntervalMinutes: vine.number().withoutDecimals().min(1).max(10_080).optional(),
})

export const priceWatchIntervalValidator = vine.create({
  checkIntervalMinutes: vine.number().withoutDecimals().min(1).max(10_080),
})

export const priceWatchSettingsValidator = vine.create({
  notificationChannel: vine.enum(['email', 'sms', 'both'] as const).optional(),
  notificationRule: vine
    .enum(['all_changes', 'drops_only', 'target_only', 'availability'] as const)
    .optional(),
  targetPrice: vine.number().min(0),
  checkIntervalMinutes: vine.number().withoutDecimals().min(1).max(10_080),
})

export const priceWatchStatusValidator = vine.create({
  status: vine.enum(['active', 'paused'] as const),
})
