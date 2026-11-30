import AlertOutbox from '#models/alert_outbox'
import type { DateTime } from 'luxon'

export interface AlertDeliveryHistoryItem {
  id: number
  channelLabel: string
  alertLabel: string
  statusLabel: string
  statusKind: 'ok' | 'pending' | 'error' | 'muted'
  detail: string
  occurredAt: DateTime
  nextAttemptAt: DateTime | null
  attemptCount: number
}

export default class AlertDeliveryHistoryService {
  async forWatches(userId: number, watchIds: number[], limit: number) {
    const entries = await Promise.all(
      watchIds.map(async (watchId) => {
        const alerts = await AlertOutbox.query()
          .select(
            'id',
            'alertType',
            'channel',
            'status',
            'attemptCount',
            'availableAt',
            'createdAt',
            'updatedAt',
            'sentAt',
            'lastError'
          )
          .where('userId', userId)
          .where('priceWatchId', watchId)
          .orderBy('createdAt', 'desc')
          .orderBy('id', 'desc')
          .limit(limit)

        return [watchId, alerts.map((alert) => this.present(alert))] as const
      })
    )
    return new Map(entries)
  }

  private present(alert: AlertOutbox): AlertDeliveryHistoryItem {
    const cancelled =
      alert.status === 'cancelled' ||
      (alert.status === 'failed' &&
        (alert.lastError === 'Kanał powiadomień został zmieniony.' ||
          alert.lastError === 'Zasada alertu została zmieniona.' ||
          alert.lastError === 'Numer telefonu został usunięty.'))
    const channelLabel = alert.channel === 'sms' ? 'SMS' : 'E-mail'
    const alertLabel = alert.alertType === 'availability' ? 'Dostępność biletu' : 'Zmiana ceny'
    if (cancelled) {
      return {
        id: alert.id,
        channelLabel,
        alertLabel,
        statusLabel: 'Anulowano',
        statusKind: 'muted',
        detail: 'Powiadomienie anulowano po zmianie ustawień konta lub obserwacji.',
        occurredAt: alert.updatedAt ?? alert.createdAt,
        nextAttemptAt: null,
        attemptCount: alert.attemptCount,
      }
    }
    if (alert.status === 'sent') {
      return {
        id: alert.id,
        channelLabel,
        alertLabel,
        statusLabel: 'Przekazano',
        statusKind: 'ok',
        detail: `Wiadomość przyjęła ${alert.channel === 'sms' ? 'bramka SMS' : 'bramka pocztowa'}. Nie oznacza to potwierdzenia odbioru.`,
        occurredAt: alert.sentAt ?? alert.updatedAt ?? alert.createdAt,
        nextAttemptAt: null,
        attemptCount: alert.attemptCount,
      }
    }
    if (alert.status === 'failed') {
      return {
        id: alert.id,
        channelLabel,
        alertLabel,
        statusLabel: 'Nie udało się',
        statusKind: 'error',
        detail: this.failureDetail(alert),
        occurredAt: alert.updatedAt ?? alert.createdAt,
        nextAttemptAt: null,
        attemptCount: alert.attemptCount,
      }
    }
    if (alert.status === 'retry') {
      return {
        id: alert.id,
        channelLabel,
        alertLabel,
        statusLabel: 'Ponowna próba',
        statusKind: 'pending',
        detail: this.failureDetail(alert),
        occurredAt: alert.updatedAt ?? alert.createdAt,
        nextAttemptAt: alert.availableAt,
        attemptCount: alert.attemptCount,
      }
    }
    return {
      id: alert.id,
      channelLabel,
      alertLabel,
      statusLabel: alert.status === 'processing' ? 'Wysyłanie' : 'W kolejce',
      statusKind: 'pending',
      detail: 'Powiadomienie czeka na przekazanie dostawcy.',
      occurredAt: alert.createdAt,
      nextAttemptAt: null,
      attemptCount: alert.attemptCount,
    }
  }

  private failureDetail(alert: AlertOutbox) {
    if (alert.lastError === 'Numer telefonu do alertu SMS nie jest już potwierdzony.') {
      return 'Numer telefonu nie jest już potwierdzony. Potwierdź go w ustawieniach konta.'
    }
    if (alert.lastError === 'Powiadomienia e-mail są wyłączone.') {
      return 'Wysyłka e-mail jest wyłączona przez administratora.'
    }
    return `Dostawca ${alert.channel === 'sms' ? 'SMS' : 'poczty'} nie przyjął wiadomości. Jeśli problem się powtarza, skontaktuj się z administratorem.`
  }
}
