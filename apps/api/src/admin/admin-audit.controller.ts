import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AdminGuard } from "../auth/admin.guard";
import { AuditService } from "../auth/audit.service";

@ApiTags("Admin - Audit")
@ApiBearerAuth()
@Controller("admin/audit-logs")
@UseGuards(AdminGuard)
export class AdminAuditController {
  constructor(private readonly audit: AuditService) {}

  @Get()
  list(@Query("page") page?: string, @Query("limit") limit?: string) {
    return this.audit.list({ page: page ? Number(page) : undefined, limit: limit ? Number(limit) : undefined });
  }
}
