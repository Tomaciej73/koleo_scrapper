import { chromium } from 'playwright'

const baseUrlValue = process.env.QA_BASE_URL
if (!baseUrlValue) {
  console.error('Ustaw QA_BASE_URL na adres testowanej aplikacji.')
  process.exit(2)
}

const baseUrl = new URL(baseUrlValue)
if (!['http:', 'https:'].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password) {
  console.error('QA_BASE_URL musi być adresem HTTP(S) bez danych logowania.')
  process.exit(2)
}

const authState = process.env.QA_STORAGE_STATE
const failures = []
const browser = await chromium.launch({ headless: true })

async function inspect(context, path, expectedPath, viewportLabel) {
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })

  try {
    const response = await page.goto(new URL(path, baseUrl).href, {
      waitUntil: 'domcontentloaded',
      timeout: 20_000,
    })
    await page.locator('body').waitFor()
    const result = await page.evaluate(() => ({
      path: location.pathname,
      title: document.title,
      heading: document.querySelector('h1')?.textContent?.trim() ?? '',
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      rawTemplate: /@(?:svg|link|end)\b/.test(document.body.innerText),
      brokenImages: [...document.images].filter((image) => !image.complete || !image.naturalWidth)
        .length,
    }))
    const issues = []
    if (response?.status() !== 200) issues.push(`HTTP ${response?.status() ?? 'brak odpowiedzi'}`)
    if (result.path !== expectedPath) issues.push(`przekierowanie do ${result.path}`)
    if (!result.title || !result.heading) issues.push('brak tytułu lub nagłówka H1')
    if (result.overflow > 1) issues.push(`poziome przewijanie: ${result.overflow} px`)
    if (result.rawTemplate) issues.push('surowe dyrektywy szablonu na stronie')
    if (result.brokenImages) issues.push(`uszkodzone obrazy: ${result.brokenImages}`)
    if (errors.length) issues.push(`błędy przeglądarki: ${errors.join(' | ').slice(0, 300)}`)

    const label = `${viewportLabel} ${path}`
    console.log(`${issues.length ? 'FAIL' : 'OK'} ${label} -> ${result.path} ${result.heading}`)
    for (const issue of issues) failures.push(`${label}: ${issue}`)
    return page
  } catch (error) {
    failures.push(`${viewportLabel} ${path}: ${error.message}`)
    console.log(`FAIL ${viewportLabel} ${path}`)
    await page.close()
    return null
  }
}

async function checkGuest(viewport, label) {
  const context = await browser.newContext({ viewport })
  try {
    for (const path of ['/', '/signup', '/login', '/forgot-password']) {
      const page = await inspect(context, path, path, label)
      if (!page) continue

      const navigation = {
        '/': ['Zacznij bezpłatnie', '/signup'],
        '/signup': ['Zaloguj się', '/login'],
        '/login': ['Nie pamiętasz hasła?', '/forgot-password'],
        '/forgot-password': ['Wróć do logowania', '/login'],
      }[path]

      if (path === '/signup' || path === '/login') {
        if ((await page.locator('input:required').count()) === 0) {
          failures.push(`${label} ${path}: formularz nie oznacza wymaganych pól`)
        } else {
          await page.locator('button[type="submit"]').first().click()
          if ((await page.locator('input:invalid').count()) === 0) {
            failures.push(`${label} ${path}: pusty formularz nie został zablokowany`)
          }
        }
      }
      await page.getByRole('link', { name: navigation[0] }).click()
      if (new URL(page.url()).pathname !== navigation[1]) {
        failures.push(`${label} ${path}: odnośnik „${navigation[0]}” nie działa`)
      }
      await page.close()
    }

    for (const path of ['/dashboard', '/favorites', '/account']) {
      const page = await inspect(context, path, '/login', label)
      await page?.close()
    }
  } finally {
    await context.close()
  }
}

async function checkAuthenticated(viewport, label) {
  if (!authState) return
  const context = await browser.newContext({ viewport, storageState: authState })
  try {
    const paths = [
      '/dashboard',
      '/favorites',
      '/account',
      '/account/security/2fa',
      '/account/security/sessions',
      '/account/security/password',
      '/account/data',
    ]
    for (const path of paths) {
      const page = await inspect(context, path, path, `${label} zalogowany`)
      if (!page) continue

      if (path === '/favorites') {
        const filters = page.locator('nav[aria-label="Filtruj monitorowane połączenia"] a')
        for (let index = 0; index < (await filters.count()); index++) {
          const href = await filters.nth(index).getAttribute('href')
          await filters.nth(index).click()
          if (page.url() !== new URL(href, baseUrl).href) {
            failures.push(`${label} /favorites: filtr ${href} nie działa`)
          }
        }
      }

      if (path === '/account/security/sessions') {
        const history = page.locator('#account-session-history')
        if ((await history.count()) === 1) {
          await history.locator('summary').click()
          if ((await history.getAttribute('open')) === null) {
            failures.push(`${label} ${path}: nie można rozwinąć historii sesji`)
          }
        } else {
          failures.push(`${label} ${path}: brak panelu historii sesji`)
        }
      }
      await page.close()
    }
  } finally {
    await context.close()
  }
}

try {
  for (const [label, viewport] of [
    ['desktop', { width: 1365, height: 900 }],
    ['telefon', { width: 390, height: 844 }],
    ['mały telefon', { width: 320, height: 700 }],
  ]) {
    await checkGuest(viewport, label)
    await checkAuthenticated(viewport, label)
  }
} finally {
  await browser.close()
}

if (!authState) {
  console.log('Pominięto ekrany po zalogowaniu: nie ustawiono QA_STORAGE_STATE.')
}
for (const failure of failures) console.error(`- ${failure}`)
console.log(`Wynik QA: ${failures.length} problemów.`)
if (failures.length) process.exitCode = 1
