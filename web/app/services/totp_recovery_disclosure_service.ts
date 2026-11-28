import env from '#start/env'
import encryption from '@adonisjs/core/services/encryption'
import db from '@adonisjs/lucid/services/db'
import { createHash } from 'node:crypto'
import { DateTime } from 'luxon'

const PURPOSE = 'totp-recovery-disclosure'
const table = 'totp_recovery_disclosures'

function sessionHash(sessionId: string) {
  return createHash('sha256').update(sessionId).digest('hex')
}

export default class TotpRecoveryDisclosureService {
  record(userId: number, codes: string[], sessionId: string) {
    const now = DateTime.utc()
    return {
      user_id: userId,
      encrypted_codes: encryption.encrypt(JSON.stringify(codes), undefined, PURPOSE),
      session_hash: sessionHash(sessionId),
      stage: 0,
      copied: false,
      created_at: now.toSQL()!,
      expires_at: now.plus({ hours: env.get('LOGIN_RECOVERY_DISPLAY_TTL_HOURS') }).toSQL()!,
    }
  }

  async available(
    userId: number,
    sessionId: string
  ): Promise<{ codes: string[]; stage: number } | null> {
    const row = await db
      .from(table)
      .where('user_id', userId)
      .where('session_hash', sessionHash(sessionId))
      .where('copied', false)
      .where('expires_at', '>', DateTime.utc().toSQL()!)
      .first()
    if (!row) return null
    const plaintext = encryption.decrypt<string>(row.encrypted_codes, PURPOSE)
    if (!plaintext) return null
    const codes: unknown = JSON.parse(plaintext)
    if (!Array.isArray(codes) || !codes.every((code) => typeof code === 'string')) return null
    const activeRecords = await db
      .from('totp_recovery_codes')
      .where('user_id', userId)
      .select('code_hash')
    const activeHashes = new Set(activeRecords.map((record) => record.code_hash))
    const activeCodes = codes.filter((code) =>
      activeHashes.has(createHash('sha256').update(code).digest('hex'))
    )
    return activeCodes.length ? { codes: activeCodes, stage: Number(row.stage) } : null
  }

  async copied(userId: number, sessionId: string): Promise<boolean> {
    const query = db
      .from(table)
      .where('user_id', userId)
      .where('session_hash', sessionHash(sessionId))
      .where('copied', false)
      .where('expires_at', '>', DateTime.utc().toSQL()!)
    const finalCopy = await query.clone().where('stage', 1).delete()
    if (finalCopy) return true
    const firstCopy = await query.where('stage', 0).update({ copied: true })
    return Boolean(firstCopy)
  }

  async onLogout(userId: number, sessionId: string) {
    const hash = sessionHash(sessionId)
    await db.transaction(async (trx) => {
      const firstLogout = await trx
        .from(table)
        .where('user_id', userId)
        .where('session_hash', hash)
        .where('stage', 0)
        .update({ stage: 1, session_hash: null, copied: false })
      if (!firstLogout) {
        await trx
          .from(table)
          .where('user_id', userId)
          .where('session_hash', hash)
          .where('stage', 1)
          .delete()
      }
    })
  }

  async onLogin(userId: number, sessionId: string) {
    await db
      .from(table)
      .where('user_id', userId)
      .where('stage', 1)
      .whereNull('session_hash')
      .where('expires_at', '>', DateTime.utc().toSQL()!)
      .update({ session_hash: sessionHash(sessionId) })
  }

  async clear(userId: number) {
    await db.from(table).where('user_id', userId).delete()
  }
}
