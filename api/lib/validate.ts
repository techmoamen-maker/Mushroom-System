import { z } from 'zod'

export const pinCodeSchema = z.string().regex(/^\d{4}$/)

export const farmDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export function isIsoUtc(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value)) {
    return false
  }
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    return false
  }
  return parsed.toISOString() === (parsed.getMilliseconds() === 0 ? value.replace('.000Z', 'Z') : value)
}

export const isoUtcSchema = z
  .string()
  .refine(isIsoUtc, { message: 'not ISO-8601 UTC' })

export function boundedInt(min: number, max: number): z.ZodNumber {
  return z.number().int().min(min).max(max)
}

export const idStringSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[\w\p{L}\p{N}.:-]+$/u)

const MONEY_STRING_RE = /^-?\d{1,15}$/

export const moneyStringSchema = z
  .string()
  .regex(MONEY_STRING_RE, { message: 'money must be an integer piastre decimal string' })

const controlCharsRe = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/

export function normaliseText(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, ' ').trim()
}

export function textSchema(maxLength: number): z.ZodType<string> {
  return z
    .string()
    .refine((v) => !controlCharsRe.test(v), { message: 'control characters not allowed' })
    .transform((v) => normaliseText(v))
    .refine((v) => v.length <= maxLength, { message: `text longer than ${maxLength} characters` })
}
