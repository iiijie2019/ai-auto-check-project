import { Injectable, UnauthorizedException } from '@nestjs/common';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { TLSSocket } from 'node:tls';
import { promisify } from 'node:util';

const deriveKey = promisify(scrypt);
const salt = Buffer.from('0e0d6ed4549b863ab11ef18d6855db6f', 'hex');
const credentialDigest = Buffer.from('d5850b7325e5c8a56eeadbf011c86eeb429fee1b47f78ab58f1d2ff1fdb967e4', 'hex');
const cookieName = 'video_review_session';
const sessionLifetime = 8 * 60 * 60;

@Injectable()
export class AuthService {
  private readonly sessions = new Map<string, number>();

  async login(request: IncomingMessage, account: string, password: string): Promise<string> {
    const actualDigest = (await deriveKey(`${account}\0${password}`, salt, credentialDigest.length)) as Buffer;
    if (!timingSafeEqual(actualDigest, credentialDigest)) {
      throw new UnauthorizedException('账号或密码错误。');
    }

    const now = Date.now();
    for (const [token, expiry] of this.sessions) {
      if (expiry <= now) this.sessions.delete(token);
    }
    this.logout(request);

    const token = randomBytes(32).toString('hex');
    this.sessions.set(token, now + sessionLifetime * 1_000);
    return this.cookie(request, token, sessionLifetime);
  }

  logout(request: IncomingMessage): string {
    const token = this.getToken(request);
    if (token) this.sessions.delete(token);
    return this.cookie(request, '', 0);
  }

  isAuthenticated(request: IncomingMessage): boolean {
    const token = this.getToken(request);
    if (!token) return false;
    const expiry = this.sessions.get(token);
    if (expiry === undefined) return false;
    if (expiry > Date.now()) return true;
    this.sessions.delete(token);
    return false;
  }

  private getToken(request: IncomingMessage): string | undefined {
    const cookie = request.headers.cookie?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${cookieName}=`));
    return cookie?.slice(cookieName.length + 1);
  }

  private cookie(request: IncomingMessage, token: string, maxAge: number): string {
    const secure = request.socket instanceof TLSSocket ? '; Secure' : '';
    return `${cookieName}=${token}; Max-Age=${maxAge}; Path=/; HttpOnly; SameSite=Strict${secure}`;
  }
}
