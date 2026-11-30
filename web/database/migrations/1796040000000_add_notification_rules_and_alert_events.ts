import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.alterTable('price_watches', (table) => {
      table.string('notification_rule', 24).notNullable().defaultTo('all_changes')
      table.string('availability_alert_event_id', 36).nullable()
    })

    this.schema.alterTable('alert_outbox', (table) => {
      table.string('alert_type', 20).notNullable().defaultTo('price')
      table.integer('price_cents').unsigned().nullable().alter()
      table.integer('previous_price_cents').unsigned().nullable().alter()
      table.index(['price_watch_id', 'created_at'])
    })
  }

  async down() {
    this.schema.alterTable('alert_outbox', (table) => {
      table.dropIndex(['price_watch_id', 'created_at'])
      table.dropColumn('alert_type')
      table.integer('price_cents').unsigned().notNullable().alter()
      table.integer('previous_price_cents').unsigned().notNullable().alter()
    })

    this.schema.alterTable('price_watches', (table) => {
      table.dropColumn('notification_rule')
      table.dropColumn('availability_alert_event_id')
    })
  }
}
