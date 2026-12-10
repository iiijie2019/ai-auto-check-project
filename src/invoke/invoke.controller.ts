import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { CacheService } from '../common/cache.service';
import { LogService } from '../common/log.service';
import { RateLimitGuard } from '../common/rate-limit.guard';
import { LlmService } from '../llm/llm.service';
import { PromptService } from '../prompt/prompt.service';
import { InvokeDto } from './dto/invoke.dto';
import { InvokeService } from './invoke.service';

@Controller('api')
@UseGuards(RateLimitGuard)
export class InvokeController {
  constructor(
    private readonly prompt: PromptService,
    private readonly invokeService: InvokeService,
    private readonly logs: LogService,
    private readonly cache: CacheService,
    private readonly llm: LlmService,
  ) {}

  @Get('features')
  features() {
    return { code: 0, data: this.prompt.list() };
  }

  @Get('models')
  models() {
    return { code: 0, data: this.llm.listModels() };
  }

  @Get('stats')
  stats() {
    return { code: 0, data: this.logs.getStats(), cache: this.cache.stats() };
  }

  @Post('invoke')
  @HttpCode(200)
  invoke(@Body() dto: InvokeDto) {
    return this.invokeService.invoke(dto);
  }
}
