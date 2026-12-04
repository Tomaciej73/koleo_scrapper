import { BaseSchema } from '@adonisjs/lucid/schema'

export default class extends BaseSchema {
  protected tableName = 'signup_verifications'

  async up() {
    this.schema.createTable(this.tableName, (table) => {
      table.uuid('id').primary()
      table.string('email', 254).notNullable()
      table.string('code_hash', 255).notNullable()
      table.bigInteger('sent_at_ms').notNullable()
      table.bigInteger('expires_at_ms').notNullable().index()
      table.integer('attempts').notNullable().defaultTo(0)
    })
  }

  async down() {
    this.schema.dropTable(this.tableName)
  }
}
