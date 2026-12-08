import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'price_watches'
  private readonly existingKey = [
    'user_id',
    'provider',
    'origin',
    'destination',
    'travel_date',
    'departure_time',
  ]
  private readonly journeyIndex = 'price_watches_journey_unique'

  async up() {
    this.schema.alterTable(this.tableName, (table) => {
      table.string('origin_provider_station_id', 73).nullable()
      table.string('destination_provider_station_id', 73).nullable()
      table.timestamp('scheduled_departure_at').nullable()
      table.string('journey_key', 80).notNullable().defaultTo('')
      table.dropUnique(this.existingKey)
      table.unique([...this.existingKey, 'journey_key'], { indexName: this.journeyIndex })
    })
  }

  async down() {
    this.defer(async (db) => {
      const flixBusWatch = await db
        .from(this.tableName)
        .select('id')
        .where('provider', 'flixbus')
        .first()
      if (flixBusWatch)
        throw new Error('Najpierw zabezpiecz obserwacje FlixBus przed cofnięciem migracji.')
    })
    this.schema.alterTable(this.tableName, (table) => {
      table.dropUnique([], this.journeyIndex)
      table.unique(this.existingKey)
      table.dropColumns(
        'origin_provider_station_id',
        'destination_provider_station_id',
        'scheduled_departure_at',
        'journey_key'
      )
    })
  }
}
