import { Global, Module } from '@nestjs/common';
import { CacheService } from './cache.service';
import { LogService } from './log.service';
import { RateLimitGuard } from './rate-limit.guard';

@Global()
@Module({
  providers: [CacheService, LogService, RateLimitGuard],
  exports: [CacheService, LogService, RateLimitGuard],
})
export class CommonModule {}
