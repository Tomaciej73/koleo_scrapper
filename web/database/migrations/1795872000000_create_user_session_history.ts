import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.createTable('user_session_history', (table) => {
      table.increments('id')
      table.integer('user_id').unsigned().notNullable().references('users.id').onDelete('CASCADE')
      table.string('session_hash', 24).notNullable().unique()
      table.string('ip_hash', 24).notNullable()
      table.string('user_agent', 200).notNullable()
      table.timestamp('created_at').notNullable()
      table.timestamp('last_seen_at').notNullable()
      table.timestamp('ended_at').nullable()
      table.string('end_reason', 32).nullable()
      table.index(['user_id', 'created_at'])
      table.index('last_seen_at')
    })
  }

  async down() {
    this.schema.dropTable('user_session_history')
  }
}
