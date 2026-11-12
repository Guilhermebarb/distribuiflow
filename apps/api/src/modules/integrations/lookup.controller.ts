import { Controller, Get, Param } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/context';
import { LookupService } from './lookup.service';

/**
 * Consultas de dados públicos. Liberadas sem login (usadas também no cadastro inicial da empresa),
 * com limite de requisições por IP para evitar abuso.
 */
@ApiTags('Integrações — consultas públicas')
@Controller('lookup')
export class LookupController {
  constructor(private readonly lookup: LookupService) {}

  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('cnpj/:cnpj')
  cnpj(@Param('cnpj') cnpj: string) {
    return this.lookup.cnpj(cnpj);
  }

  @Public()
  @Throttle({ default: { limit: 40, ttl: 60_000 } })
  @Get('cep/:cep')
  cep(@Param('cep') cep: string) {
    return this.lookup.cep(cep);
  }
}
