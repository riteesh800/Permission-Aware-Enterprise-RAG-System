export class HttpError extends Error {
  public readonly statusCode: number;
  public readonly detail: string;

  constructor(statusCode: number, detail: string) {
    super(detail);
    this.name = "HttpError";
    this.statusCode = statusCode;
    this.detail = detail;
  }
}
