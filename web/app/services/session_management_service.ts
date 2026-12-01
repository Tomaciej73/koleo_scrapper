import SecurityEventService from '#services/security_event_service'
import app from '@adonisjs/core/services/app'
import type { HttpContext } from '@adonisjs/core/http'
import type { Session } from '@adonisjs/session'
import { SessionCollection } from '@adonisjs/session'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import { DateTime } from 'luxon'

const SESSION_METADATA_KEY = 'sessionMetadata'

interface SessionMetadata {
  createdAt: string
  lastSeenAt: string
  ipHash: string
  userAgent: string
  trustedDeviceId: number | null
}

export interface ActiveUserSession extends SessionMetadata {
  id: string
  current: boolean
  displayId: string
}

export interface PreviousUserSession {
  displayId: string
  userAgent: string
  ipHash: string
  createdAt: string
  lastSeenAt: string
  endedAt: string | null
  endReason: string | null
}

type SessionEndReason = 'logout' | 'idle_timeout' | 'email_alert' | 'revoked' | 'revoked_all'

const revocationListeners = new Map<string, Set<() => void>>()
const sessionChangeListeners = new Map<number, Set<() => void>>()

export default class SessionManagementService {
  async track(session: Session, request: HttpContext['request'], userId: number) {
    if (!session.supportsTagging()) {
      return
    }

    const now = DateTime.utc().toISO()!
    const existing = session.get(SESSION_METADATA_KEY) as Partial<SessionMetadata> | undefined
    const metadata: SessionMetadata = {
      createdAt: existing?.createdAt ?? now,
      lastSeenAt: now,
      ipHash: SecurityEventService.hash(request.ip()),
      userAgent: SecurityEventService.safeText(
        request.header('user-agent') ?? 'Nieznane urządzenie',
        200
      ),
      trustedDeviceId: Number(session.get('trustedDeviceId')) || null,
    }
    session.put(SESSION_METADATA_KEY, metadata)
    await session.tag(String(userId))
    await this.record(userId, session.sessionId, metadata, true)
    if (!existing?.createdAt) this.notifySessionChange(userId)
  }

  async list(userId: number, currentSessionId: string): Promise<ActiveUserSession[]> {
    const collection = await this.collection()
    if (!collection.supportsTagging()) {
      return []
    }

    const sessions = await collection.tagged(String(userId))
    const active = sessions
      .map((tagged) => {
        const metadata = tagged.data[SESSION_METADATA_KEY] as Partial<SessionMetadata> | undefined
        const fallback = DateTime.utc().toISO()!
        return {
          id: tagged.id,
          current: tagged.id === currentSessionId,
          displayId: SecurityEventService.hash(tagged.id).slice(0, 8),
          createdAt: metadata?.createdAt ?? fallback,
          lastSeenAt: metadata?.lastSeenAt ?? fallback,
          ipHash: metadata?.ipHash ?? 'brak',
          userAgent: metadata?.userAgent ?? 'Nieznane urządzenie',
          trustedDeviceId: metadata?.trustedDeviceId ?? null,
        }
      })
      .sort((left, right) => right.lastSeenAt.localeCompare(left.lastSeenAt))
    await Promise.all(active.map((item) => this.record(userId, item.id, item)))
    return active
  }

  async history(userId: number, active: ActiveUserSession[]): Promise<PreviousUserSession[]> {
    const query = db.from('user_session_history').where('user_id', userId)
    const activeHashes = active.map((item) => SecurityEventService.hash(item.id))
    if (activeHashes.length) query.whereNotIn('session_hash', activeHashes)
    const rows = await query
      .orderBy('created_at', 'desc')
      .limit(Math.max(1, env.get('SESSION_HISTORY_DISPLAY_LIMIT')))
    return rows.map((row) => ({
      displayId: String(row.session_hash).slice(0, 8),
      userAgent: String(row.user_agent),
      ipHash: String(row.ip_hash),
      createdAt: this.timestamp(row.created_at),
      lastSeenAt: this.timestamp(row.last_seen_at),
      endedAt: row.ended_at ? this.timestamp(row.ended_at) : null,
      endReason: row.end_reason ? String(row.end_reason) : null,
    }))
  }

