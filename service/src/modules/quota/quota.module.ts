import { Module } from "@nestjs/common";
import { BuildQuotaService } from "./build-quota.service";

@Module({ providers: [BuildQuotaService], exports: [BuildQuotaService] })
export class QuotaModule {}
