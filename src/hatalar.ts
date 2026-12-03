/** İstemciye gösterilebilecek hatalar. Diğer hatalar genel bir mesajla döner. */
export class AppError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = 'AppError';
    this.status = status;
  }
}

/** CodEase sunucusunun döndürdüğü hata. `code` JsonRpcHandler'ın `error` alanıdır (ör. ItemLocked). */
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

/** Bu aşamada izin verilmeyen bir sunucu çağrısı; ağa çıkmadan reddedilir. */
export class YasakCagri extends AppError {
  constructor(service: string, method: string, neden = 'bu sürüm yalnızca okur') {
    super(`${service}.${method} çağrısına izin yok: ${neden}.`, 403);
    this.name = 'YasakCagri';
  }
}
