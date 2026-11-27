/**
 * Structured application error used by both backend adapters.
 */
export class AppError extends Error {
  /**
   * @param {string} code stable machine-readable code
   * @param {string} message human-readable message
   * @param {{status?:number, fields?:Record<string,string>, cause?:unknown, details?:any}} [options]
   */
  constructor(code, message, options = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = options.status || 400;
    this.fields = options.fields || {};
    this.details = options.details;
    this.cause = options.cause;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      status: this.status,
      fields: this.fields,
      details: this.details
    };
  }
}

export function isAppError(error) {
  return error instanceof AppError;
}

export function toAppError(error, fallbackCode = 'UNEXPECTED_ERROR') {
  if (isAppError(error)) return error;
  const message = error?.message || 'Something went wrong. Please try again.';
  return new AppError(fallbackCode, message, { cause: error });
}

export function formatApiError(error) {
  const appError = toAppError(error);
  return appError.message || 'Something went wrong.';
}
