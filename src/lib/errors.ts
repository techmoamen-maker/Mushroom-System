export interface ServerErrorBody {
  error?: {
    code?: string
    message?: string
    retryable?: boolean
    correlation_id?: string
    details?: Record<string, unknown>
  }
}

export const NETWORK_ERROR_CODE = 'NETWORK_UNAVAILABLE'
export const NETWORK_ERROR_MESSAGE = 'مفيش اتصال بالسيرفر، جرّب تاني'

/** One error shape for every client call, mirroring the server envelope. */
export class ClientError extends Error {
  readonly code: string
  readonly status: number
  readonly retryable: boolean
  readonly correlationId: string | null
  readonly details: Record<string, unknown> | undefined

  constructor(input: {
    code: string
    message: string
    status: number
    retryable: boolean
    correlationId?: string | null
    details?: Record<string, unknown>
  }) {
    super(input.message)
    this.name = 'ClientError'
    this.code = input.code
    this.status = input.status
    this.retryable = input.retryable
    this.correlationId = input.correlationId ?? null
    this.details = input.details
  }
}

export function fromServerBody(status: number, body: ServerErrorBody): ClientError {
  const error = body.error
  return new ClientError({
    code: error?.code ?? 'INTERNAL',
    message: error?.message ?? 'حصل خطأ غير متوقع، جرّب تاني',
    status,
    retryable: error?.retryable ?? (status >= 500 || status === 429),
    correlationId: error?.correlation_id ?? null,
    details: error?.details,
  })
}

export function networkError(cause: unknown): ClientError {
  return new ClientError({
    code: NETWORK_ERROR_CODE,
    message: NETWORK_ERROR_MESSAGE,
    status: 0,
    retryable: true,
    details: { cause: cause instanceof Error ? cause.message : String(cause) },
  })
}

/** 4xx other than 408/429 will never succeed by retrying. */
export function isPermanentFailure(err: ClientError): boolean {
  return err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429
}
