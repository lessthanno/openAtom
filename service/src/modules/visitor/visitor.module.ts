import { Module } from "@nestjs/common";
import { QuotaModule } from "@/modules/quota/quota.module";
import { VisitorController } from "./visitor.controller";

@Module({ imports: [QuotaModule], controllers: [VisitorController] })
export class VisitorModule {}
