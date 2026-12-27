export type ApplicationErrorCode =
  | "AMBIGUOUS_ENTITY"
  | "DATABASE_UNAVAILABLE"
  | "INVALID_QUERY"
  | "NO_DATA"
  | "PROVIDER_UNAVAILABLE"
  | "QUERY_TOO_BROAD";

export class ApplicationError extends Error {
  public readonly code: ApplicationErrorCode;
  public readonly details?: Record<string, unknown>;

  constructor(code: ApplicationErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ApplicationError";
    this.code = code;
    this.details = details;
  }
}

export function databaseUnavailable(cause: unknown): ApplicationError {
  const detail = cause instanceof Error
    ? cause.message
    : cause && typeof cause === "object" && "message" in cause && typeof (cause as { message: unknown }).message === "string"
      ? (cause as { message: string }).message
      : String(cause);
  return new ApplicationError("DATABASE_UNAVAILABLE", "The verified price database is unavailable.", {
    cause: detail,
  });
}
