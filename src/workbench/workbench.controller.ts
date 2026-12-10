import { Body, Controller, Get, HttpCode, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { PublishPromptDto, ReviewRunDto, RollbackPromptDto, SaveSampleDto, TrialDto } from './workbench.dto';
import { WorkbenchGuard } from './workbench.guard';
import { WorkbenchService } from './workbench.service';

@Controller('api/workbench/features/:feature')
@UseGuards(WorkbenchGuard)
export class WorkbenchController {
  constructor(private readonly workbench: WorkbenchService) {}

  @Get()
  details(@Param('feature') feature: string) {
    return { code: 0, data: this.workbench.details(feature) };
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Param('feature') feature: string, @Body() dto: TrialDto) {
    return { code: 0, data: this.workbench.preview(feature, dto) };
  }

  @Post('compare')
  @HttpCode(200)
  async compare(@Param('feature') feature: string, @Body() dto: TrialDto) {
    return { code: 0, data: await this.workbench.compare(feature, dto) };
  }

  @Post('samples')
  async saveSample(@Param('feature') feature: string, @Body() dto: SaveSampleDto) {
    return { code: 0, data: await this.workbench.saveSample(feature, dto) };
  }

  @Patch('runs/:runId')
  async reviewRun(@Param('feature') feature: string, @Param('runId') runId: string, @Body() dto: ReviewRunDto) {
    return { code: 0, data: await this.workbench.reviewRun(feature, runId, dto) };
  }

  @Post('publish')
  @HttpCode(200)
  async publish(@Param('feature') feature: string, @Body() dto: PublishPromptDto) {
    return { code: 0, data: await this.workbench.publish(feature, dto) };
  }

  @Post('rollback')
  @HttpCode(200)
  async rollback(@Param('feature') feature: string, @Body() dto: RollbackPromptDto) {
    return { code: 0, data: await this.workbench.rollback(feature, dto) };
  }
}
