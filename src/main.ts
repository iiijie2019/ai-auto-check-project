import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { AppModule } from './app.module';
import { isLocalRequest } from './auth/local-request.guard';

function redirect(response: ServerResponse, location: string): void {
  response.writeHead(302, { Location: location, 'Cache-Control': 'no-store' }).end();
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  for (const path of ['/', '/login', '/login/index.html']) {
    app.getHttpAdapter().get(path, (_request: IncomingMessage, response: ServerResponse) => {
      redirect(response, '/video-review/');
    });
  }
  app.useStaticAssets(join(__dirname, 'workbench', 'ui'), {
    prefix: '/workbench',
  });
  app.use('/video-review', (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    response.setHeader('Cache-Control', 'no-store');
    if (!isLocalRequest(request)) {
      response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('请在本机访问视频审核页面。');
      return;
    }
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
