/*
|--------------------------------------------------------------------------
| Routes file
|--------------------------------------------------------------------------
|
| The routes file is used for defining the HTTP routes.
|
*/

import { middleware } from '#start/kernel'
import { controllers } from '#generated/controllers'
import router from '@adonisjs/core/services/router'
import env from '#start/env'
import {
  authIpThrottle,
  checkNowIpThrottle,
  checkNowUserThrottle,
  otpAccountThrottle,
  emailChangeUserThrottle,
  phoneIpThrottle,
  phoneUserThrottle,
  phoneVerifyIpThrottle,
  phoneVerifyUserThrottle,
  phoneRemoveIpThrottle,
  phoneRemoveUserThrottle,
  otpIpThrottle,
  searchIpThrottle,
  searchUserThrottle,
  watchStoreIpThrottle,
  watchStoreUserThrottle,
  passwordResetIpThrottle,
  cspReportIpThrottle,
  loginChallengeIpThrottle,
  loginChallengeAccountThrottle,
} from '#start/limiter'

const SearchController = () => import('#controllers/search_controller')
const PriceWatchesController = () => import('#controllers/price_watches_controller')
const StationSearchController = () => import('#controllers/station_search_controller')
const EmailVerificationController = () => import('#controllers/email_verification_controller')
const HealthController = () => import('#controllers/health_controller')
const MetricsController = () => import('#controllers/metrics_controller')
const PasswordResetController = () => import('#controllers/password_reset_controller')
const CspReportsController = () => import('#controllers/csp_reports_controller')
const AccountController = () => import('#controllers/account_controller')
const PhoneController = () => import('#controllers/phone_controller')
const LoginChallengeController = () => import('#controllers/login_challenge_controller')
const TotpController = () => import('#controllers/totp_controller')
const SessionLiveController = () => import('#controllers/session_live_controller')

router.get('/health/live', [HealthController, 'live'])
router.get('/health/ready', [HealthController, 'ready'])
router.get('/health/worker', [HealthController, 'worker']).use(middleware.monitoringAuth())
router.get('/metrics', [MetricsController, 'index']).use(middleware.monitoringAuth())
router.post(env.get('CSP_REPORT_URI'), [CspReportsController, 'store']).use(cspReportIpThrottle)

router.on('/').render('pages/home').as('home')
router.get('/status', [HealthController, 'statusPage']).as('service_status')

router.get('/login/confirm', [LoginChallengeController, 'create']).as('login_challenge.create')
router
  .post('/login/confirm', [LoginChallengeController, 'store'])
  .as('login_challenge.store')
  .use(loginChallengeIpThrottle)
  .use(loginChallengeAccountThrottle)
router
  .post('/login/confirm/resend', [LoginChallengeController, 'resend'])
  .as('login_challenge.resend')
  .use(loginChallengeIpThrottle)
  .use(loginChallengeAccountThrottle)
router
  .post('/login/confirm/cancel', [LoginChallengeController, 'cancel'])
  .as('login_challenge.cancel')
router
  .get('/login-alert/revoke', [LoginChallengeController, 'revokePage'])
  .as('login_alert.revoke_page')
router
  .post('/login-alert/revoke', [LoginChallengeController, 'revoke'])
  .as('login_alert.revoke')
  .use(loginChallengeIpThrottle)

router.get('/verify-email', [EmailVerificationController, 'create']).as('email_verification.create')
router
  .post('/verify-email', [EmailVerificationController, 'store'])
  .as('email_verification.store')
  .use(otpIpThrottle)
  .use(otpAccountThrottle)
router
  .post('/verify-email/resend', [EmailVerificationController, 'resend'])
  .as('email_verification.resend')
  .use(otpIpThrottle)
  .use(otpAccountThrottle)

router
  .group(() => {
    router.get('signup', [controllers.NewAccount, 'create'])
    router.post('signup', [controllers.NewAccount, 'store']).use(authIpThrottle)
    router.get('signup/confirm', [controllers.NewAccount, 'confirm'])
    router.post('signup/confirm', [controllers.NewAccount, 'complete']).use(otpIpThrottle)
    router.post('signup/resend', [controllers.NewAccount, 'resend']).use(otpIpThrottle)
    router.get('login', [controllers.Session, 'create'])
    router.post('login', [controllers.Session, 'store']).use(authIpThrottle)
    router.get('forgot-password', [PasswordResetController, 'create']).as('password_reset.create')
    router
      .post('forgot-password', [PasswordResetController, 'store'])
      .as('password_reset.store')
      .use(passwordResetIpThrottle)
    router.get('reset-password', [PasswordResetController, 'edit']).as('password_reset.edit')
    router
      .post('reset-password', [PasswordResetController, 'update'])
      .as('password_reset.update')
      .use(passwordResetIpThrottle)
  })
  .use(middleware.guest())

