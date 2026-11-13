// Credentials for the live QA scripts.
//
// The PINs live in `.env.qa`, which is gitignored and never committed. A script that
// reads one must fail loudly when it is missing — a silent `undefined` turns into a
// login attempt with an empty PIN, which is both a useless error and a lockout risk.
import dotenv from 'dotenv'

dotenv.config({ path: '.env.qa' })

/** The value of a QA credential, or a clear error naming the missing variable. */
export function qaEnv(name) {
  const value = process.env[name]
  if (value === undefined || value === '') {
    throw new Error(
      `${name} is not set. Put it in .env.qa (gitignored) before running this script.`,
    )
  }
  return value
}
