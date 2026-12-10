import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly max = Number(process.env.RATE_LIMIT_MAX ?? 60);
  private readonly windowMs = Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60000);
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{
      ip?: string;
      headers: Record<string, unknown>;
    }>();
    const forwarded = req.headers['x-forwarded-for'];
    const raw = Array.isArray(forwarded)
      ? forwarded[0]
      : typeof forwarded === 'string'
        ? forwarded
        : req.ip || 'unknown';
    const id = String(raw).split(',')[0].trim();

    const now = Date.now();
    let entry = this.hits.get(id);
    if (!entry || entry.resetAt < now) {
      entry = { count: 0, resetAt: now + this.windowMs };
      this.hits.set(id, entry);
    }
    entry.count++;
    if (entry.count > this.max) {
      throw new HttpException(
        {
          code: 'RATE_LIMITED',
          message: `请求过于频繁，每 ${this.windowMs / 1000} 秒最多 ${this.max} 次`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
