import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger, Optional } from '@nestjs/common';
import { MonitorService } from '../modules/platform/monitor.service';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';

/** Respostas de erro padronizadas em PT-BR, sem vazar detalhes internos. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly log = new Logger('Error');
  constructor(@Optional() private readonly monitor?: MonitorService) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest<Request>();
    if (res.headersSent) return;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const payload = typeof body === 'string' ? { code: 'ERROR', message: body } : (body as Record<string, unknown>);
      if (status === HttpStatus.TOO_MANY_REQUESTS && !payload.code) payload.code = 'RATE_LIMIT';
      if (status === HttpStatus.TOO_MANY_REQUESTS && (payload.message === 'ThrottlerException: Too Many Requests' || !payload.message)) payload.message = 'Muitas requisições. Aguarde alguns instantes.';
      if (status === HttpStatus.NOT_FOUND && !payload.code) payload.code = 'NOT_FOUND';
      return res.status(status).json({ statusCode: status, ...payload });
    }
    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        return res.status(409).json({ statusCode: 409, code: 'CONFLICT', message: 'Registro duplicado: já existe um cadastro com estes dados', fields: (exception.meta as any)?.target });
      }
      if (exception.code === 'P2025') return res.status(404).json({ statusCode: 404, code: 'NOT_FOUND', message: 'Registro não encontrado' });
      if (exception.code === 'P2003') return res.status(409).json({ statusCode: 409, code: 'FK_CONSTRAINT', message: 'Registro vinculado a outros dados' });
    }
    const msg = String((exception as any)?.message ?? '');
    if (/violates check constraint/.test(msg)) {
      return res.status(422).json({ statusCode: 422, code: 'CONSTRAINT', message: 'Operação violaria uma regra de integridade dos dados' });
    }
    const errorId = randomUUID();
    this.log.error(JSON.stringify({ errorId, requestId: (req as any).requestId, method: req.method, path: req.path, error: msg.slice(0, 500) }));
    // Registro agrupado para o Painel da plataforma › Saúde (sem esperar; nunca derruba a resposta).
    void this.monitor?.recordError({ method: req.method, path: req.path, message: msg || 'Erro sem mensagem', errorId, tenantId: (req as any).ctx?.tenantId || null });
    return res.status(500).json({ statusCode: 500, code: 'INTERNAL', message: 'Erro interno. Informe o código ao suporte.', errorId });
  }
}
