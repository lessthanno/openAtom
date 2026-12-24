import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import type { AuthUser } from "../guards/auth.guard";

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser | undefined => {
  const req = ctx.switchToHttp().getRequest();
  return req.user;
});
