import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { APP_CONFIG, type AppConfig } from './config/app-config.js';
import { originCheck } from './security/origin-check.middleware.js';

/** HTTP hardening shared by main.ts and the e2e tests. */
export function configureApp(app: NestExpressApplication): AppConfig {
  const config = app.get<AppConfig>(APP_CONFIG);

  // Needed behind a TLS-terminating proxy so req.ip / req.secure are correct.
  app.set('trust proxy', config.trustProxy);
  app.disable('x-powered-by');

  app.enableCors({
    origin: config.corsOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type'],
    maxAge: 600,
  });
  app.use(originCheck(config.corsOrigins, config.auth.cookieName));

  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true, stopAtFirstError: true }),
  );
  return config;
}
