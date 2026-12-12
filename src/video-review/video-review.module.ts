import { Module } from '@nestjs/common';
import { LocalRequestGuard } from '../auth/local-request.guard';
import { LlmModule } from '../llm/llm.module';
import { VideoAnalysisService } from './video-analysis.service';
import { VideoReviewController } from './video-review.controller';
import { VideoReviewService } from './video-review.service';
import { VideoVisionService } from './video-vision.service';

@Module({
  imports: [LlmModule],
  controllers: [VideoReviewController],
  providers: [LocalRequestGuard, VideoReviewService, VideoAnalysisService, VideoVisionService],
})
export class VideoReviewModule {}
