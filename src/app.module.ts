import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './auth/auth.module';
import { CommonModule } from './common/common.module';
import { LlmModule } from './llm/llm.module';
import { PromptModule } from './prompt/prompt.module';
import { VideoReviewModule } from './video-review/video-review.module';
import { InvokeModule } from './invoke/invoke.module';
import { WorkbenchModule } from './workbench/workbench.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    CommonModule,
    AuthModule,
    LlmModule,
    PromptModule,
    InvokeModule,
    WorkbenchModule,
    VideoReviewModule,
  ],
})
export class AppModule {}
