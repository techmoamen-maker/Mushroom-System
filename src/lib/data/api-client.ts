import { ClientError, fromServerBody, networkError, type ServerErrorBody } from '../errors'

export interface RequestOptions {
  body?: unknown
  idempotencyKey?: string
  ifMatch?: number
  signal?: AbortSignal
}

export interface ApiClientOptions {
  baseUrl?: string
  fetchImpl?: typeof fetch
}

export interface ApiEnvelope<T> {
  data: T
}

export interface ListEnvelope<T> {
  data: T[]
  next_cursor: string | null
}

function newIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID()
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

/**
 * Token lives in memory only (INV-5): a reload always lands on the lock screen.
 * Every non-2xx becomes a ClientError with the server's Arabic message.
 */
export class ApiClient {
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private token: string | null = null

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? '/api'
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
  }

  setToken(token: string | null): void {
    this.token = token
  }

  hasToken(): boolean {
    return this.token !== null
  }

  private async send(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json'
    }
    if (this.token !== null) {
      headers['authorization'] = `Bearer ${this.token}`
    }
    if (options.idempotencyKey !== undefined) {
      headers['idempotency-key'] = options.idempotencyKey
    }
    if (options.ifMatch !== undefined) {
      headers['if-match'] = `"${options.ifMatch}"`
    }
    try {
      return await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
      })
    } catch (err) {
      if (err instanceof ClientError) {
        throw err
      }
      throw networkError(err)
    }
  }

  private async parse<T>(res: Response): Promise<T> {
    const text = await res.text()
    let body: unknown = null
    if (text !== '') {
      try {
        body = JSON.parse(text)
      } catch {
        body = null
      }
    }
    if (!res.ok) {
      throw fromServerBody(res.status, (body ?? {}) as ServerErrorBody)
    }
    return body as T
  }

  async get<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.parse<T>(await this.send('GET', path, options))
  }

  async post<T>(path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    return this.parse<T>(
      await this.send('POST', path, {
        ...options,
        body,
        idempotencyKey: options.idempotencyKey ?? newIdempotencyKey(),
      }),
    )
  }

  async patch<T>(path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    return this.parse<T>(await this.send('PATCH', path, { ...options, body }))
  }

  async delete<T = void>(path: string, options: RequestOptions = {}): Promise<T> {
    const res = await this.send('DELETE', path, options)
    if (res.status === 204) {
      return undefined as T
    }
    return this.parse<T>(res)
  }

  async login(
    userId: string,
    pin: string,
    options: { device?: boolean } = {},
  ): Promise<{
    token: string
    expires_at: string
    must_change_pin?: boolean
    user: { id: string; name: string; role: string; permissions: string[]; pin_changed?: boolean }
  }> {
    const body = await this.post<ApiEnvelope<{
      token: string
      expires_at: string
      user: { id: string; name: string; role: string; permissions: string[]; pin_changed?: boolean }
    }>>('/auth/login', { user_id: userId, pin, ...(options.device === true ? { device: true } : {}) })
    this.token = body.data.token
    return body.data
  }

  async logout(): Promise<void> {
    await this.post('/auth/logout', {})
    this.token = null
  }
}
