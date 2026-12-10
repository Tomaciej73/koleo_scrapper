import type PriceWatch from '#models/price_watch'
import type AlertOutbox from '#models/alert_outbox'
import MetricsService from '#services/metrics_service'
import env from '#start/env'
import mail from '@adonisjs/mail/services/main'
import type { CzkExchangeRate } from '#services/nbp_exchange_rate_service'
import { formatPrice, formatPriceWithConversion } from '#services/price_format_service'
import SmsGatewayService from '#services/sms_gateway_service'
import type { SecurityMailContext } from '#services/security_mail_context_service'

export interface NotificationResult {
  delivered: boolean
  reason?: string
}

export type PriceAlertReason = 'price_change' | 'target_reached' | 'exchange_rate_target_reached'
export type AccountSecurityAction =
  'phone_change_requested' | 'phone_changed' | 'phone_removed' | 'email_changed' | 'account_deleted'

export default class NotificationService {
  async sendAccountSecurityNotice(
    recipient: string,
    action: AccountSecurityAction,
    securityContext: SecurityMailContext
  ): Promise<NotificationResult> {
    if (!(env.get('MAIL_ENABLED') ?? false))
      return { delivered: false, reason: 'Powiadomienia e-mail są wyłączone.' }
    const messageText = {
      phone_change_requested: 'Rozpoczęto dodanie lub zmianę numeru telefonu do alertów SMS.',
      phone_changed: 'Potwierdzono nowy numer telefonu do alertów SMS.',
      phone_removed: 'Usunięto numer telefonu do alertów SMS.',
      email_changed: 'Potwierdzono zmianę adresu e-mail konta.',
      account_deleted: 'Konto zostało usunięte.',
    }[action]
    await this.sendMail(() =>
      mail.send((message) => {
        message
          .to(recipient)
          .subject('Zmiana danych konta - Koleo Watch')
          .encoding('base64')
          .text(
            `${messageText}\n${this.securityContextText(securityContext)}\nJeśli to nie Ty, niezwłocznie zmień hasło do konta lub skontaktuj się z administratorem.`
          )
          .htmlView('emails/account_security_notice', {
            messageText,
            securityContext,
            securityTimezone: env.get('APP_TIMEZONE'),
          })
      })
    )
    return { delivered: true }
  }

  async sendTwoFactorChanged(
    recipient: string,
    change: 'setup_started' | 'setup_regenerated' | 'enabled' | 'disabled',
    securityContext: SecurityMailContext
  ): Promise<NotificationResult> {
    if (!(env.get('MAIL_ENABLED') ?? false))
      return { delivered: false, reason: 'Powiadomienia e-mail są wyłączone.' }
    const messageText = {
      setup_started:
        'Rozpoczęto konfigurację uwierzytelniania dwuskładnikowego TOTP. Zabezpieczenie nie jest jeszcze aktywne.',
      setup_regenerated:
        'Ponownie wygenerowano dane konfiguracji TOTP. Poprzedni kod QR lub klucz przestał działać. Zabezpieczenie nie jest jeszcze aktywne.',
      enabled: 'Włączono uwierzytelnianie dwuskładnikowe TOTP.',
      disabled: 'Wyłączono uwierzytelnianie dwuskładnikowe TOTP.',
    }[change]
    await this.sendMail(() =>
      mail.send((message) => {
        message
          .to(recipient)
          .subject('Zmiana zabezpieczeń konta - Koleo Watch')
          .encoding('base64')
          .text(
            `${messageText}\n${this.securityContextText(securityContext)}\nJeśli to nie Ty, niezwłocznie zmień hasło do konta.`
          )
          .htmlView('emails/two_factor_changed', {
            messageText,
            securityContext,
            securityTimezone: env.get('APP_TIMEZONE'),
          })
      })
    )
    return { delivered: true }
  }

