import {
  Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Param, Post, Put, Req, Res, UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { ServerResponse } from 'node:http';
import { LocalRequestGuard } from '../auth/local-request.guard';
import { LlmService } from '../llm/llm.service';
import { saveDeepSeekKey } from './desktop-settings';
import { exportVideoReviewXlsx } from './video-review.export';
import { VideoReviewService } from './video-review.service';

@Controller('api/video-review')
@UseGuards(LocalRequestGuard)
export class VideoReviewController {
  private readonly desktopSession = process.env.VIDEO_REVIEW_DESKTOP === '1' && process.env.HOST === '127.0.0.1'
    ? randomUUID() : undefined;
  constructor(private readonly review: VideoReviewService, private readonly llm: LlmService) {}

  @Get('config')
  async config() {
    return { code: 0, data: { ...await this.review.config(), desktopSession: this.desktopSession } };
  }

  private requireDesktopSession(request: IncomingMessage, session: unknown): void {
    if (!this.desktopSession || request.headers.origin !== 'http://' + request.headers.host) {
      throw new ForbiddenException('请在本机应用页面管理密钥。');
    }
    if (session !== this.desktopSession) {
      throw new ConflictException('服务已重启，请刷新页面后重试。');
    }
  }

  @Put('settings/deepseek')
  saveKey(@Req() request: IncomingMessage, @Body('session') session: unknown, @Body('apiKey') apiKey: unknown) {
    this.requireDesktopSession(request, session);
    const savedKey = saveDeepSeekKey(apiKey);
    this.llm.setDeepSeekKey(savedKey);
    return { code: 0, data: this.review.visionInfo() };
  }

  @Post('settings/deepseek/reveal')
  @HttpCode(200)
  revealKey(@Req() request: IncomingMessage, @Body('session') session: unknown) {
    this.requireDesktopSession(request, session);
    return { code: 0, data: { apiKey: this.llm.getDeepSeekKey() } };
  }

  @Post('batches')
  async start(@Body('files') files: unknown, @Body('chunkPaths') chunkPaths: unknown) {
    return { code: 0, data: await this.review.createBatch(files, chunkPaths) };
  }

  @Get('batches/:id')
  batch(@Param('id') id: string) {
    return { code: 0, data: this.review.getBatch(id) };
  }

  @Post('batches/:id/stop')
  @HttpCode(200)
  async stop(@Param('id') id: string) {
    return { code: 0, data: await this.review.stopBatch(id) };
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
    const buffer = await exportVideoReviewXlsx(batch);
    const name = `video-review-${batch.createdAt.slice(0, 10)}-${id.slice(0, 8)}.xlsx`;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    response.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    response.setHeader('Content-Length', buffer.byteLength);
    response.end(buffer);
  }
}
