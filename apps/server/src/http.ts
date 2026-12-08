export const VERSION = '0.1.0';

export function ok<T>(data: T) {
  return { success: true as const, data };
}
