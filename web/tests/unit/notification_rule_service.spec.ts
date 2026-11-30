import {
  resolveNotificationRule,
  selectNotificationTrigger,
} from '#services/notification_rule_service'
import { test } from '@japa/runner'

const state = {
  priceChanged: false,
  priceDropped: false,
  targetReached: false,
  exchangeRateTargetReached: false,
  becameAvailable: false,
}

test.group('Notification rules', () => {
  test('keeps the original rule for existing or unknown database values', ({ assert }) => {
    assert.equal(resolveNotificationRule('all_changes'), 'all_changes')
    assert.equal(resolveNotificationRule('unknown'), 'all_changes')
    assert.equal(
      selectNotificationTrigger('all_changes', { ...state, priceChanged: true }),
      'price_change'
    )
  })

  test('alerts only on a drop in drops-only mode', ({ assert }) => {
    assert.isNull(
      selectNotificationTrigger('drops_only', { ...state, priceChanged: true, targetReached: true })
    )
    assert.equal(
      selectNotificationTrigger('drops_only', { ...state, priceChanged: true, priceDropped: true }),
      'price_change'
    )
  })

  test('alerts only when the target is newly met in target-only mode', ({ assert }) => {
    assert.isNull(selectNotificationTrigger('target_only', { ...state, priceDropped: true }))
    assert.equal(
      selectNotificationTrigger('target_only', { ...state, targetReached: true }),
      'target_reached'
    )
    assert.equal(
      selectNotificationTrigger('target_only', {
        ...state,
        targetReached: true,
        exchangeRateTargetReached: true,
      }),
      'exchange_rate_target_reached'
    )
  })

  test('alerts only when an unavailable ticket becomes available', ({ assert }) => {
    assert.isNull(selectNotificationTrigger('availability', { ...state, priceDropped: true }))
    assert.equal(
      selectNotificationTrigger('availability', { ...state, becameAvailable: true }),
      'availability'
    )
  })
})
