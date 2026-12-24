import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from "@nestjs/common";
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
  list(@CurrentUser() user: AuthUser) {
    return this.service.list(user);
  }

  @Post()
  @HttpCode(200)
  create(@CurrentUser() user: AuthUser, @Body() body: CreateSessionDto) {
    return this.service.create(user, body);
  }

  @Get(":sid")
  get(@CurrentUser() user: AuthUser, @Param("sid") sid: string) {
    return this.service.get(user, sid);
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
