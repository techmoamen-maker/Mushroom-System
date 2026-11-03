export const ERROR_CODES = {
  VALIDATION_FAILED: [400, 'البيانات المدخلة غير صحيحة', false],
  INVALID_CURSOR: [400, 'مرجع الصفحة غير صالح', false],
  REASON_REQUIRED: [400, 'السبب مطلوب لهذه العملية', false],
  PRICE_REQUIRED: [400, 'لازم تحدد السعر للصنف ده', false],
  RANGE_TOO_LARGE: [400, 'الفترة أكبر من المسموح', false],
  PERIOD_INVALID: [400, 'الفترة غير صالحة', false],
  SYNC_NOT_SUPPORTED: [400, 'المجموعة دي مش مدعومة في المزامنة', false],
  AUTH_REQUIRED: [401, 'لازم تسجيل الدخول', false],
  AUTH_INVALID_PIN: [401, 'الرقم السري غلط', false],
  AUTH_EXPIRED: [401, 'انتهت الجلسة، أدخل الرقم السري تاني', false],
  AUTH_REVOKED: [401, 'الجلسة اتقفلت', false],
  DEVICE_UNAUTHORIZED: [401, 'جهاز الحساس غير معروف', false],
  FORBIDDEN: [403, 'مالكش صلاحية للعملية دي', false],
  APPROVAL_LIMIT_EXCEEDED: [403, 'المبلغ أكبر من حد الاعتماد بتاعك', false],
  AUTH_USER_INACTIVE: [403, 'المستخدم موقوف', false],
  NOT_FOUND: [404, 'السجل غير موجود', false],
  AUTH_LOCKED: [423, 'تم قفل الحساب مؤقتاً بعد محاولات خاطئة', false],
  CONFLICT_VERSION: [409, 'البيانات اتعدلت على جهاز تاني', false],
  IDEMPOTENCY_MISMATCH: [409, 'نفس الطلب اتكرر ببيانات مختلفة', false],
  CYCLE_CLOSED: [409, 'الدورة مقفولة ومينفعش تتعدل', false],
  CYCLE_ALREADY_ACTIVE: [409, 'في دورة نشطة بالفعل في الصوبة دي', false],
  CYCLE_ALREADY_CLOSED: [409, 'الدورة مقفولة بالفعل', false],
  CYCLE_HAS_DRAFT_DOCS: [409, 'في فواتير أو مصاريف مسودة لازم تتقفل الأول', false],
  INVALID_PHASE_TRANSITION: [409, 'المرحلة دي مش مسموحة بعد المرحلة الحالية', false],
  STOCK_INSUFFICIENT: [409, 'الكمية المتاحة في المخزن أقل من المطلوب', false],
  SAFETY_STOCK_BLOCKED: [409, 'الصرف هيوصل تحت حد الأمان', false],
  CREDIT_LIMIT_EXCEEDED: [409, 'حد الائتمان للعميل اتعدى', false],
  OVERPAYMENT: [409, 'المبلغ المدفوع أكبر من المتبقي', false],
  INVOICE_VOID: [409, 'الفاتورة ملغية', false],
  ALREADY_DECIDED: [409, 'الطلب اتحدد قبل كده', false],
  RETURN_EXCEEDS_SOLD: [409, 'المرتجع أكبر من الكمية المبيعة', false],
  FIELD_DERIVED: [409, 'الحقل ده محسوب ومينفعش يتخزن', false],
  PAYLOAD_TOO_LARGE: [413, 'حجم البيانات أكبر من المسموح', false],
  LEGACY_STORE_RETIRED: [410, 'طريقة الحفظ القديمة اتلغت', false],
  RATE_LIMITED: [429, 'محاولات كتير، حاول بعد شوية', true],
  INTERNAL: [500, 'حصل خطأ غير متوقع، جرّب تاني', true],
  UPSTREAM_UNAVAILABLE: [503, 'الخدمة مش متاحة دلوقتي', true],
  AI_NOT_CONFIGURED: [501, 'خدمة التشخيص مش مفعّلة', false],
} as const satisfies Record<string, readonly [number, string, boolean]>

export type ApiErrorCode = keyof typeof ERROR_CODES

export interface ApiErrorDetails {
  field?: string
  [key: string]: unknown
}

export class ApiError extends Error {
  readonly code: ApiErrorCode
  readonly http: number
  readonly retryable: boolean
  readonly details?: ApiErrorDetails

  private constructor(
    code: ApiErrorCode,
    http: number,
    message: string,
    retryable: boolean,
    details?: ApiErrorDetails,
  ) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.http = http
    this.retryable = retryable
    this.details = details
  }

  static make(code: ApiErrorCode, details?: ApiErrorDetails): ApiError {
    const [http, message, retryable] = ERROR_CODES[code]
    return new ApiError(code, http, message, retryable, details)
  }
}

export function isApiError(err: unknown): err is ApiError {
  return err instanceof ApiError
}

/** Crosses the query/mutation boundary: only the code and JSON-safe details survive. */
export interface SerializedError {
  code: ApiErrorCode
  details?: ApiErrorDetails
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: SerializedError }

export function fail(code: ApiErrorCode, details?: ApiErrorDetails): { ok: false; error: SerializedError } {
  return { ok: false, error: details === undefined ? { code } : { code, details } }
}

export function serializeError(err: unknown): SerializedError {
  if (isApiError(err)) {
    return err.details === undefined
      ? { code: err.code }
      : { code: err.code, details: err.details }
  }
  return { code: 'INTERNAL' }
}

export function errorResponseBody(
  error: SerializedError,
  correlationId: string,
): {
  error: {
    code: ApiErrorCode
    message: string
    retryable: boolean
    correlation_id: string
    details?: ApiErrorDetails
  }
} {
  const [, message, retryable] = ERROR_CODES[error.code]
  const body: {
    error: {
      code: ApiErrorCode
      message: string
      retryable: boolean
      correlation_id: string
      details?: ApiErrorDetails
    }
  } = {
    error: { code: error.code, message, retryable, correlation_id: correlationId },
  }
  if (error.details !== undefined) {
    body.error.details = error.details
  }
  return body
}

export function httpStatusOf(error: SerializedError): number {
  return ERROR_CODES[error.code][0]
}
