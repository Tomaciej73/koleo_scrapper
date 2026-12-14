import Alpine from '@alpinejs/csp'
import { initSessionIdle } from './session_idle.js'

Alpine.data('alert', function () {
  return {
    isVisible: false,
    dismiss() {
      this.isVisible = false
    },
    init() {
      setTimeout(() => {
        this.isVisible = true
      }, 80)
      setTimeout(() => {
        this.dismiss()
      }, 5000)
    },
  }
})

Alpine.data('recoveryCodes', function () {
  return {
    copying: false,
    copied: false,
    dialogVisible: false,
    dialogTitle: '',
    dialogText: '',

    async copy() {
      if (this.copying || this.copied) return
      this.copying = true
      try {
        await navigator.clipboard.writeText(this.$refs.codes.value)
        const response = await fetch(this.$refs.copyForm.action, {
          method: 'POST',
          body: new URLSearchParams(new FormData(this.$refs.copyForm)),
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
        })
        if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
          throw new Error('copy-acknowledgement-failed')
        }
        this.copied = true
        this.$refs.codes.value = ''
        this.$refs.codes.textContent = ''
        this.dialogTitle = 'Kody skopiowane'
        this.dialogText =
          this.$root.dataset.finalChance === 'true'
            ? 'Kody nie będą już ponownie wyświetlane. Zapisz je w bezpiecznym miejscu.'
            : 'Kody zniknęły z tego widoku. Po jednym wylogowaniu i ponownym zalogowaniu możesz je skopiować jeszcze raz. Po drugim wylogowaniu znikną na stałe.'
      } catch {
        this.dialogTitle = 'Nie udało się potwierdzić kopiowania'
        this.dialogText =
          'Jeśli kody są w schowku, zapisz je teraz. Kody pozostają widoczne, więc możesz spróbować ponownie.'
      } finally {
        this.copying = false
        this.dialogVisible = true
      }
    },

    dismissDialog() {
      this.dialogVisible = false
    },
  }
})

Alpine.data('themeToggle', function () {
  return {
    theme: 'light',
    init() {
      this.theme = this.$el.dataset.initialTheme || 'light'
    },
    toggle() {
      const next = this.theme === 'dark' ? 'light' : 'dark'
      this.theme = next
      document.documentElement.setAttribute('data-theme', next)
      document.cookie = `app_theme=${next}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`
    },
  }
})

Alpine.data('journeySearch', function () {
  return {
    submitting: false,

    init() {
      this.updateDateLimit()
    },

    sourceChanged() {
      this.updateDateLimit()
      window.dispatchEvent(new Event('journey-source-changed'))
    },

    updateDateLimit() {
      const option = this.$refs.provider.selectedOptions[0]
      const dateInput = this.$refs.travelDate
      if (option.dataset.maxDate) {
        dateInput.max = option.dataset.maxDate
      } else {
        dateInput.removeAttribute('max')
      }
      this.$refs.dateHint.textContent = option.dataset.dateHint
    },

    stationValue(fieldName) {
      const field = this.$root.querySelector(`[data-field="${fieldName}"]`)
      return {
        name: field?.querySelector('input[type="text"]')?.value ?? '',
        id: field?.querySelector('[data-station-id]')?.value ?? '',
      }
    },

    swapStations() {
      const origin = this.stationValue('origin')
      const destination = this.stationValue('destination')
      window.dispatchEvent(
        new CustomEvent('journey-stations-swapped', {
          detail: { origin: destination, destination: origin },
        })
      )
    },

    handleSubmit(event) {
      const invalidInput = [...this.$root.querySelectorAll('[data-field]')]
        .map((field) => ({
          input: field.querySelector('input[type="text"]'),
          stationId: field.querySelector('[data-station-id]')?.value,
        }))
        .find((field) => !field.stationId)

      if (invalidInput?.input) {
        event.preventDefault()
        invalidInput.input.setCustomValidity('Wybierz stację z listy podpowiedzi.')
        invalidInput.input.reportValidity()
        invalidInput.input.focus()
        return
      }

      this.submitting = true
    },
  }
})

