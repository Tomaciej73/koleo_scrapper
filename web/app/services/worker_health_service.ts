import env from '#start/env'
import MetricsService from '#services/metrics_service'

type CheckStatus = 'ok' | 'error' | 'disabled'

interface HealthCheck {
  status: CheckStatus
  message?: string
  [key: string]: string | number | CheckStatus | undefined
}

export default class WorkerHealthService {
  private metrics = new MetricsService()

  async isReady() {
    const { ready } = await this.inspectChecks()
    return ready
  }

  async inspect() {
    const [{ checks, ready }, counts] = await Promise.all([
      this.inspectChecks(),
      this.metrics.queueCounts(),
    ])
    return {
      ready,
      report: {
        status: ready ? 'ok' : 'error',
        checks: {
          ...checks,
          queues: {
            ...checks.queues,
            pending: counts.alertPending + counts.resetPending,
            failed: counts.alertFailed + counts.resetFailed,
          },
        },
      },
    }
  }

  private async inspectChecks() {
    const workerEnabled = (env.get('ALERTS_ENABLED') ?? false) || (env.get('MAIL_ENABLED') ?? false)
    const checks: Record<string, HealthCheck> = {}
    const [metrics, oldestPendingAgeSeconds] = await Promise.all([
      this.metrics.all(),
      this.metrics.oldestPendingDeliveryAgeSeconds(),
    ])
    const heartbeat = metrics.get('worker_last_heartbeat_epoch_seconds') ?? 0
    const heartbeatAge = heartbeat > 0 ? Math.max(0, Date.now() / 1_000 - heartbeat) : null

    if (!workerEnabled) {
      checks.worker = { status: 'disabled', message: 'Worker jest wyłączony w konfiguracji' }
    } else if (heartbeatAge !== null && heartbeatAge <= env.get('HEALTH_WORKER_STALE_SECONDS')) {
      checks.worker = {
        status: 'ok',
        heartbeatAgeSeconds: Math.floor(heartbeatAge),
      }
    } else {
      checks.worker = {
        status: 'error',
        heartbeatAgeSeconds: heartbeatAge === null ? -1 : Math.floor(heartbeatAge),
        message: 'Sygnał życia workera jest nieaktualny lub go brakuje',
      }
    }

    const queueStale = oldestPendingAgeSeconds > env.get('HEALTH_QUEUE_STALE_SECONDS')
    checks.queues = {
      status: queueStale ? 'error' : 'ok',
      oldestPendingAgeSeconds,
      ...(queueStale
        ? { message: 'Najstarsza wiadomość z kolejki zbyt długo oczekuje na obsługę' }
        : {}),
    }

    const ready = Object.values(checks).every((check) => check.status !== 'error')
    return { checks, ready }
  }
}
