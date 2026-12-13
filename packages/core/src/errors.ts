import type { PublicErrorCode } from '@switchbot-ai/contracts';

/** Only the code crosses the app boundary. Never attach an upstream cause/body. */
export class AppError extends Error {
  constructor(readonly code: PublicErrorCode) {
    super(code);
    this.name = 'AppError';
  }
}

export function publicErrorCode(error: unknown): PublicErrorCode {
  return error instanceof AppError ? error.code : 'upstream_error';
}
