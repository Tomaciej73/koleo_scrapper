import { passwordScrypt } from '#config/hash'
import { UserSchema } from '#database/schema'
import { PhcFormatter } from '@adonisjs/core/hash/phc_formatter'
import hash from '@adonisjs/core/services/hash'
import { compose } from '@adonisjs/core/helpers'
import { withAuthFinder } from '@adonisjs/auth/mixins/lucid'
import { beforeSave, column } from '@adonisjs/lucid/orm'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'

/**
 * User model represents a user in the application.
 * It extends UserSchema and includes authentication capabilities
 * through the withAuthFinder mixin.
 */
export default class User extends compose(UserSchema, withAuthFinder(hash)) {
  @beforeSave()
  static normalizeEmail(user: User) {
    if (user.$dirty.email && user.email) {
      user.email = user.email.trim().toLowerCase()
    }
    if (user.$dirty.pendingEmail && user.pendingEmail) {
      user.pendingEmail = user.pendingEmail.trim().toLowerCase()
    }
  }

  @column()
  authVersion = 1

  @column({ serializeAs: null })
  declare emailVerificationCodeHash: string | null

  @column({ serializeAs: null })
  declare pendingEmail: string | null

  @column({ serializeAs: null })
  declare phoneNumber: string | null

  @column.dateTime()
  declare phoneVerifiedAt: DateTime | null

  @column({ serializeAs: null })
  declare totpSecret: string | null

  @column({ serializeAs: null })
  declare totpLastCounter: number | null

  override async verifyPassword(plainPassword: string): Promise<boolean> {
    const stored = this.password
    const valid = await super.verifyPassword(plainPassword)
    if (!hash.isValidHash(stored) || !hash.needsReHash(stored)) return valid

    // A lower configured work factor must not downgrade an existing password.
    const { params } = new PhcFormatter().deserialize(stored)
    if (
      !params ||
      Number(params.n) > passwordScrypt.cost ||
      Number(params.r) > passwordScrypt.blockSize ||
      Number(params.p) > passwordScrypt.parallelization
    ) {
      return valid
    }

    // Also do current-cost work on a failed legacy check, like withAuthFinder
    // does for unknown accounts. Never persist an unverified password.
    const upgraded = await hash.make(plainPassword)
    if (!valid || !this.emailVerifiedAt) return valid

    // Bypass the model's beforeSave hashing hook. A concurrent reset or
    // account security change must win over the credential we just verified.
    const changed = await (this.$trx ?? db)
      .from('users')
      .where('id', this.id)
      .where('auth_version', this.authVersion)
      .where('password', stored)
      .update({ password: upgraded })
    if (!changed) return false

    this.password = upgraded
    this.$original.password = upgraded
    return true
  }

  /**
   * Get the user's initials from their full name or email.
   * Returns the first letter of first and last name if available,
   * otherwise returns the first two characters of the email username.
   */
  get initials() {
    const [first, last] = this.fullName ? this.fullName.split(' ') : this.email.split('@')
    if (first && last) {
      return `${first.charAt(0)}${last.charAt(0)}`.toUpperCase()
    }
    return `${first.slice(0, 2)}`.toUpperCase()
  }
}
