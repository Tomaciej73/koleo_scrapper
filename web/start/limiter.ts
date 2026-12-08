import type { PriceProviderName } from '#services/connection_search_service'
import env from '#start/env'
import { errors as limiterErrors } from '@adonisjs/limiter'
import limiter from '@adonisjs/limiter/services/main'

const tooManyRequests = (error: { setMessage(message: string): unknown }) => {
  error.setMessage('Zbyt wiele prób. Poczekaj i spróbuj ponownie.')
}

const byIp = (name: string, requests: number, windowSeconds: number, blockSeconds: number) =>
  limiter.define(name, ({ request }) =>
    limiter
      .allowRequests(requests)
      .every(windowSeconds)
      .blockFor(blockSeconds)
      .usingKey(`ip:${request.ip()}`)
      .limitExceeded(tooManyRequests)
  )

const byUser = (name: string, requests: number, windowSeconds: number, blockSeconds: number) =>
  limiter.define(name, ({ auth, request }) =>
    limiter
      .allowRequests(requests)
      .every(windowSeconds)
      .blockFor(blockSeconds)
      .usingKey(auth.user ? `user:${auth.user.id}` : `ip:${request.ip()}`)
      .limitExceeded(tooManyRequests)
  )

const byPendingAccount = (
  name: string,
  requests: number,
  windowSeconds: number,
  blockSeconds: number,
  sessionKey = 'pendingEmailVerificationUserId'
) =>
  limiter.define(name, ({ request, session }) => {
    const pendingUserId = Number(session.get(sessionKey))
    const key =
      Number.isSafeInteger(pendingUserId) && pendingUserId > 0
        ? `account:${pendingUserId}`
        : `ip:${request.ip()}`

    return limiter
      .allowRequests(requests)
      .every(windowSeconds)
      .blockFor(blockSeconds)
      .usingKey(key)
      .limitExceeded(tooManyRequests)
  })

const authWindow = env.get('RATE_LIMIT_AUTH_WINDOW_SECONDS')
const searchWindow = env.get('RATE_LIMIT_SEARCH_WINDOW_SECONDS')
const checkNowWindow = env.get('RATE_LIMIT_CHECK_NOW_WINDOW_SECONDS')
const blockSeconds = env.get('RATE_LIMIT_BLOCK_SECONDS')

export const authIpThrottle = byIp(
  'auth_ip',
  env.get('RATE_LIMIT_AUTH_REQUESTS'),
  authWindow,
  blockSeconds
)
export const otpIpThrottle = byIp(
  'otp_ip',
  env.get('RATE_LIMIT_OTP_REQUESTS'),
  authWindow,
  blockSeconds
)
export const otpAccountThrottle = byPendingAccount(
  'otp_account',
  env.get('RATE_LIMIT_OTP_REQUESTS'),
  authWindow,
  blockSeconds
)
export const loginChallengeIpThrottle = byIp(
  'login_challenge_ip',
  env.get('RATE_LIMIT_OTP_REQUESTS'),
  authWindow,
  blockSeconds
)
export const loginChallengeAccountThrottle = byPendingAccount(
  'login_challenge_account',
  env.get('RATE_LIMIT_OTP_REQUESTS'),
  authWindow,
  blockSeconds,
  'pendingLoginChallengeId'
)
export const emailChangeUserThrottle = byUser(
  'email_change_user',
  env.get('RATE_LIMIT_OTP_REQUESTS'),
  authWindow,
  blockSeconds
)
export const phoneIpThrottle = byIp(
  'phone_ip',
  env.get('RATE_LIMIT_PHONE_REQUESTS') ?? env.get('RATE_LIMIT_OTP_REQUESTS'),
  authWindow,
  blockSeconds
)
export const phoneUserThrottle = byUser(
  'phone_user',
  env.get('RATE_LIMIT_PHONE_REQUESTS') ?? env.get('RATE_LIMIT_OTP_REQUESTS'),
  authWindow,
  blockSeconds
)
export const phoneVerifyIpThrottle = byIp(
  'phone_verify_ip',
  env.get('RATE_LIMIT_OTP_REQUESTS'),
  authWindow,
  blockSeconds
)
export const phoneVerifyUserThrottle = byUser(
  'phone_verify_user',
  env.get('RATE_LIMIT_OTP_REQUESTS'),
  authWindow,
  blockSeconds
)
export const phoneRemoveIpThrottle = byIp(
  'phone_remove_ip',
  env.get('RATE_LIMIT_AUTH_REQUESTS'),
  authWindow,
  blockSeconds
)
export const phoneRemoveUserThrottle = byUser(
  'phone_remove_user',
  env.get('RATE_LIMIT_AUTH_REQUESTS'),
  authWindow,
  blockSeconds
)
export const searchIpThrottle = byIp(
  'search_ip',
  env.get('RATE_LIMIT_SEARCH_REQUESTS'),
  searchWindow,
  blockSeconds
)
export const searchUserThrottle = byUser(
  'search_user',
  env.get('RATE_LIMIT_SEARCH_REQUESTS'),
  searchWindow,
  blockSeconds
)
const watchStoreRequests =
  env.get('RATE_LIMIT_WATCH_STORE_REQUESTS') ?? env.get('RATE_LIMIT_SEARCH_REQUESTS')
export const watchStoreIpThrottle = byIp(
  'watch_store_ip',
  watchStoreRequests,
  searchWindow,
  blockSeconds
)
export const watchStoreUserThrottle = byUser(
  'watch_store_user',
  watchStoreRequests,
  searchWindow,
  blockSeconds
)

export async function consumeWatchStoreProviderLimit(provider: PriceProviderName) {
  try {
    await limiter
      .use({
        requests:
          env.get('RATE_LIMIT_WATCH_STORE_PROVIDER_REQUESTS') ??
          env.get('RATE_LIMIT_SEARCH_REQUESTS'),
        duration: searchWindow,
      })
      .consume(`watch-store-provider:${provider}`)
  } catch (error) {
    if (error instanceof limiterErrors.E_TOO_MANY_REQUESTS) tooManyRequests(error)
    throw error
  }
}
export const checkNowIpThrottle = byIp(
  'check_now_ip',
  env.get('RATE_LIMIT_CHECK_NOW_REQUESTS'),
  checkNowWindow,
  blockSeconds
)
export const checkNowUserThrottle = byUser(
  'check_now_user',
  env.get('RATE_LIMIT_CHECK_NOW_REQUESTS'),
  checkNowWindow,
  blockSeconds
)
export const passwordResetIpThrottle = byIp(
  'password_reset_ip',
  env.get('RATE_LIMIT_PASSWORD_RESET_REQUESTS'),
  authWindow,
  blockSeconds
)
export const cspReportIpThrottle = byIp(
  'csp_report_ip',
  env.get('RATE_LIMIT_CSP_REPORT_REQUESTS'),
  searchWindow,
  blockSeconds
)
