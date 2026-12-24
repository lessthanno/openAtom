import { ArgumentsHost, Catch, ExceptionFilter } from "@nestjs/common";
import { ZodValidationException } from "nestjs-zod";
import type { FastifyReply } from "fastify";

@Catch(ZodValidationException)
export class ZodExceptionFilter implements ExceptionFilter {
  catch(exception: ZodValidationException, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<FastifyReply>();
    res.status(400).send({
      error: {
        code: "VALIDATION",
        message: "Request validation failed",
        details: exception.getZodError().flatten(),
      },
    });
  }
}