  async sendLoginCode(
    recipient: string,
    code: string,
    validForMinutes: number
  ): Promise<NotificationResult> {
    if (!(env.get('MAIL_ENABLED') ?? false)) {
      return { delivered: false, reason: 'Powiadomienia e-mail są wyłączone.' }
    }
    await this.sendMail(() =>
      mail.send((message) => {
        message
          .to(recipient)
          .subject('Kod potwierdzający logowanie - Koleo Watch')
          .encoding('base64')
          .text(
            `Kod potwierdzający logowanie: ${code}\nWażność: ${validForMinutes} min.\nJeśli to nie Ty, nie podawaj kodu i zmień hasło.`
          )
          .htmlView('emails/login_code', { code, validForMinutes })
      })
    )
    return { delivered: true }
  }

  async sendNewLoginAlert(
    recipient: string,
    securityContext: SecurityMailContext,
    revokeUrl: string,
    validForMinutes: number
  ): Promise<NotificationResult> {
    if (!(env.get('MAIL_ENABLED') ?? false)) {
      return { delivered: false, reason: 'Powiadomienia e-mail są wyłączone.' }
    }
    await this.sendMail(() =>
      mail.send((message) => {
        message
          .to(recipient)
          .subject('Nowe logowanie do konta - Koleo Watch')
          .encoding('base64')
          .text(
            `Wykryto logowanie z nowej przeglądarki.\n${this.securityContextText(securityContext)}\nJeśli to nie Ty, otwórz ${revokeUrl} i unieważnij tę sesję. Link jest ważny przez ${validForMinutes} min. Następnie zmień hasło.\nJeśli to Ty, nic nie musisz robić.`
          )
          .htmlView('emails/new_login', {
            securityContext,
            securityTimezone: env.get('APP_TIMEZONE'),
            revokeUrl,
            validForMinutes,
          })
      })
    )
    return { delivered: true }
  }

  async sendEmailVerification(
    recipient: string,
    code: string,
    validForMinutes: number,
    purpose: 'signup' | 'email_change' = 'signup'
  ): Promise<NotificationResult> {
    if (!(env.get('MAIL_ENABLED') ?? false)) {
      return { delivered: false, reason: 'Powiadomienia e-mail są wyłączone.' }
    }

    await this.sendMail(() =>
      mail.send((message) => {
        message
          .to(recipient)
          .encoding('base64')
          .subject(
            purpose === 'email_change'
              ? 'Kod potwierdzający zmianę adresu - Koleo Watch'
              : 'Kod aktywacyjny - Koleo Watch'
          )
          .text(
            [
              purpose === 'email_change'
                ? 'Potwierdź nowy adres e-mail w Koleo Watch.'
                : 'Dokończ zakładanie konta w Koleo Watch.',
              '',
              `Twój kod aktywacyjny: ${code}`,
              `Kod jest ważny przez ${validForMinutes} min.`,
              '',
              'Jeśli to nie Ty zleciłeś tę operację, zignoruj tę wiadomość.',
            ].join('\n')
          )
          .htmlView('emails/verification', { code, validForMinutes, purpose })
      })
    )

    return { delivered: true }
  }

  async sendEmailChangeRequested(
    recipient: string,
    securityContext: SecurityMailContext
  ): Promise<NotificationResult> {
    if (!(env.get('MAIL_ENABLED') ?? false)) {
      return { delivered: false, reason: 'Powiadomienia e-mail są wyłączone.' }
    }

    await this.sendMail(() =>
      mail.send((message) => {
        message
          .to(recipient)
          .subject('Żądanie zmiany adresu e-mail - Koleo Watch')
          .encoding('base64')
          .text(
            [
              'Otrzymaliśmy żądanie zmiany adresu e-mail Twojego konta Koleo Watch.',
              'Dotychczasowy adres pozostaje aktywny do czasu potwierdzenia nowego adresu.',
              this.securityContextText(securityContext),
              'Jeśli to nie Ty, zaloguj się i zmień hasło albo skontaktuj się z administratorem.',
            ].join('\n')
          )
          .htmlView('emails/email_change_requested', {
            securityContext,
            securityTimezone: env.get('APP_TIMEZONE'),
          })
      })
    )

    return { delivered: true }
  }