Alpine.data('stationAutocomplete', function () {
  return {
    query: '',
    stationId: '',
    selectedName: '',
    stations: [],
    open: false,
    loading: false,
    searched: false,
    activeIndex: -1,
    timer: undefined,
    controller: undefined,
    requestNumber: 0,
    errorMessage: '',
    endpoint: '',
    fieldName: '',
    minimumLength: 2,

    clearForProvider() {
      window.clearTimeout(this.timer)
      this.controller?.abort()
      this.requestNumber += 1
      this.query = ''
      this.stationId = ''
      this.selectedName = ''
      this.stations = []
      this.searched = false
      this.loading = false
      this.close()
    },

    init() {
      this.query = this.$refs.input.value
      this.stationId = this.$el.dataset.selectedId || ''
      this.selectedName = this.stationId ? this.query : ''
      this.endpoint = this.$el.dataset.endpoint
      this.fieldName = this.$el.dataset.field
      this.minimumLength = Number(this.$el.dataset.minLength || 2)
    },

    onInput() {
      if (this.query !== this.selectedName) {
        this.stationId = ''
      }
      this.$refs.input.setCustomValidity('')
      this.queueSearch()
    },

    queueSearch() {
      window.clearTimeout(this.timer)
      this.timer = window.setTimeout(() => this.search(), 250)
    },

    openResults() {
      if (this.stationId && this.query === this.selectedName) {
        this.close()
        return
      }

      if (this.stations.length || this.searched) {
        this.open = true
      } else if (this.query.trim().length >= this.minimumLength) {
        void this.search()
      }
    },

    async search() {
      const query = this.query.trim()
      if (query.length < this.minimumLength) {
        this.controller?.abort()
        this.stations = []
        this.searched = false
        this.loading = false
        this.close()
        return
      }

      this.controller?.abort()
      this.controller = new AbortController()
      const currentRequest = ++this.requestNumber
      this.loading = true
      this.searched = false
      this.errorMessage = ''

      try {
        const provider = this.$root.closest('form')?.querySelector('[name="provider"]')?.value || ''
        const params = new URLSearchParams({ q: query, provider })
        const response = await fetch(`${this.endpoint}?${params.toString()}`, {
          headers: { Accept: 'application/json' },
          signal: this.controller.signal,
        })
        const data = await response.json()

        if (!response.ok) {
          throw new Error(data.message || 'Nie udało się wyszukać stacji.')
        }

        if (currentRequest !== this.requestNumber) {
          return
        }

        this.stations = Array.isArray(data.stations) ? data.stations : []
        this.activeIndex = this.stations.length ? 0 : -1
        this.searched = true
        this.open = true
      } catch (error) {
        if (error.name !== 'AbortError' && currentRequest === this.requestNumber) {
          this.stations = []
          this.activeIndex = -1
          this.searched = true
          this.open = true
          this.errorMessage = 'Nie udało się pobrać listy stacji. Spróbuj ponownie.'
        }
      } finally {
        if (currentRequest === this.requestNumber) {
          this.loading = false
        }
      }
    },

    move(direction) {
      if (!this.open) {
        this.openResults()
        return
      }
      if (!this.stations.length) {
        return
      }

      this.activeIndex =
        (this.activeIndex + direction + this.stations.length) % this.stations.length
    },

    chooseActive(event) {
      if (!this.open || this.activeIndex < 0 || !this.stations[this.activeIndex]) {
        return
      }
      event.preventDefault()
      this.select(this.stations[this.activeIndex])
    },

    select(station) {
      window.clearTimeout(this.timer)
      this.controller?.abort()
      this.requestNumber += 1
      this.query = station.name
      this.stationId = String(station.id)
      this.selectedName = station.name
      this.$refs.input.setCustomValidity('')
      this.stations = []
      this.searched = false
      this.loading = false
      this.errorMessage = ''
      this.close()
      this.$nextTick(() => this.$refs.input.focus())
    },

    applyExternalValue(values) {
      const value = values?.[this.fieldName]
      if (!value) {
        return
      }

      this.query = value.name
      this.stationId = String(value.id || '')
      this.selectedName = this.stationId ? value.name : ''
      this.stations = []
      this.searched = false
      this.close()
    },

    close() {
      this.open = false
      this.activeIndex = -1
    },

    optionId(index) {
      return `${this.fieldName}-station-option-${index}`
    },

    get activeOptionId() {
      return this.activeIndex >= 0 ? this.optionId(this.activeIndex) : undefined
    },
  }
})

Alpine.data('connectionResults', function () {
  return {
    sortKey: 'departure',

    sortResults() {
      const list = this.$refs.list
      if (!list) {
        return
      }

      const cards = [...list.querySelectorAll('.connection-card')]
      cards.sort((left, right) => {
        const leftValue = Number(left.dataset[`${this.sortKey}Sort`])
        const rightValue = Number(right.dataset[`${this.sortKey}Sort`])
        const primary = leftValue - rightValue
        if (primary !== 0) {
          return primary
        }
        return Number(left.dataset.departureSort) - Number(right.dataset.departureSort)
      })
      cards.forEach((card) => list.append(card))
    },
  }
})

