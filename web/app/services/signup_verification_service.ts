import User from '#models/user'
import {
  EmailVerificationDeliveryError,
  emailVerificationCodeLength,
  emailVerificationCooldownSeconds,
} from '#services/email_verification_service'
import NotificationService from '#services/notification_service'
import RateLimitKeyService from '#services/rate_limit_key_service'
import env from '#start/env'
import type { HttpContext } from '@adonisjs/core/http'
import hash from '@adonisjs/core/services/hash'
import limiter from '@adonisjs/limiter/services/main'
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import { randomInt, randomUUID } from 'node:crypto'

export const SIGNUP_VERIFICATION_SESSION_KEY = 'pendingSignupVerificationId'

interface SignupVerification {
  id: string
  email: string
  code_hash: string
  sent_at_ms: number | string
  expires_at_ms: number | string
  attempts: number
}

export default class SignupVerificationService {
  async pending(session: HttpContext['session']): Promise<SignupVerification | null> {
    const id: unknown = session.get(SIGNUP_VERIFICATION_SESSION_KEY)
    if (typeof id !== 'string') return null

    return (
      (await db
        .from('signup_verifications')
        .where('id', id)
        .where('expires_at_ms', '>', Date.now())
        .first()) ?? null
    )
  }

  resendAfterSeconds(verification: SignupVerification) {
    const elapsedSeconds = (Date.now() - Number(verification.sent_at_ms)) / 1_000
    return Math.max(0, Math.ceil(emailVerificationCooldownSeconds() - elapsedSeconds))
  }

  async issue(session: HttpContext['session'], email: string, previous?: SignupVerification) {
    if (previous && this.resendAfterSeconds(previous) > 0) return 'wait'
    await this.consumeLimit('signup', email)

    const codeLength = emailVerificationCodeLength()
    const validForMinutes = Math.max(1, env.get('EMAIL_VERIFICATION_CODE_TTL_MINUTES') ?? 10)
    const code = String(randomInt(10 ** codeLength)).padStart(codeLength, '0')
    const codeHash = await hash.make(code)
    const now = Date.now()
    const id = previous?.id ?? randomUUID()
    const record = {
      code_hash: codeHash,
      sent_at_ms: now,
      expires_at_ms: now + validForMinutes * 60_000,
      attempts: 0,
    }

    if (previous) {
      const updated = await db
        .from('signup_verifications')
        .where('id', id)
        .where('code_hash', previous.code_hash)
        .where('expires_at_ms', '>', now)
        .update(record)
      if (!updated) return 'wait'
    } else {
      await db.transaction(async (trx) => {
        await trx.from('signup_verifications').where('expires_at_ms', '<=', now).delete()
        await trx.table('signup_verifications').insert({ id, email, ...record })
      })
    }

    try {
      const delivery = await new NotificationService().sendEmailVerification(
        email,
        code,
        validForMinutes
      )
      if (!delivery.delivered) throw new EmailVerificationDeliveryError()
    } catch {
      const undelivered = db
        .from('signup_verifications')
        .where('id', id)
        .where('code_hash', codeHash)
      if (previous) {
        await undelivered.update({
          code_hash: previous.code_hash,
          sent_at_ms: previous.sent_at_ms,
          expires_at_ms: previous.expires_at_ms,
          attempts: previous.attempts,
        })
      } else {
        await undelivered.delete()
      }
      throw new EmailVerificationDeliveryError('Nie udało się wysłać kodu aktywacyjnego.')
    }

    const oldId: unknown = session.get(SIGNUP_VERIFICATION_SESSION_KEY)
    if (typeof oldId === 'string' && oldId !== id) {
      await db.from('signup_verifications').where('id', oldId).delete()
    }
    session.put(SIGNUP_VERIFICATION_SESSION_KEY, id)
    return 'sent'
  }

  async complete(
    verification: SignupVerification,
    { code, fullName, password }: { code: string; fullName: string | null; password: string }
  ) {
    await this.consumeLimit('signup-verification', verification.email)
    const maxAttempts = Math.max(1, env.get('EMAIL_VERIFICATION_MAX_ATTEMPTS') ?? 5)
    if (verification.attempts >= maxAttempts) return { status: 'locked' } as const

    if (!(await hash.verify(verification.code_hash, code))) {
      await db
        .from('signup_verifications')
        .where('id', verification.id)
        .where('code_hash', verification.code_hash)
        .where('attempts', '<', maxAttempts)
        .increment('attempts', 1)
      return { status: verification.attempts + 1 >= maxAttempts ? 'locked' : 'invalid' } as const
    }

    try {
      return await db.transaction(async (trx) => {
        const consumed = await trx
          .from('signup_verifications')
          .where('id', verification.id)
          .where('code_hash', verification.code_hash)
          .where('expires_at_ms', '>', Date.now())
          .where('attempts', '<', maxAttempts)
          .delete()
        if (!consumed) return { status: 'expired' } as const

        const email = verification.email
        const addressInUse = await User.query({ client: trx })
          .whereRaw('LOWER(TRIM(email)) = ?', [email])
          .orWhereRaw('LOWER(TRIM(pending_email)) = ?', [email])
          .first()
        if (addressInUse) return { status: 'unavailable' } as const

        const user = await User.create(
          { email, fullName, password, emailVerifiedAt: DateTime.utc() },
          { client: trx }
        )
        return { status: 'registered', user } as const
      })
    } catch (error) {
      const errorCode = (error as { code?: string }).code
      if (errorCode !== 'SQLITE_CONSTRAINT_UNIQUE' && errorCode !== '23505') throw error

      await db
        .from('signup_verifications')
        .where('id', verification.id)
        .where('code_hash', verification.code_hash)
        .delete()
      return { status: 'unavailable' } as const
    }
  }

  private async consumeLimit(scope: string, email: string) {
    const accountLimiter = limiter.use({
      requests: env.get('RATE_LIMIT_OTP_REQUESTS'),
      duration: env.get('RATE_LIMIT_AUTH_WINDOW_SECONDS'),
      blockDuration: env.get('RATE_LIMIT_BLOCK_SECONDS'),
    })
    await accountLimiter.consume(RateLimitKeyService.email(scope, email))
  }
}