  async sendPasswordReset(
    recipient: string,
    resetUrl: string,
    validForMinutes: number
  ): Promise<NotificationResult> {
    if (!(env.get('MAIL_ENABLED') ?? false)) {
      return { delivered: false, reason: 'Powiadomienia e-mail są wyłączone.' }
    }

    await this.sendMail(() =>
      mail.send((message) => {
        message
          .to(recipient)
          .subject('Reset hasła - Koleo Watch')
          .encoding('base64')
          .text(
            [
              'Otrzymaliśmy prośbę o zmianę hasła w Koleo Watch.',
              '',
              `Ustaw nowe hasło: ${resetUrl}`,
              `Link jest jednorazowy i ważny przez ${validForMinutes} min.`,
              '',
              'Jeśli to nie Ty wysłałeś prośbę, zignoruj tę wiadomość.',
            ].join('\n')
          )
          .htmlView('emails/password_reset', { resetUrl, validForMinutes })
      })
    )

    return { delivered: true }
  }

  async sendPasswordChanged(
    recipient: string,
    securityContext?: SecurityMailContext
  ): Promise<NotificationResult> {
    if (!(env.get('MAIL_ENABLED') ?? false)) {
      return { delivered: false, reason: 'Powiadomienia e-mail są wyłączone.' }
    }

    await this.sendMail(() =>
      mail.send((message) => {
        message
          .to(recipient)
          .subject('Hasło zostało zmienione - Koleo Watch')
          .encoding('base64')
          .text(
            [
              'Hasło do Twojego konta Koleo Watch zostało zmienione.',
              '',
              'Wszystkie wcześniejsze sesje zostały unieważnione.',
              ...(securityContext ? [this.securityContextText(securityContext)] : []),
              'Jeśli to nie Ty zmieniłeś hasło, skontaktuj się z administratorem.',
            ].join('\n')
          )
          .htmlView('emails/password_changed', {
            securityContext,
            securityTimezone: env.get('APP_TIMEZONE'),
          })
      })
    )

    return { delivered: true }
  }

  buildPriceChange(
    watch: PriceWatch,
    previousPriceCents: number,
    currentPriceCents: number,
    czkRate: CzkExchangeRate | null = null,
    reason?: PriceAlertReason
  ) {
    const previous = formatPriceWithConversion(previousPriceCents, watch.provider, czkRate)
    const current = formatPriceWithConversion(currentPriceCents, watch.provider, czkRate)
    const priceDropped = currentPriceCents < previousPriceCents
    const priceIncreased = currentPriceCents > previousPriceCents
    const subjectPrefix =
      reason === 'exchange_rate_target_reached'
        ? 'Próg PLN osiągnięty po zmianie kursu NBP'
        : reason === 'target_reached'
          ? 'Cena osiągnęła próg'
          : priceDropped
            ? 'Cena spadła'
            : priceIncreased
              ? 'Cena wzrosła'
              : 'Cena osiągnęła próg'
    const subject = `${subjectPrefix}: ${watch.origin} → ${watch.destination}`
    const content = [
      reason === 'exchange_rate_target_reached'
        ? `Cena połączenia ${watch.origin} → ${watch.destination} w CZK nie zmieniła się. Po przeliczeniu według nowego kursu wynosi ${current} i spełnia próg ${formatPrice(watch.targetPriceCents, 'koleo')}.`
        : reason === 'target_reached'
          ? `Cena połączenia ${watch.origin} → ${watch.destination} wynosi ${current} i spełnia ustawiony próg.`
          : priceDropped
            ? `Cena połączenia ${watch.origin} → ${watch.destination} spadła z ${previous} do ${current}.`
            : priceIncreased
              ? `Cena połączenia ${watch.origin} → ${watch.destination} wzrosła z ${previous} do ${current}.`
              : `Cena połączenia ${watch.origin} → ${watch.destination} wynosi ${current} i spełnia ustawiony próg.`,
      `Wyjazd: ${watch.travelDate.toISODate()} o ${watch.departureTime}.`,
      watch.provider === 'flixbus'
        ? 'FlixBus - cena z opłatą za obsługę dla jednego dorosłego.'
        : watch.trainName
          ? `Pociąg: ${watch.trainName}.`
          : null,
      watch.provider === 'cd'
        ? czkRate
          ? `Przeliczenie PLN jest orientacyjne (kurs średni NBP z ${czkRate.effectiveDate}); cena ČD jest w CZK, a próg alertu w ${watch.targetPriceCurrency}.`
          : `Cena ČD jest w CZK, a próg alertu w ${watch.targetPriceCurrency}; przeliczenie NBP jest chwilowo niedostępne.`
        : null,
    ]
      .filter(Boolean)
      .join('\n')

    return { subject, content }
  }

