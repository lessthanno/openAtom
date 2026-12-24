import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { InjectPinoLogger, PinoLogger } from "nestjs-pino";

type RequestContext = {
  id?: unknown;
  raw?: { id?: unknown };
  url?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function fallbackMessage(status: number): string {
  switch (status) {
    case HttpStatus.BAD_REQUEST:
      return "The request is invalid.";
    case HttpStatus.UNAUTHORIZED:
      return "Authentication is required.";
    case HttpStatus.FORBIDDEN:
      return "You do not have permission to perform this action.";
    case HttpStatus.NOT_FOUND:
      return "The requested resource was not found.";
    case HttpStatus.CONFLICT:
      return "The request conflicts with the current resource state.";
    case HttpStatus.UNPROCESSABLE_ENTITY:
      return "The request could not be processed.";
    case HttpStatus.TOO_MANY_REQUESTS:
      return "Too many requests. Try again later.";
    default:
      return status >= HttpStatus.INTERNAL_SERVER_ERROR ? "The service could not complete the request." : "Request failed.";
  }
}

@Catch(HttpException)
export class HttpExceptionFilter implements ExceptionFilter {
  constructor(
    @InjectPinoLogger(HttpExceptionFilter.name)
    private readonly log: PinoLogger
  ) {}

  catch(exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<FastifyReply>();
    const status = exception.getStatus();
    const body = exception.getResponse();

    const payload = isRecord(body) ? body : { message: String(body) };
    const nestedError = isRecord(payload.error) ? payload.error : undefined;
    const errorPayload = nestedError ?? payload;
    const request = ctx.getRequest<RequestContext>();
    const requestId =
      nonEmptyString(errorPayload.requestId) ?? nonEmptyString(payload.requestId) ?? nonEmptyString(request?.raw?.id) ?? nonEmptyString(request?.id);
    const code = nonEmptyString(errorPayload.code) ?? nonEmptyString(payload.code) ?? HttpStatus[status] ?? "ERROR";
    const message =
      nonEmptyString(errorPayload.message) ??
      nonEmptyString(payload.message) ??
      (typeof payload.error === "string" ? nonEmptyString(payload.error) : undefined) ??
      fallbackMessage(status);

    if (status >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.log.error(
        {
          err: exception,
          route: request?.url?.split("?")[0].replace(/(\/share\/)[^/]+/i, "$1[redacted]"),
          status,
          code,
        },
        "request failed"
      );
    }

    res.status(status).send({
      error: {
        code,
        message,
        details: errorPayload.details ?? payload.details,
        requestId,
        ...(typeof errorPayload.retryable === "boolean" ? { retryable: errorPayload.retryable } : {}),
        ...(typeof errorPayload.retryAfterMs === "number" ? { retryAfterMs: errorPayload.retryAfterMs } : {}),
        ...(nonEmptyString(errorPayload.llmCallId) ? { llmCallId: nonEmptyString(errorPayload.llmCallId) } : {}),
      },
    });
  }
}
