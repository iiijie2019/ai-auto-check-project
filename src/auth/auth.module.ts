import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { LocalRequestGuard } from './local-request.guard';

@Module({
  controllers: [AuthController],
  providers: [AuthService, LocalRequestGuard],
  exports: [AuthService, LocalRequestGuard],
})
export class AuthModule {}