  subscribeToRevocation(sessionId: string, listener: () => void) {
    const listeners = revocationListeners.get(sessionId) ?? new Set<() => void>()
    listeners.add(listener)
    revocationListeners.set(sessionId, listeners)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) revocationListeners.delete(sessionId)
    }
  }

  subscribeToSessionChange(userId: number, listener: () => void) {
    const listeners = sessionChangeListeners.get(userId) ?? new Set<() => void>()
    listeners.add(listener)
    sessionChangeListeners.set(userId, listeners)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) sessionChangeListeners.delete(userId)
    }
  }

  async isStored(sessionId: string) {
    const collection = await this.collection()
    return Boolean(await collection.get(sessionId))
  }

  async endCurrent(
    userId: number,
    sessionId: string,
    reason: 'logout' | 'idle_timeout' = 'logout'
  ) {
    await this.markEnded(userId, sessionId, reason)
    this.notifyRevocation(sessionId)
    this.notifySessionChange(userId)
  }

  describeCurrent(session: Session): ActiveUserSession {
    const fallback = DateTime.utc().toISO()!
    const metadata = session.get(SESSION_METADATA_KEY) as Partial<SessionMetadata> | undefined
    return {
      id: session.sessionId,
      current: true,
      displayId: SecurityEventService.hash(session.sessionId).slice(0, 8),
      createdAt: metadata?.createdAt ?? fallback,
      lastSeenAt: metadata?.lastSeenAt ?? fallback,
      ipHash: metadata?.ipHash ?? 'brak',
      userAgent: metadata?.userAgent ?? 'Nieznane urządzenie',
      trustedDeviceId: metadata?.trustedDeviceId ?? null,
    }
  }

  async destroyOwned(userId: number, sessionId: string, reason: SessionEndReason = 'revoked') {
    const sessions = await this.list(userId, '')
    if (!sessions.some((session) => session.id === sessionId)) {
      return false
    }
    const collection = await this.collection()
    await collection.destroy(sessionId)
    this.notifyRevocation(sessionId)
    await this.markEnded(userId, sessionId, reason)
    this.notifySessionChange(userId)
    return true
  }

  async destroyOthers(userId: number, currentSessionId: string) {
    const collection = await this.collection()
    const sessions = await this.list(userId, currentSessionId)
    await Promise.all(
      sessions
        .filter((session) => session.id !== currentSessionId)
        .map(async (session) => {
          await collection.destroy(session.id)
          this.notifyRevocation(session.id)
          await this.markEnded(userId, session.id, 'revoked')
        })
    )
    if (sessions.some((item) => item.id !== currentSessionId)) this.notifySessionChange(userId)
  }

  async destroyAll(userId: number) {
    const collection = await this.collection()
    const sessions = await this.list(userId, '')
    await Promise.all(
      sessions.map(async (session) => {
        await collection.destroy(session.id)
        this.notifyRevocation(session.id)
        await this.markEnded(userId, session.id, 'revoked_all')
      })
    )
    if (sessions.length) this.notifySessionChange(userId)
  }

  private async record(
    userId: number,
    sessionId: string,
    metadata: SessionMetadata,
    updateLastSeen = false
  ) {
    const sessionHash = SecurityEventService.hash(sessionId)
    const insert = db.table('user_session_history').insert({
      user_id: userId,
      session_hash: sessionHash,
      ip_hash: metadata.ipHash,
      user_agent: metadata.userAgent,
      created_at: metadata.createdAt,
      last_seen_at: metadata.lastSeenAt,
    })
    if (updateLastSeen) {
      await insert.onConflict('session_hash').merge({ last_seen_at: metadata.lastSeenAt })
    } else {
      await insert.onConflict('session_hash').ignore()
    }
  }

  private async markEnded(userId: number, sessionId: string, reason: SessionEndReason) {
    await db
      .from('user_session_history')
      .where('user_id', userId)
      .where('session_hash', SecurityEventService.hash(sessionId))
      .whereNull('ended_at')
      .update({ ended_at: DateTime.utc().toSQL()!, end_reason: reason })
  }

  private notifyRevocation(sessionId: string) {
    for (const listener of revocationListeners.get(sessionId) ?? []) listener()
    revocationListeners.delete(sessionId)
  }

  private notifySessionChange(userId: number) {
    for (const listener of sessionChangeListeners.get(userId) ?? []) listener()
  }

  private timestamp(value: unknown) {
    if (value instanceof Date) return DateTime.fromJSDate(value, { zone: 'utc' }).toISO()!
    const text = String(value)
    const iso = DateTime.fromISO(text, { zone: 'utc' })
    return iso.isValid ? iso.toISO()! : (DateTime.fromSQL(text, { zone: 'utc' }).toISO() ?? text)
  }

  private collection() {
    return app.container.make(SessionCollection)
  }
}
