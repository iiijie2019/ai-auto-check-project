import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { join } from 'node:path';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.useStaticAssets(join(__dirname, 'workbench', 'ui'), {
    prefix: '/workbench',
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
  Logger.log(`Prompt Workbench: http://localhost:${port}/workbench/`, 'Bootstrap');
  Logger.log(`Video Review: http://localhost:${port}/video-review/`, 'Bootstrap');
}
void bootstrap();
