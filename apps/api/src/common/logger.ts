import { LoggerService } from '@nestjs/common';

/** Logger estruturado (JSON por linha), pronto para agregadores (Loki, CloudWatch, Datadog). */
export class JsonLogger implements LoggerService {
  private write(level: string, message: unknown, context?: string, extra?: unknown) {
    const line = { ts: new Date().toISOString(), level, context, msg: typeof message === 'string' ? message : JSON.stringify(message), ...(extra ? { extra } : {}) };
    (level === 'error' ? process.stderr : process.stdout).write(JSON.stringify(line) + '\n');
  }
  log(message: unknown, context?: string) { this.write('info', message, context); }
  error(message: unknown, trace?: string, context?: string) { this.write('error', message, context, trace ? { trace: trace.split('\n').slice(0, 5).join('\n') } : undefined); }
  warn(message: unknown, context?: string) { this.write('warn', message, context); }
  debug(message: unknown, context?: string) { if (process.env.LOG_LEVEL === 'debug') this.write('debug', message, context); }
  verbose(message: unknown, context?: string) { if (process.env.LOG_LEVEL === 'debug') this.write('verbose', message, context); }
}
