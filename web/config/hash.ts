import env from '#start/env'
import { defineConfig, drivers } from '@adonisjs/core/hash'
import app from '@adonisjs/core/services/app'

// OWASP's 16 MiB scrypt profile requires p >= 5 at N=2^14, r=8.
// Only the isolated test suite uses a smaller N.
const minimumParallelization = 5
const parallelization = env.get('PASSWORD_SCRYPT_PARALLELIZATION') ?? minimumParallelization
if (!Number.isSafeInteger(parallelization) || parallelization < minimumParallelization) {
  throw new Error(
    `PASSWORD_SCRYPT_PARALLELIZATION musi być liczbą całkowitą co najmniej ${minimumParallelization}.`
  )
}

const scrypt = {
  cost: app.inTest ? 1024 : 16384,
  blockSize: 8,
  maxMemory: 33554432,
}

export const passwordScrypt = { ...scrypt, parallelization }

const hashConfig = defineConfig({
  default: 'scrypt',
  list: {
    scrypt: drivers.scrypt(passwordScrypt),
    // Keep the existing work factor for expiring, rate-limited verification codes.
    verification: drivers.scrypt(scrypt),
  },
})

export default hashConfig

declare module '@adonisjs/core/types' {
  export interface HashersList extends InferHashers<typeof hashConfig> {}
}
