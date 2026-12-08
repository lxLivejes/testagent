export const VERSION = '0.1.0';

export class HttpError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}

export function httpError(statusCode: number, message: string): never {
  throw new HttpError(statusCode, message);
}

export function ok<T>(data: T) {
  return { success: true as const, data };
}
