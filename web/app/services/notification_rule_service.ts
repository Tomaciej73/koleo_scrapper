import type { PriceAlertReason } from '#services/notification_service'

export type NotificationRule = 'all_changes' | 'drops_only' | 'target_only' | 'availability'
export type NotificationTrigger = PriceAlertReason | 'availability' | null

export function resolveNotificationRule(value: string): NotificationRule {
  return value === 'drops_only' || value === 'target_only' || value === 'availability'
    ? value
    : 'all_changes'
}

export function selectNotificationTrigger(
  rule: NotificationRule,
  state: {
    priceChanged: boolean
    priceDropped: boolean
    targetReached: boolean
    exchangeRateTargetReached: boolean
    becameAvailable: boolean
  }
): NotificationTrigger {
  if (rule === 'availability') return state.becameAvailable ? 'availability' : null
  if (rule === 'drops_only') return state.priceDropped ? 'price_change' : null
  if (rule === 'target_only') {
    if (!state.targetReached) return null
    return state.exchangeRateTargetReached ? 'exchange_rate_target_reached' : 'target_reached'
  }
  if (state.priceChanged) return 'price_change'
  if (!state.targetReached) return null
  return state.exchangeRateTargetReached ? 'exchange_rate_target_reached' : 'target_reached'
}