Alpine.data('submittingForm', function () {
  return {
    submitting: false,
    confirmed: false,
    pendingSubmitter: null,

    handleSubmit(event) {
      if (this.submitting) {
        event.preventDefault()
        return
      }
      const message = this.$root.dataset.confirm
      if (message && !this.confirmed) {
        event.preventDefault()
        this.pendingSubmitter = event.submitter
        this.$refs.confirmDialog.showModal()
        return
      }
      this.confirmed = false
      this.submitting = true
    },

    cancelConfirmation() {
      this.$refs.confirmDialog.close()
      this.pendingSubmitter = null
    },

    confirmSubmission() {
      this.$refs.confirmDialog.close()
      this.confirmed = true
      this.$root.requestSubmit(this.pendingSubmitter || undefined)
      if (!this.submitting) this.confirmed = false
      this.pendingSubmitter = null
    },
  }
})

Alpine.data('tokenConfirmationForm', function () {
  return {
    token: '',
    tokenError: '',
    submitting: false,

    init() {
      const token = new URLSearchParams(window.location.hash.slice(1)).get('token') || ''
      if (/^[a-f0-9]{64}$/i.test(token)) {
        this.token = token
      } else {
        this.tokenError = this.$root.dataset.invalidTokenMessage
      }
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
    },

    get submitDisabled() {
      return this.submitting || !this.token
    },

    handleSubmit(event) {
      if (this.submitDisabled) {
        event.preventDefault()
        return
      }
      this.submitting = true
    },
  }
})

Alpine.data('verificationCode', function () {
  return {
    digits: [],
    length: 6,
    submitting: false,

    init() {
      this.length = Number(this.$root.dataset.codeLength || 6)
      this.digits = Array.from({ length: this.length }, () => '')
      this.$nextTick(() => this.inputAt(0)?.focus())
    },

    inputAt(index) {
      return this.$root.querySelector(`[data-code-index="${index}"]`)
    },

    handleInput(index, event) {
      const digit = event.target.value.replace(/\D/g, '').slice(-1)
      this.digits[index] = digit
      event.target.value = digit
      if (digit && index < this.length - 1) {
        this.inputAt(index + 1)?.focus()
      }
    },

    handleKeydown(index, event) {
      if (event.key === 'Backspace' && !this.digits[index] && index > 0) {
        this.inputAt(index - 1)?.focus()
      }
      if (event.key === 'ArrowLeft' && index > 0) {
        event.preventDefault()
        this.inputAt(index - 1)?.focus()
      }
      if (event.key === 'ArrowRight' && index < this.length - 1) {
        event.preventDefault()
        this.inputAt(index + 1)?.focus()
      }
    },

    handlePaste(event) {
      const pastedDigits = event.clipboardData
        .getData('text')
        .replace(/\D/g, '')
        .slice(0, this.length)
      if (!pastedDigits) {
        return
      }

      event.preventDefault()
      pastedDigits.split('').forEach((digit, index) => {
        this.digits[index] = digit
        const input = this.inputAt(index)
        if (input) {
          input.value = digit
        }
      })
      this.inputAt(Math.min(pastedDigits.length, this.length) - 1)?.focus()
    },

    handleSubmit(event) {
      const code = this.digits.join('')
      if (code.length !== this.length) {
        event.preventDefault()
        this.inputAt(this.digits.findIndex((digit) => !digit))?.focus()
        return
      }

      this.$refs.code.value = code
      this.submitting = true
    },
  }
})

Alpine.data('resendCountdown', function () {
  return {
    seconds: 0,
    timer: undefined,
    submitting: false,

    init() {
      this.seconds = Math.max(0, Number(this.$root.dataset.seconds || 0))
      if (this.seconds > 0) {
        this.timer = window.setInterval(() => {
          this.seconds = Math.max(0, this.seconds - 1)
          if (this.seconds === 0) {
            window.clearInterval(this.timer)
          }
        }, 1000)
      }
    },

    destroy() {
      window.clearInterval(this.timer)
    },

    get buttonLabel() {
      if (this.submitting) {
        return 'Wysyłam…'
      }
      return this.seconds > 0 ? `Wyślij ponownie za ${this.seconds} s` : 'Wyślij nowy kod'
    },
  }
})

Alpine.start()

