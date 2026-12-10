export class AppError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.status = status;
  }
}

export function createError(message, status = 500) {
  return new AppError(message, status);
}
