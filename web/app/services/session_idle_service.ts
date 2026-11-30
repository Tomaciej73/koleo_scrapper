import type { Session } from '@adonisjs/session'
import env from '#start/env'

export const SESSION_LAST_USER_ACTIVITY_KEY = 'lastUserActivityAt'

export default class SessionIdleService {
  private lastActivity(session: Session, now: number): number {
    const stored = Number(session.get(SESSION_LAST_USER_ACTIVITY_KEY))
    if (Number.isSafeInteger(stored) && stored > 0 && stored <= now) return stored
    session.put(SESSION_LAST_USER_ACTIVITY_KEY, now)
    return now
  }

  status(session: Session, now = Date.now()) {
    const lastActivityAt = this.lastActivity(session, now)
    const idleTimeoutMs = env.get('SESSION_IDLE_TIMEOUT_SECONDS') * 1000
    const warningMs = env.get('SESSION_IDLE_WARNING_SECONDS') * 1000
    return {
      serverNow: now,
      lastActivityAt,
      warningAt: lastActivityAt + idleTimeoutMs,
      expiresAt: lastActivityAt + idleTimeoutMs + warningMs,
      warningSeconds: env.get('SESSION_IDLE_WARNING_SECONDS'),
      activityPingIntervalSeconds: env.get('SESSION_ACTIVITY_PING_INTERVAL_SECONDS'),
      statusRequestTimeoutMs: env.get('SESSION_STATUS_REQUEST_TIMEOUT_MS'),
    }
  }

  expired(session: Session, now = Date.now()) {
    return now >= this.status(session, now).expiresAt
  }

  touch(session: Session, now = Date.now()) {
    session.put(SESSION_LAST_USER_ACTIVITY_KEY, now)
    return this.status(session, now)
  }
}
