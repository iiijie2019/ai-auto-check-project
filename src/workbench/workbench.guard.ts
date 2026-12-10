import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

@Injectable()
export class WorkbenchGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const request = http.getRequest<IncomingMessage>();
    http.getResponse<ServerResponse>().setHeader('Cache-Control', 'no-store');

    const token = process.env.WORKBENCH_ACCESS_TOKEN;
    if (token) {
      const provided = /^Bearer (.+)$/i.exec(request.headers.authorization ?? '')?.[1];
      if (provided && this.matchesToken(token, provided)) return true;
      throw new UnauthorizedException('请输入工作台访问令牌');
    }

    if (process.env.NODE_ENV !== 'production' && this.isLocalRequest(request)) return true;
    throw new UnauthorizedException('请设置 WORKBENCH_ACCESS_TOKEN，或从本机开发环境访问工作台');
  }

  private matchesToken(expected: string, received: string): boolean {
    const expectedHash = createHash('sha256').update(expected).digest();
    const receivedHash = createHash('sha256').update(received).digest();
    return timingSafeEqual(expectedHash, receivedHash);
  }

  private isLocalRequest(request: IncomingMessage): boolean {
    const address = request.socket.remoteAddress;
    const host = request.headers.host ?? '';
    const origin = request.headers.origin;
    const viaProxy = request.headers.forwarded || request.headers['x-forwarded-for'];

    return (
      (address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1') &&
      !viaProxy &&
      LOOPBACK_HOST.test(host) &&
      (!origin || origin === `http://${host}` || origin === `https://${host}`)
    );
  }
}
