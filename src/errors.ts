import { t, type Locale, type MessageKey, type MessageParams } from './i18n/index.ts';

/**
 * Errors that may be shown to the client. Any other error is answered with a generic message.
 * `message` is always English (logs, the terminal, and tool results the model reads). An error created with `userError`
 * also carries a catalog key, so the HTTP layer can show it in the user's language (`localizedMessage`).
 */
export class AppError extends Error {
  readonly status: number;
  readonly key: MessageKey | null;
  readonly params: MessageParams;

  constructor(message: string, status = 400, localized: { key: MessageKey; params?: MessageParams } | null = null) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.key = localized?.key ?? null;
    this.params = localized?.params ?? {};
  }
}

/** A user-facing error from the message catalog; its `message` is the English text. */
export function userError(key: MessageKey, params: MessageParams = {}, status = 400): AppError {
  return new AppError(t('en', key, params), status, { key, params });
}

/** The error text for a user in `locale`: the catalog text when the error has a key, otherwise its (English) message. */
export function localizedMessage(e: AppError, locale: Locale): string {
  return e.key ? t(locale, e.key, e.params) : e.message;
}

/** An error returned by the CodEase server. `code` is the `error` field of JsonRpcHandler (e.g. ItemLocked). */
export class CodeaseError extends AppError {
  readonly code: string | null;
  readonly httpStatus: number;

  constructor(message: string, httpStatus: number, code: string | null = null) {
    super(message, httpStatus === 401 ? 401 : 502);
    this.name = 'CodeaseError';
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/** A server call that is not allowed; it is rejected without touching the network. */
export class ForbiddenCall extends AppError {
  constructor(service: string, method: string, reason = 'this version only reads') {
    super(`${service}.${method} is not allowed: ${reason}.`, 403);
    this.name = 'ForbiddenCall';
  }
}
