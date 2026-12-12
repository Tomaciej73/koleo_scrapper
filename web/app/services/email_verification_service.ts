import type User from '#models/user'
import PriceWatch from '#models/price_watch'
import PasswordResetToken from '#models/password_reset_token'
import UserModel from '#models/user'
import NotificationService from '#services/notification_service'
import env from '#start/env'
import hash from '@adonisjs/core/services/hash'
import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { randomInt } from 'node:crypto'
import { DateTime } from 'luxon'

export const EMAIL_VERIFICATION_SESSION_KEY = 'pendingEmailVerificationUserId'

export type VerificationResult =
  'verified' | 'email_changed' | 'conflict' | 'invalid' | 'expired' | 'locked'

export class EmailVerificationDeliveryError extends Error {}

class EmailAddressConflict extends Error {}
class EmailChallengeReplaced extends Error {}

const emailChangeHashPrefix = 'change:'
const clearedCode = {
  email_verification_code_hash: null,
  email_verification_expires_at: null,
  email_verification_sent_at: null,
  email_verification_attempts: 0,
}

function isEmailConflict(error: unknown) {
  return (
    error instanceof EmailAddressConflict ||
    ['SQLITE_CONSTRAINT_UNIQUE', '23505'].includes((error as { code?: string })?.code ?? '')
  )
}

export function emailVerificationCodeLength() {
  return Math.trunc(Math.min(8, Math.max(6, env.get('EMAIL_VERIFICATION_CODE_LENGTH') ?? 6)))
}

export function emailVerificationCooldownSeconds() {
  return Math.max(1, env.get('EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS') ?? 60)
}

export default class EmailVerificationService {
  async issueCode(user: User, options: { pendingEmail?: string; enforceCooldown?: boolean } = {}) {
    const now = DateTime.now()
    const cooldownSeconds = emailVerificationCooldownSeconds()

    if (options.enforceCooldown && user.emailVerificationSentAt) {
      const elapsedSeconds = now.diff(user.emailVerificationSentAt, 'seconds').seconds
      if (elapsedSeconds < cooldownSeconds) {
        return {
          status: 'cooldown' as const,
          retryAfterSeconds: Math.ceil(cooldownSeconds - elapsedSeconds),
        }
      }
    }

    const codeLength = emailVerificationCodeLength()
    const code = randomInt(0, 10 ** codeLength)
      .toString()
      .padStart(codeLength, '0')
    const validForMinutes = Math.max(1, env.get('EMAIL_VERIFICATION_CODE_TTL_MINUTES') ?? 10)
    const pendingEmail = options.pendingEmail ?? user.pendingEmail
    const destination = pendingEmail ?? user.email
    const codeHash = pendingEmail
      ? emailChangeHashPrefix +
        (await hash.use('verification').make(JSON.stringify([destination, code])))
      : await hash.use('verification').make(code)
    const client = db.connection()
    const dateFormat = client.dialect.dateTimeFormat
    const issuedAt = DateTime.now()
    const values = {
      pending_email: pendingEmail,
      email_verification_code_hash: codeHash,
      email_verification_expires_at: issuedAt
        .plus({ minutes: validForMinutes })
        .toFormat(dateFormat),
      email_verification_sent_at: issuedAt.toFormat(dateFormat),
      email_verification_attempts: 0,
      updated_at: issuedAt.toFormat(dateFormat),
    }

    try {
      await db.transaction(async (trx) => {
        if (options.pendingEmail) {
          await trx
            .from('users')
            .where('pending_email', options.pendingEmail)
            .whereNot('id', user.id)
            .where((query) =>
              query
                .whereNull('email_verification_expires_at')
                .orWhere('email_verification_expires_at', '<=', values.updated_at)
            )
            .update({ ...clearedCode, pending_email: null, updated_at: values.updated_at })
        }
        const updated = await this.currentChallenge(trx, user).update(values)
        if (!updated) throw new EmailChallengeReplaced()
      })
    } catch (error) {
      if (error instanceof EmailChallengeReplaced) return { status: 'stale' as const }
      if (isEmailConflict(error)) return { status: 'conflict' as const }
      throw error
    }

    try {
      const notification = await new NotificationService().sendEmailVerification(
        destination,
        code,
        validForMinutes,
        pendingEmail ? 'email_change' : 'signup'
      )

      if (!notification.delivered) {
        throw new EmailVerificationDeliveryError(notification.reason)
      }
    } catch (error) {
      await client
        .from('users')
        .where('id', user.id)
        .where('email_verification_code_hash', codeHash)
        .update({ ...clearedCode, updated_at: DateTime.now().toFormat(dateFormat) })

      if (error instanceof EmailVerificationDeliveryError) {
        throw error
      }
      throw new EmailVerificationDeliveryError('Nie udało się wysłać kodu aktywacyjnego.')
    }

    return { status: 'sent' as const }
  }

