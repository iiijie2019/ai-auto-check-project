import { Body, ConflictException, Controller, Get, HttpCode, Param, Post, Put, Req, Res, UseGuards } from '@nestjs/common';
import type { IncomingMessage } from 'node:http';
import type { ServerResponse } from 'node:http';
import { LocalRequestGuard } from '../auth/local-request.guard';
import { exportVideoReviewXlsx } from './video-review.export';
import { VideoReviewGuard } from './video-review.guard';
import { VideoReviewService } from './video-review.service';

@Controller('api/video-review')
@UseGuards(LocalRequestGuard, VideoReviewGuard)
export class VideoReviewController {
  constructor(private readonly review: VideoReviewService) {}

  @Get('config')
  async config() {
    return { code: 0, data: await this.review.config() };
  }

  @Post('batches')
  async start(@Body('files') files: unknown) {
    return { code: 0, data: await this.review.createBatch(files) };
  }

  @Get('batches/:id')
  batch(@Param('id') id: string) {
    return { code: 0, data: this.review.getBatch(id) };
  }

  @Put('batches/:id/files/:fileId')
  async receive(@Param('id') id: string, @Param('fileId') fileId: string, @Req() request: IncomingMessage) {
    return { code: 0, data: await this.review.receive(id, fileId, request) };
  }

  @Post('batches/:id/files/:fileId/failure')
  @HttpCode(200)
  failed(@Param('id') id: string, @Param('fileId') fileId: string) {
    return { code: 0, data: this.review.markUploadFailure(id, fileId) };
  }

  @Get('batches/:id/xlsx')
  async xlsx(@Param('id') id: string, @Res() response: ServerResponse) {
    const batch = this.review.getBatch(id);
    if (batch.phase !== 'completed') {
      throw new ConflictException('等本批视频处理完成后即可导出。');
    }
    const buffer = await exportVideoReviewXlsx(batch);
    const name = `video-review-${batch.createdAt.slice(0, 10)}-${id.slice(0, 8)}.xlsx`;
    response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    response.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    response.setHeader('Content-Length', buffer.byteLength);
    response.end(buffer);
  }
}
