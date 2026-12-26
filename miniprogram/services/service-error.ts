export class ServiceError extends Error {
  constructor(public code: string, message: string, public details?: unknown) {
    super(message)
    this.name = 'ServiceError'
  }
}
export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '暂时无法加载，请稍后重试'
}
