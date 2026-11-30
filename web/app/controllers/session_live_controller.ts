import SessionManagementService from '#services/session_management_service'
import SessionIdleService from '#services/session_idle_service'
import type { HttpContext } from '@adonisjs/core/http'
import { Readable } from 'node:stream'

export default class SessionLiveController {
  async events({ auth, response, session }: HttpContext) {
    const manager = new SessionManagementService()
    const stream = new Readable({ read() {} })
    let closed = false
    const revoke = () => {
      if (closed) return
      closed = true
      stream.push('event: revoked\ndata: {}\n\n')
      stream.push(null)
    }
    const unsubscribe = manager.subscribeToRevocation(session.sessionId, revoke)
    const unsubscribeChanges = manager.subscribeToSessionChange(auth.getUserOrFail().id, () => {
      if (!closed) stream.push('event: sessions-changed\ndata: {}\n\n')
    })
    stream.once('close', () => {
      closed = true
      unsubscribe()
      unsubscribeChanges()
    })

    response.header('Content-Type', 'text/event-stream; charset=utf-8')
    response.header('Cache-Control', 'private, no-store, max-age=0')
    response.header('X-Accel-Buffering', 'no')
    stream.push(': connected\n\n')
    if (!(await manager.isStored(session.sessionId))) revoke()
    return response.stream(stream)
  }

  status({ response, session }: HttpContext) {
    response.header('Cache-Control', 'private, no-store, max-age=0')
    return response.ok(new SessionIdleService().status(session))
  }

  activity({ response, session }: HttpContext) {
    response.header('Cache-Control', 'private, no-store, max-age=0')
    return response.ok(new SessionIdleService().touch(session))
  }
}
