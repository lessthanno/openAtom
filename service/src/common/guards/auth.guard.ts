import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { FastifyRequest } from "fastify";
import { PrismaService } from "@/infra/prisma/prisma.service";
import { verifyVisitorToken } from "@/modules/visitor/visitor-token";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";

export type AuthUser = { id: string; protectProjects?: boolean };

/** Every route needs a visitor token unless it is marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [ctx.getHandler(), ctx.getClass()])) return true;

    const req = ctx.switchToHttp().getRequest<FastifyRequest & { user?: AuthUser }>();
    const header = req.headers.authorization;
    const id = header?.startsWith("Bearer ") ? verifyVisitorToken(header.slice(7)) : null;
    const user = id ? await this.prisma.user.findUnique({ where: { id }, select: { id: true } }) : null;
    if (!user) {
      throw new UnauthorizedException({ code: header ? "TOKEN_INVALID" : "UNAUTHORIZED", message: "Visitor identity expired. Refresh the page." });
    }
    req.user = user;
    return true;
  }
}