  async verifyCode(user: User, code: string): Promise<VerificationResult> {
    const maxAttempts = Math.max(1, env.get('EMAIL_VERIFICATION_MAX_ATTEMPTS') ?? 5)
    const { pendingEmail, emailVerificationCodeHash } = user

    if (user.emailVerificationAttempts >= maxAttempts) {
      return 'locked'
    }

    if (
      !emailVerificationCodeHash ||
      !user.emailVerificationExpiresAt ||
      user.emailVerificationExpiresAt <= DateTime.now() ||
      (pendingEmail && !emailVerificationCodeHash.startsWith(emailChangeHashPrefix))
    ) {
      return 'expired'
    }

    const valid = pendingEmail
      ? await hash
          .use('verification')
          .verify(
            emailVerificationCodeHash.slice(emailChangeHashPrefix.length),
            JSON.stringify([pendingEmail, code])
          )
      : await hash.use('verification').verify(emailVerificationCodeHash, code)
    const claim = (client: QueryClientContract, now: string) =>
      this.currentChallenge(client, user)
        .where('email_verification_expires_at', '>', now)
        .where('email_verification_attempts', '<', maxAttempts)
    if (!valid) {
      return db.transaction(async (trx) => {
        const now = DateTime.now().toFormat(trx.dialect.dateTimeFormat)
        const updated = await claim(trx, now).increment('email_verification_attempts', 1)
        if (!updated) return 'expired'
        const current = await trx
          .from('users')
          .select('email_verification_attempts')
          .where('id', user.id)
          .firstOrFail()
        return current.email_verification_attempts >= maxAttempts ? 'locked' : 'invalid'
      })
    }

    try {
      const verifiedAt = DateTime.now()
      const consumed = await db.transaction(async (trx) => {
        const now = verifiedAt.toFormat(trx.dialect.dateTimeFormat)
        const updated = await claim(trx, now).update({
          ...clearedCode,
          email: pendingEmail ?? user.email,
          pending_email: null,
          email_verified_at: now,
          auth_version: pendingEmail ? user.authVersion + 1 : user.authVersion,
          updated_at: now,
        })
        if (!updated) return false
        if (pendingEmail) {
          const occupied = await UserModel.query({ client: trx })
            .whereNot('id', user.id)
            .whereRaw('LOWER(TRIM(email)) = ?', [pendingEmail])
            .first()
          if (occupied) {
            throw new EmailAddressConflict()
          }
          await PasswordResetToken.query({ client: trx }).where('userId', user.id).delete()
          await PriceWatch.query({ client: trx })
            .where('userId', user.id)
            .update({ notificationDestination: pendingEmail })
        }
        return true
      })
      if (!consumed) return 'expired'
      user.email = pendingEmail ?? user.email
      user.pendingEmail = null
      user.emailVerifiedAt = verifiedAt
      if (pendingEmail) user.authVersion += 1
      return pendingEmail ? 'email_changed' : 'verified'
    } catch (error) {
      if (isEmailConflict(error)) return 'conflict'
      throw error
    }
  }

  private currentChallenge(client: QueryClientContract, user: User) {
    const query = client
      .from('users')
      .where('id', user.id)
      .where('email', user.email)
      .where('auth_version', user.authVersion)
    if (user.pendingEmail) query.where('pending_email', user.pendingEmail)
    else query.whereNull('pending_email')
    if (user.emailVerificationCodeHash)
      query.where('email_verification_code_hash', user.emailVerificationCodeHash)
    else query.whereNull('email_verification_code_hash')
    return query
  }
}
