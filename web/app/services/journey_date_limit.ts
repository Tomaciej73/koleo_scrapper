import env from '#start/env'
import type { DateTime } from 'luxon'
import type { PriceProviderName } from '#services/connection_search_service'

export function journeyDateLimit(provider: PriceProviderName, today: DateTime) {
  const { label, days, note } = {
    demo: { label: 'Demo', days: env.get('TICKET_SALES_MAX_ADVANCE_DAYS') ?? 90, note: '' },
    koleo: {
      label: 'KOLEO',
      days: env.get('KOLEO_TICKET_SALES_MAX_ADVANCE_DAYS') ?? 30,
      note: 'Koleje Śląskie rozpoczynają przedsprzedaż 14 dni przed odjazdem.',
    },
    cd: {
      label: 'ČD',
      days: env.get('CD_TICKET_SALES_MAX_ADVANCE_DAYS') ?? 180,
      note: 'Dostępność cen zależy od połączenia i otwarcia rezerwacji.',
    },
    flixbus: {
      label: 'FlixBus',
      days: env.get('FLIXBUS_TICKET_SALES_MAX_ADVANCE_DAYS'),
      note: 'Dostępne daty zależą od trasy i opublikowanego rozkładu.',
    },
  }[provider]

  const latestDate = days === undefined ? null : today.plus({ days })
  const searchMode = provider === 'demo' ? 'trybie demo' : label
  const limit =
    days === undefined ? '' : `W ${searchMode} można wyszukiwać maksymalnie ${days} dni naprzód.`
  return {
    provider,
    optionLabel: provider === 'demo' ? label : `${label} · ${provider === 'cd' ? 'CZK' : 'PLN'}`,
    latestDate,
    hint: `${limit} ${note}`.trim(),
  }
}
