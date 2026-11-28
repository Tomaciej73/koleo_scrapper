import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  async up() {
    this.schema.createTable('totp_recovery_disclosures', (table) => {
      table.integer('user_id').unsigned().primary().references('users.id').onDelete('CASCADE')
      table.text('encrypted_codes').notNullable()
      table.string('session_hash', 64).nullable()
      table.integer('stage').notNullable().defaultTo(0)
      table.boolean('copied').notNullable().defaultTo(false)
      table.timestamp('expires_at').notNullable()
      table.timestamp('created_at').notNullable()
      table.index('expires_at')
    })
  }

  async down() {
    this.schema.dropTable('totp_recovery_disclosures')
  }
}
