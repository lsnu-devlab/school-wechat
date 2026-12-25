import type { ApiResult, ErrorCode } from '../../shared/errors'
import { diagnostic } from './diagnostics'

export class BusinessError extends Error {
  constructor(public readonly code: ErrorCode, message: string, public readonly details?: unknown) {
    super(message)
    this.name = 'BusinessError'
  }
}
export function failure(error: unknown): ApiResult<never> {
  if (!(error instanceof BusinessError)) diagnostic('unexpected_backend_error',error)
  return {
    success: false,
    error: error instanceof BusinessError
      ? { code: error.code, message: error.message, ...(error.details !== undefined ? { details: error.details } : {}) }
      : { code: 'INTERNAL_ERROR', message: '服务暂时不可用，请稍后重试' },
  }
}
