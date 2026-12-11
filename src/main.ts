import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { AppModule } from './app.module';
import { AuthService } from './auth/auth.service';

function redirect(response: ServerResponse, location: string): void {
  response.writeHead(302, { Location: location, 'Cache-Control': 'no-store' }).end();
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const auth = app.get(AuthService);

  app.getHttpAdapter().get('/', (request: IncomingMessage, response: ServerResponse) => {
    redirect(response, auth.isAuthenticated(request) ? '/video-review/' : '/login/');
  });
  app.use('/login', (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const pathname = request.url?.split('?')[0];
    if ((pathname === '/' || pathname === '/index.html') && auth.isAuthenticated(request)) {
      redirect(response, '/video-review/');
      return;
    }
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.useStaticAssets(join(__dirname, 'auth', 'ui'), { prefix: '/login' });
  app.useStaticAssets(join(__dirname, 'workbench', 'ui'), {
    prefix: '/workbench',
  });
  app.use('/video-review', (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    if (!auth.isAuthenticated(request)) {
      redirect(response, '/login/');
      return;
    }
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.useStaticAssets(join(__dirname, 'video-review', 'ui'), {
    prefix: '/video-review',
  });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.enableShutdownHooks();
  app.enableCors({ origin: true });
  const port = Number(process.env.PORT || 3000);
  await app.listen(port, process.env.HOST);
  Logger.log(`AI Gateway is running at http://localhost:${port}`, 'Bootstrap');
  Logger.log(`Video Review: http://localhost:${port}/`, 'Bootstrap');
}
void bootstrap();