  buildTicketAvailability(
    watch: PriceWatch,
    priceCents: number | null,
    czkRate: CzkExchangeRate | null = null
  ) {
    return {
      subject: `Bilet znów dostępny: ${watch.origin} → ${watch.destination}`,
      content: [
        `Bilet na połączenie ${watch.origin} → ${watch.destination} jest ponownie dostępny do zakupu.`,
        priceCents === null
          ? 'Dostawca nie podał aktualnej ceny. Sprawdź ją przed zakupem.'
          : `Aktualna cena: ${formatPriceWithConversion(priceCents, watch.provider, czkRate)}.`,
        `Wyjazd: ${watch.travelDate.toISODate()} o ${watch.departureTime}.`,
        watch.provider === 'flixbus'
          ? 'FlixBus - podana cena obejmuje opłatę za obsługę dla jednego dorosłego.'
          : watch.trainName
            ? `Pociąg: ${watch.trainName}.`
            : null,
        'Dostępność zakupu nie oznacza gwarancji miejsca siedzącego.',
      ]
        .filter(Boolean)
        .join('\n'),
    }
  }

  async sendQueuedAlert(alert: AlertOutbox, recipient: string): Promise<NotificationResult> {
    if (alert.channel === 'sms') {
      const maxLength = Math.max(60, env.get('SMS_ALERT_MAX_LENGTH') ?? 300)
      const smsText = alert.body.split(/\r?\n/).slice(0, 2).join(' ').slice(0, maxLength)
      await new SmsGatewayService().send(recipient, smsText, alert.deliveryId)
      return { delivered: true }
    }
    if (!(env.get('MAIL_ENABLED') ?? false)) {
      return { delivered: false, reason: 'Powiadomienia e-mail są wyłączone.' }
    }

    const messageIdDomain = env.get('MAIL_FROM_ADDRESS').split('@').at(1)
    if (!messageIdDomain) {
      throw new Error('MAIL_FROM_ADDRESS nie zawiera poprawnej domeny dla Message-ID.')
    }
    const watchesUrl = new URL('/favorites', env.get('APP_URL')).toString()

    await this.sendMail(() =>
      mail.send((message) => {
        message
          .to(recipient)
          .messageId(`<${alert.deliveryId}@${messageIdDomain}>`)
          .subject(alert.subject)
          .encoding('base64')
          .text(`${alert.body}\n\nMonitorowane połączenia: ${watchesUrl}`)
          .htmlView('emails/price_alert', {
            alertTitle: alert.subject,
            lines: alert.body.split(/\r?\n/),
            watchesUrl,
          })
      })
    )

    return { delivered: true }
  }

  private async sendMail(operation: () => Promise<unknown>) {
    try {
      await operation()
    } catch (error) {
      await new MetricsService().increment('smtp_errors_total')
      throw error
    }
  }

  private securityContextText(context: SecurityMailContext) {
    return [
      `Czas: ${context.occurredAt} (${env.get('APP_TIMEZONE')})`,
      `Adres IP: ${context.ipAddress}`,
      `Przybliżona lokalizacja IP: ${context.approximateLocation}`,
      `Przeglądarka: ${context.userAgent}`,
      'Lokalizacja z IP może być niedokładna, zwłaszcza przy VPN lub sieci komórkowej.',
      'This product includes GeoLite Data created by MaxMind, available from https://www.maxmind.com.',
    ].join('\n')
  }
}
