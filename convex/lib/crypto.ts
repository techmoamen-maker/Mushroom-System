import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js'

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

export function bytesToBase64url(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  for (; i + 2 < bytes.length; i += 3) {
    const chunk = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    out += B64_ALPHABET[(chunk >> 18) & 63]
    out += B64_ALPHABET[(chunk >> 12) & 63]
    out += B64_ALPHABET[(chunk >> 6) & 63]
    out += B64_ALPHABET[chunk & 63]
  }
  const remaining = bytes.length - i
  if (remaining === 1) {
    const chunk = (bytes[i] ?? 0) << 16
    out += B64_ALPHABET[(chunk >> 18) & 63]
    out += B64_ALPHABET[(chunk >> 12) & 63]
  } else if (remaining === 2) {
    const chunk = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8)
    out += B64_ALPHABET[(chunk >> 18) & 63]
    out += B64_ALPHABET[(chunk >> 12) & 63]
    out += B64_ALPHABET[(chunk >> 6) & 63]
  }
  return out
}

export function base64urlToBytes(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) {
    throw new Error('invalid base64url')
  }
  const lookup = new Map<string, number>()
  for (let index = 0; index < B64_ALPHABET.length; index++) {
    lookup.set(B64_ALPHABET[index] as string, index)
  }
  const out: number[] = []
  let buffer = 0
  let bits = 0
  for (const char of value) {
    const digit = lookup.get(char)
    if (digit === undefined) {
      throw new Error('invalid base64url')
    }
    buffer = (buffer << 6) | digit
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((buffer >> bits) & 0xff)
    }
  }
  return Uint8Array.from(out)
}

export function utf8ToBase64url(value: string): string {
  return bytesToBase64url(utf8ToBytes(value))
}

export function base64urlToUtf8(value: string): string {
  return new TextDecoder().decode(base64urlToBytes(value))
}

export function hmacSha256Hex(secret: string, body: string): string {
  return bytesToHex(hmac(sha256, utf8ToBytes(secret), utf8ToBytes(body)))
}

export function hmacSha256Base64url(secret: string, body: string): string {
  return bytesToBase64url(hmac(sha256, utf8ToBytes(secret), utf8ToBytes(body)))
}

export function sha256Hex(value: string): string {
  return bytesToHex(sha256(utf8ToBytes(value)))
}

export function sha256HexBytes(value: Uint8Array): string {
  return bytesToHex(sha256(value))
}

export function hexToBytesSafe(value: string): Uint8Array | null {
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(value)) {
    return null
  }
  return hexToBytes(value.toLowerCase())
}

/** Constant-time comparison over the raw bytes; unequal lengths still scan the shorter side. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  const length = Math.max(a.length, b.length)
  let diff = a.length === b.length ? 0 : 1
  for (let index = 0; index < length; index++) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0)
  }
  return diff === 0
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`
  }
  const record = value as Record<string, unknown>
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(',')}}`
}

function fallbackHex(bytes: number): string {
  const parts: string[] = []
  let produced = 0
  while (produced < bytes) {
    const chunk = Math.floor(Math.random() * 0x100000000)
      .toString(16)
      .padStart(8, '0')
    parts.push(chunk)
    produced += 4
  }
  return parts.join('').slice(0, bytes * 2)
}

/**
 * App-level document ids. Convex's `_id` stays the real identity; this string is what the
 * client, references and audit rows carry. Web Crypto is available in the Convex runtime;
 * the Math.random branch keeps older isolates working rather than failing a write.
 */
export function newId(): string {
  const cryptoApi = (globalThis as { crypto?: Crypto }).crypto
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') {
    try {
      return cryptoApi.randomUUID()
    } catch {
      // fall through to the hex fallback
    }
  }
  if (cryptoApi !== undefined && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoApi.getRandomValues(bytes)
    return bytesToHex(bytes)
  }
  return fallbackHex(16)
}

export function randomHex(byteCount: number): string {
  const cryptoApi = (globalThis as { crypto?: Crypto }).crypto
  if (cryptoApi !== undefined && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = new Uint8Array(byteCount)
    cryptoApi.getRandomValues(bytes)
    return bytesToHex(bytes)
  }
  return fallbackHex(byteCount)
}
