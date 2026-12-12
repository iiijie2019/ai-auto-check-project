import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const LOOPBACK_ADDRESSES = new Set(['::1', '127.0.0.1', '::ffff:127.0.0.1']);

export function isLocalRequest(request: IncomingMessage): boolean {
  const { host = '', origin, forwarded } = request.headers;
  return LOOPBACK_ADDRESSES.has(request.socket.remoteAddress ?? '') &&
    LOOPBACK_HOST.test(host) &&
    !forwarded &&
    !request.headers['x-forwarded-for'] &&
    (!origin || origin === `http://${host}` || origin === `https://${host}`);
}

@Injectable()
export class LocalRequestGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const request = http.getRequest<IncomingMessage>();
    http.getResponse<ServerResponse>().setHeader('Cache-Control', 'no-store');
    if (!isLocalRequest(request)) {
      throw new ForbiddenException('请在本机访问视频审核页面。');
    }
    return true;
  }
}
