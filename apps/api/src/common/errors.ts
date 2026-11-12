import { HttpException, HttpStatus } from '@nestjs/common';

/** Violação de regra de negócio (HTTP 422) com código estável para o frontend. */
export class BusinessError extends HttpException {
  constructor(public readonly code: string, message: string, details?: unknown) {
    super({ code, message, details }, HttpStatus.UNPROCESSABLE_ENTITY);
  }
}

export class NotFound extends HttpException {
  constructor(entity: string) {
    super({ code: 'NOT_FOUND', message: `${entity} não encontrado(a)` }, HttpStatus.NOT_FOUND);
  }
}

export class Forbidden extends HttpException {
  constructor(message = 'Você não tem permissão para esta operação', code = 'FORBIDDEN') {
    super({ code, message }, HttpStatus.FORBIDDEN);
  }
}
