import { Module } from '@nestjs/common';
import { VideoAnalysisService } from './video-analysis.service';
import { VideoReviewController } from './video-review.controller';
import { VideoReviewGuard } from './video-review.guard';
import { VideoReviewService } from './video-review.service';
import { VideoVisionService } from './video-vision.service';

@Module({
  controllers: [VideoReviewController],
  providers: [VideoReviewGuard, VideoReviewService, VideoAnalysisService, VideoVisionService],
})
export class VideoReviewModule {}
