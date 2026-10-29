import { randomBytes, scryptSync } from 'node:crypto'

const SALT_BYTES = 16
const SCRYPT_KEYLEN = 64
const PIN_RE = /^\d{4}$/

function main(): void {
  const args = process.argv.slice(2)
  if (args.length === 0 || args.length > 4) {
    process.stderr.write('usage: npm run hash-pins -- <pin1> [pin2] [pin3] [pin4]\n')
    process.stderr.write('Each pin is exactly 4 digits. Output is written to stdout only.\n')
    process.exit(1)
  }
  for (const [index, pin] of args.entries()) {
    if (!PIN_RE.test(pin)) {
      process.stderr.write(`argument ${index + 1} is not a 4-digit pin; skipped (value not echoed)\n`)
      process.exitCode = 1
      continue
    }
    const salt = randomBytes(SALT_BYTES).toString('hex')
    const key = scryptSync(pin, salt, SCRYPT_KEYLEN).toString('hex')
    process.stdout.write(`PIN_HASH_USER_${index + 1}=${salt}:${key}\n`)
  }
  if (process.exitCode === undefined || process.exitCode === 0) {
    process.stderr.write(
      'Set the values above as PIN_HASH_USER_1..4 in the server environment only. Never commit them.\n',
    )
  }
}

main()
