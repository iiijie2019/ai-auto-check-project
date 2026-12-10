import { Module } from '@nestjs/common';
import { PromptService } from './prompt.service';
import { PromptStore } from './prompt.store';

@Module({
  providers: [PromptService, PromptStore],
  exports: [PromptService, PromptStore],
})
export class PromptModule {}
