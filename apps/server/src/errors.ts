export type ErrorCode =
  'VALIDATION_ERROR' | 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'INTERNAL_ERROR';

/** 业务错误：携带 HTTP 状态码和对外错误码，由全局 error handler 统一输出 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;

  constructor(code: ErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export const notFound = (message: string) => new AppError('NOT_FOUND', 404, message);
export const conflict = (message: string) => new AppError('CONFLICT', 409, message);
export const unauthorized = (message = '未授权') => new AppError('UNAUTHORIZED', 401, message);
export const validation = (message: string) => new AppError('VALIDATION_ERROR', 400, message);
/** 可选外部集成未配置或暂不可用：按项目规范返回 503，而不是 500 */
export const unavailable = (message: string) => new AppError('INTERNAL_ERROR', 503, message);
