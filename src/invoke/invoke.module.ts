import { Module } from '@nestjs/common';
import { LlmModule } from '../llm/llm.module';
import { PromptModule } from '../prompt/prompt.module';
import { InvokeController } from './invoke.controller';
import { InvokeService } from './invoke.service';

@Module({
  imports: [PromptModule, LlmModule],
  controllers: [InvokeController],
  providers: [InvokeService],
  exports: [InvokeService],
})
export class InvokeModule {}
