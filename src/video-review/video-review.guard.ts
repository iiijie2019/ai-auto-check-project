import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const LOOPBACK_ADDRESSES = new Set(['::1', '127.0.0.1', '::ffff:127.0.0.1']);

@Injectable()
export class VideoReviewGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const req = http.getRequest<IncomingMessage>();
    http.getResponse<ServerResponse>().setHeader('Cache-Control', 'no-store');
    const { host = '', origin, forwarded } = req.headers;
    if (
      !LOOPBACK_ADDRESSES.has(req.socket.remoteAddress ?? '') ||
      !LOOPBACK_HOST.test(host) ||
      forwarded ||
      req.headers['x-forwarded-for'] ||
      (origin && origin !== `http://${host}` && origin !== `https://${host}`)
    ) {
      throw new ForbiddenException('视频预审只能通过本机工作台访问。');
    }
    return true;
  }
}
