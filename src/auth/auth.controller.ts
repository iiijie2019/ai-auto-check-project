import { Body, Controller, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { RateLimitGuard } from '../common/rate-limit.guard';
import { AuthService } from './auth.service';
import { LocalRequestGuard } from './local-request.guard';

class LoginRequest {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  account!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  password!: string;
}

@Controller('api/auth')
@UseGuards(LocalRequestGuard)
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  @HttpCode(200)
  @UseGuards(RateLimitGuard)
  async login(
    @Body() credentials: LoginRequest,
    @Req() request: IncomingMessage,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    const cookie = await this.auth.login(request, credentials.account, credentials.password);
    response.setHeader('Set-Cookie', cookie);
    return { code: 0 };
  }

  @Post('logout')
  @HttpCode(200)
  logout(
    @Req() request: IncomingMessage,
    @Res({ passthrough: true }) response: ServerResponse,
  ) {
    response.setHeader('Set-Cookie', this.auth.logout(request));
    return { code: 0 };
  }
}
