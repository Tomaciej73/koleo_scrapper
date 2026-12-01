import edge from 'edge.js'
import { addCollection, edgeIconify } from 'edge-iconify'
import lucideIcons from '@iconify-json/lucide/icons.json' with { type: 'json' }
import { formatPrice, formatPriceWithConversion } from '#services/price_format_service'

edge.use(edgeIconify)
addCollection(lucideIcons)

edge.global('formatPrice', formatPrice)
edge.global('formatPriceWithConversion', formatPriceWithConversion)

edge.global('formatDuration', (durationMinutes: number) => {
  const hours = Math.floor(durationMinutes / 60)
  const minutes = durationMinutes % 60
  return `${hours} godz. ${minutes} min`
})

const polishPluralRules = new Intl.PluralRules('pl')
edge.global('formatChanges', (changes: number) => {
  if (changes === 0) return 'bez przesiadek'
  const form = polishPluralRules.select(changes)
  const noun = form === 'one' ? 'przesiadka' : form === 'few' ? 'przesiadki' : 'przesiadek'
  return `${changes} ${noun}`
})
