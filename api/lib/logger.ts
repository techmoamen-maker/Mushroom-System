const LEVEL_ORDER = { debug: 10, info: 20, warn: 30, error: 40 } as const

export type LogLevel = keyof typeof LEVEL_ORDER

const REDACT_KEY_RE = /pin|token|secret|hash|password|private_key|pepper/i

function redactValue(value: unknown, depth: number): unknown {
  if (value === null || typeof value !== 'object' || depth > 4) {
    return value
  }
  if (Array.isArray(value)) {
    return value.map((v) => redactValue(v, depth + 1))
  }
  return redactKeys(value as Record<string, unknown>, depth + 1)
}

function redactKeys(record: Record<string, unknown>, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (REDACT_KEY_RE.test(key)) {
      out[key] = '[redacted]'
    } else {
      out[key] = redactValue(value, depth)
    }
  }
  return out
}

export type LogContext = Record<string, unknown>

function orderedLevel(level: LogLevel): number {
  return LEVEL_ORDER[level]
}

class Logger {
  constructor(private readonly base: LogContext = {}) {}

  child(extra: LogContext): Logger {
    return new Logger({ ...this.base, ...extra })
  }

  debug(msg: string, ctx: LogContext = {}): void {
    this.emit('debug', msg, ctx)
  }

  info(msg: string, ctx: LogContext = {}): void {
    this.emit('info', msg, ctx)
  }

  warn(msg: string, ctx: LogContext = {}): void {
    this.emit('warn', msg, ctx)
  }

  error(msg: string, ctx: LogContext = {}): void {
    this.emit('error', msg, ctx)
  }

  private emit(level: LogLevel, msg: string, ctx: LogContext): void {
    const configured = getLogLevel()
    if (orderedLevel(level) < orderedLevel(configured)) {
      return
    }
    const line = {
      ts: new Date().toISOString(),
      level,
      msg,
      ...redactKeys({ ...this.base, ...ctx }),
    }
    process.stdout.write(`${JSON.stringify(line)}\n`)
  }
}

function getLogLevel(): LogLevel {
  const raw = process.env['LOG_LEVEL']
  if (raw === 'debug' || raw === 'info' || raw === 'warn' || raw === 'error') {
    return raw
  }
  return 'info'
}

export const logger = new Logger()