const watchDetails = [...document.querySelectorAll('.watch-details')]
if (watchDetails.length) {
  const positionWatchPopover = (details) => {
    if (!details.open) return

    const trigger = details.querySelector('summary')
    const popover = details.querySelector('.watch-popover')
    if (!trigger || !popover) return

    const bounds = trigger.getBoundingClientRect()
    const viewportTop = window.visualViewport?.offsetTop ?? 0
    const viewportBottom = viewportTop + (window.visualViewport?.height ?? window.innerHeight)
    const styles = getComputedStyle(details)
    const gap = Number.parseFloat(styles.getPropertyValue('--watch-popover-gap')) || 0
    const margin =
      Number.parseFloat(styles.getPropertyValue('--watch-popover-viewport-margin')) || 0
    const spaceAbove = Math.max(0, bounds.top - viewportTop - gap - margin)
    const spaceBelow = Math.max(0, viewportBottom - bounds.bottom - gap - margin)
    const above = spaceBelow < popover.scrollHeight && spaceAbove > spaceBelow

    details.dataset.placement = above ? 'above' : 'below'
    popover.style.maxHeight = `${Math.floor(above ? spaceAbove : spaceBelow)}px`
  }

  const positionOpenPopovers = () => {
    watchDetails.forEach(positionWatchPopover)
  }

  watchDetails.forEach((details) => {
    details.addEventListener('toggle', () => {
      if (!details.open) return
      watchDetails.forEach((other) => {
        if (other !== details) other.open = false
      })
      positionWatchPopover(details)
    })
  })

  document.addEventListener('pointerdown', (event) => {
    watchDetails.forEach((details) => {
      if (details.open && !details.contains(event.target)) details.open = false
    })
  })
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return
    const openDetails = watchDetails.find((details) => details.open)
    if (!openDetails) return
    openDetails.open = false
    openDetails.querySelector('summary')?.focus()
  })
  window.addEventListener('scroll', positionOpenPopovers, { passive: true })
  window.addEventListener('resize', positionOpenPopovers)
  window.visualViewport?.addEventListener('resize', positionOpenPopovers)
}

if (document.documentElement.hasAttribute('data-private-page')) {
  const root = document.documentElement
  const statusUrl = root.dataset.sessionStatusUrl
  let redirecting = false
  let eventSource
  let eventStreamOpened = false
  const sessionPanel = document.getElementById('account-session-panel')
  let refreshingSessions = false
  let refreshSessionsAgain = false
  let idleMonitor

  const leavePrivatePage = () => {
    if (redirecting) return
    redirecting = true
    root.classList.add('private-page-hidden')
    eventSource?.close()
    window.location.replace(root.dataset.loginUrl)
  }

  const checkSession = async (timeoutMs) => {
    if (redirecting || !statusUrl) return
    try {
      const response = await fetch(statusUrl, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
      })
      if (response.status === 401 || response.redirected) {
        leavePrivatePage()
        return null
      }
      if (response.ok) {
        idleMonitor?.sync(await response.json())
        return true
      }
    } catch {
      // A network error is not evidence that the session was revoked.
    }
    return false
  }

  const refreshSessions = async () => {
    if (redirecting || !sessionPanel?.dataset.sessionListUrl) return
    if (refreshingSessions) {
      refreshSessionsAgain = true
      return
    }
    refreshingSessions = true
    try {
      const response = await fetch(sessionPanel.dataset.sessionListUrl, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'text/html' },
      })
      if (response.status === 401 || response.redirected) {
        leavePrivatePage()
      } else if (response.ok) {
        const historyWasOpen = Boolean(sessionPanel.querySelector('[data-session-history]')?.open)
        sessionPanel.innerHTML = await response.text()
        const history = sessionPanel.querySelector('[data-session-history]')
        if (history && historyWasOpen) history.open = true
      }
    } catch {
      // Keep the last known list visible when the network is temporarily unavailable.
    } finally {
      refreshingSessions = false
      if (refreshSessionsAgain) {
        refreshSessionsAgain = false
        void refreshSessions()
      }
    }
  }

  if (root.dataset.sessionEventsUrl && typeof EventSource !== 'undefined') {
    eventSource = new EventSource(root.dataset.sessionEventsUrl)
    eventSource.addEventListener('revoked', leavePrivatePage)
    eventSource.addEventListener('sessions-changed', () => void refreshSessions())
    eventSource.onopen = () => {
      if (eventStreamOpened) void refreshSessions()
      eventStreamOpened = true
    }
    eventSource.onerror = () => void checkSession()
  }

  idleMonitor = initSessionIdle({ root, refreshStatus: checkSession, leavePrivatePage })
  void checkSession()

  sessionPanel?.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('[data-refresh-sessions]')) {
      void refreshSessions()
    }
  })

  document.querySelectorAll('[data-logout-form], [data-session-ending-form]').forEach((form) => {
    form.addEventListener('submit', () => eventSource?.close())
  })
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      void checkSession()
      void refreshSessions()
    }
  })
  window.addEventListener('pagehide', () => {
    eventSource?.close()
    root.classList.add('private-page-hidden')
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) window.location.reload()
  })
}