router
  .group(() => {
    router.get('/session/events', [SessionLiveController, 'events']).as('session.events')
    router.get('/session/status', [SessionLiveController, 'status']).as('session.status')
    router.post('/session/activity', [SessionLiveController, 'activity']).as('session.activity')
    router.get('/dashboard', [SearchController, 'index']).as('dashboard')
    router
      .get('/stations/search', [StationSearchController, 'index'])
      .as('stations.search')
      .use(searchIpThrottle)
      .use(searchUserThrottle)
    router
      .post('/search', [SearchController, 'search'])
      .as('connections.search')
      .use(searchIpThrottle)
      .use(searchUserThrottle)
    router.get('/favorites', [PriceWatchesController, 'index']).as('price_watches.index')
    router.get('/account', [AccountController, 'index']).as('account.index')
    router.get('/account/security/2fa', [AccountController, 'twoFactor']).as('account.two_factor')
    router
      .get('/account/security/sessions', [AccountController, 'sessionPage'])
      .as('account.session_page')
    router
      .get('/account/security/password', [AccountController, 'passwordPage'])
      .as('account.password_page')
    router.get('/account/data', [AccountController, 'dataPage']).as('account.data_page')
    router
      .post('/account/password', [AccountController, 'updatePassword'])
      .as('account.password')
      .use(authIpThrottle)
    router.get('/account/sessions', [AccountController, 'sessions']).as('account.sessions.index')
    router
      .post('/account/totp/begin', [TotpController, 'begin'])
      .as('account.totp.begin')
      .use(authIpThrottle)
    router
      .post('/account/totp/confirm', [TotpController, 'confirm'])
      .as('account.totp.confirm')
      .use(otpIpThrottle)
    router
      .post('/account/totp/recovery/copied', [TotpController, 'acknowledgeRecoveryCopy'])
      .as('account.totp.recovery.copied')
      .use(otpIpThrottle)
    router
      .post('/account/totp/disable', [TotpController, 'disable'])
      .as('account.totp.disable')
      .use(authIpThrottle)
    router.get('/account/export', [AccountController, 'export']).as('account.export')
    router
      .post('/account/email', [AccountController, 'updateEmail'])
      .as('account.email')
      .use(authIpThrottle)
      .use(emailChangeUserThrottle)
    router.delete('/account', [AccountController, 'destroy']).as('account.destroy')
    router
      .post('/account/phone', [PhoneController, 'request'])
      .as('account.phone.request')
      .use(phoneIpThrottle)
      .use(phoneUserThrottle)
    router
      .post('/account/phone/verify', [PhoneController, 'verify'])
      .as('account.phone.verify')
      .use(phoneVerifyIpThrottle)
      .use(phoneVerifyUserThrottle)
    router
      .post('/account/phone/remove', [PhoneController, 'remove'])
      .as('account.phone.remove')
      .use(phoneRemoveIpThrottle)
      .use(phoneRemoveUserThrottle)
    router
      .post('/account/sessions/revoke', [AccountController, 'revokeSession'])
      .as('account.sessions.revoke')
    router
      .post('/account/sessions/revoke-all', [AccountController, 'revokeAllSessions'])
      .as('account.sessions.revoke_all')
    router
      .post('/favorites', [PriceWatchesController, 'store'])
      .as('price_watches.store')
      .use(watchStoreIpThrottle)
      .use(watchStoreUserThrottle)
    router
      .post('/favorites/:id/interval', [PriceWatchesController, 'updateInterval'])
      .as('price_watches.interval')
    router
      .post('/favorites/:id/settings', [PriceWatchesController, 'updateSettings'])
      .as('price_watches.settings')
    router
      .post('/favorites/:id/status', [PriceWatchesController, 'updateStatus'])
      .as('price_watches.status')
    router.delete('/favorites/:id', [PriceWatchesController, 'destroy']).as('price_watches.destroy')
    router
      .post('/favorites/check', [PriceWatchesController, 'checkNow'])
      .as('price_watches.check')
      .use(checkNowIpThrottle)
      .use(checkNowUserThrottle)
    router.post('logout', [controllers.Session, 'destroy'])
  })
  .use(middleware.auth())
