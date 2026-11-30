export function initSessionIdle({ root, refreshStatus, leavePrivatePage }) {
  const dialog = document.getElementById('session-idle-dialog')
  const form = document.getElementById('session-activity-form')
  const logoutForm = document.querySelector('[data-logout-form]')
  const countdown = dialog?.querySelector('[data-idle-countdown]')
  const continueButton = dialog?.querySelector('[data-idle-continue]')
  const logoutButton = dialog?.querySelector('[data-idle-logout]')
  const soundButton = document.querySelector('[data-session-sound]')
  if (!(dialog instanceof HTMLDialogElement) || !(form instanceof HTMLFormElement)) {
    return { sync() {} }
  }

  let warningAt = 0
  let expiresAt = 0
  let latestActivityAt = 0
  let pingIntervalMs = 0
  let statusRequestTimeoutMs = 0
  let lastPingAt = 0
  let pingTimer
  let pingInFlight = false
  let activityAfterPing = false
  let checkingDeadline = false
  let exiting = false
  let soundContext
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('session-idle') : null

  const closeWarning = () => {
    if (dialog.open) dialog.close()
  }

  const logout = () => {
    if (exiting) return
    exiting = true
    closeWarning()
    channel?.postMessage({ type: 'logout' })
    if (logoutForm instanceof HTMLFormElement) logoutForm.requestSubmit()
    else leavePrivatePage()
  }

  const playWarningSound = () => {
    if (!soundContext || soundContext.state !== 'running') return
    try {
      const oscillator = soundContext.createOscillator()
      const gain = soundContext.createGain()
      oscillator.type = 'sine'
      oscillator.frequency.value = 660
      gain.gain.setValueAtTime(0.035, soundContext.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.001, soundContext.currentTime + 0.2)
      oscillator.connect(gain).connect(soundContext.destination)
      oscillator.start()
      oscillator.stop(soundContext.currentTime + 0.2)
    } catch {
      // Browser audio permissions must not interfere with the session timer.
    }
  }

  const unlockSound = async () => {
    const AudioContext = window.AudioContext || window.webkitAudioContext
    if (!AudioContext) return
    try {
      soundContext ??= new AudioContext()
      if (soundContext.state !== 'running') await soundContext.resume()
      if (soundContext.state === 'running' && soundButton) {
        soundButton.setAttribute('aria-label', 'Odtwórz dźwięk testowy ostrzeżenia')
        soundButton.setAttribute('title', 'Odtwórz dźwięk testowy ostrzeżenia')
      }
    } catch {
      // Some browsers prevent audio until the user permits it.
    }
  }

  const sync = (status, broadcast = false) => {
    if (
      !status ||
      !Number.isFinite(status.serverNow) ||
      !Number.isFinite(status.lastActivityAt) ||
      !Number.isFinite(status.warningAt) ||
      !Number.isFinite(status.expiresAt) ||
      !Number.isFinite(status.activityPingIntervalSeconds) ||
      !Number.isFinite(status.statusRequestTimeoutMs)
    ) {
      return
    }
    if (status.lastActivityAt < latestActivityAt) return
    const offset = Date.now() - status.serverNow
    latestActivityAt = status.lastActivityAt
    warningAt = status.warningAt + offset
    expiresAt = status.expiresAt + offset
    pingIntervalMs = status.activityPingIntervalSeconds * 1000
    statusRequestTimeoutMs = status.statusRequestTimeoutMs
    if (Date.now() < warningAt) closeWarning()
    if (broadcast) {
      channel?.postMessage({
        type: 'activity',
        lastActivityAt: latestActivityAt,
        warningAt,
        expiresAt,
        pingIntervalMs,
        statusRequestTimeoutMs,
      })
    }
    tick()
  }

  const ping = async () => {
    if (exiting || pingInFlight || dialog.open) return
    pingInFlight = true
    lastPingAt = Date.now()
    try {
      const response = await fetch(root.dataset.sessionActivityUrl, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        body: new URLSearchParams(new FormData(form)),
        headers: { Accept: 'application/json' },
      })
      if (response.status === 401 || response.redirected) return leavePrivatePage()
      if (response.ok) sync(await response.json(), true)
    } catch {
      // The server remains authoritative; a failed heartbeat never extends the deadline.
    } finally {
      pingInFlight = false
      if (activityAfterPing) {
        activityAfterPing = false
        schedulePing()
      }
    }
  }

  const schedulePing = () => {
    if (exiting || dialog.open || pingTimer) return
    const delay = Math.max(0, lastPingAt + pingIntervalMs - Date.now())
    pingTimer = window.setTimeout(() => {
      pingTimer = undefined
      void ping()
    }, delay)
  }

  const onActivity = (event) => {
    if (exiting || dialog.open || document.hidden || !event.isTrusted) return
    if (event.type === 'pointerdown' || event.type === 'keydown') void unlockSound()
    if (pingInFlight) activityAfterPing = true
    else schedulePing()
  }

  const tick = () => {
    if (exiting || !warningAt) return
    const now = Date.now()
    if (now >= expiresAt) {
      if (document.hidden) return
      if (checkingDeadline) return
      checkingDeadline = true
      void refreshStatus(statusRequestTimeoutMs).then((valid) => {
        checkingDeadline = false
        if (valid === null) return
        if (valid && Date.now() < expiresAt) return
        logout()
      })
      return
    }
    if (now >= warningAt) {
      if (!dialog.open) {
        dialog.showModal()
        continueButton?.focus()
        playWarningSound()
      }
      if (countdown) countdown.textContent = String(Math.max(1, Math.ceil((expiresAt - now) / 1000)))
    }
  }

  continueButton?.addEventListener('click', async () => {
    if (exiting) return
    continueButton.disabled = true
    try {
      const response = await fetch(root.dataset.sessionActivityUrl, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        body: new URLSearchParams(new FormData(form)),
        headers: { Accept: 'application/json' },
      })
      if (response.status === 401 || response.redirected) return leavePrivatePage()
      if (response.ok) sync(await response.json(), true)
    } catch {
      // Keep the warning visible; do not claim an unsuccessful renewal worked.
    } finally {
      continueButton.disabled = false
    }
  })
  logoutButton?.addEventListener('click', logout)
  soundButton?.addEventListener('click', async () => {
    await unlockSound()
    playWarningSound()
  })
  dialog.addEventListener('cancel', (event) => event.preventDefault())
  channel?.addEventListener('message', (event) => {
    if (event.data?.type === 'logout') return leavePrivatePage()
    if (event.data?.type !== 'activity') return
    const next = event.data
    if (!Number.isFinite(next.lastActivityAt) || next.lastActivityAt < latestActivityAt) return
    latestActivityAt = next.lastActivityAt
    warningAt = next.warningAt
    expiresAt = next.expiresAt
    pingIntervalMs = next.pingIntervalMs
    statusRequestTimeoutMs = next.statusRequestTimeoutMs
    if (Date.now() < warningAt) closeWarning()
    tick()
  })
  for (const name of ['pointerdown', 'keydown', 'input', 'scroll']) {
    document.addEventListener(name, onActivity, { passive: true })
  }
  window.setInterval(tick, 250)
  return { sync }
}
