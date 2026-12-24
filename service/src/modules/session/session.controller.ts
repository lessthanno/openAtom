import { Body, Controller, Delete, Get, Header, HttpCode, Param, Post, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";

import { CurrentUser } from "@/common/decorators/current-user.decorator";
import type { AuthUser } from "@/common/guards/auth.guard";
import { SessionService } from "./session.service";
import { AnswerDecisionDto, CreateSessionDto, UpsertSessionDto } from "./dto";

@ApiTags("session")
@ApiBearerAuth()
@Controller("session")
export class SessionController {
  constructor(private readonly service: SessionService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  list(@CurrentUser() user: AuthUser, @Query("covers") covers?: string) {
    return this.service.list(user, covers === "1");
  }

  @Post()
  @HttpCode(200)
  create(@CurrentUser() user: AuthUser, @Body() body: CreateSessionDto) {
    return this.service.create(user, body);
  }

  @Get(":sid")
  @Header("Cache-Control", "private, no-store")
  get(@CurrentUser() user: AuthUser, @Param("sid") sid: string, @Query("exists") exists?: string) {
    return exists === "1" ? this.service.checkAccess(user, sid) : this.service.get(user, sid);
  }

  @Put(":sid")
  upsert(@CurrentUser() user: AuthUser, @Param("sid") sid: string, @Body() body: UpsertSessionDto) {
    return this.service.upsert(user, sid, body);
  }

  @Delete(":sid")
  remove(@CurrentUser() user: AuthUser, @Param("sid") sid: string) {
    return this.service.remove(user, sid);
  }

  @Post(":sid/answer")
  @HttpCode(200)
  answer(@CurrentUser() user: AuthUser, @Param("sid") sid: string, @Body() body: AnswerDecisionDto) {
    return this.service.answerDecision(user, sid, body);
  }
}
