import { applyDecorators, ArgumentMetadata, BadRequestException, PipeTransform, UsePipes } from '@nestjs/common';
import { ApiBody } from '@nestjs/swagger';
import { z, ZodType } from 'zod';

class ZodPipe implements PipeTransform {
  constructor(private readonly schema: ZodType, private readonly target: 'body' | 'query') {}
  transform(value: unknown, meta: ArgumentMetadata) {
    if (meta.type !== this.target) return value;
    const parsed = this.schema.safeParse(value ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        message: 'Dados inválidos',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return parsed.data;
  }
}

function jsonSchema(schema: ZodType): Record<string, unknown> {
  try {
    return z.toJSONSchema(schema, { unrepresentable: 'any', io: 'input' }) as Record<string, unknown>;
  } catch {
    return { type: 'object' };
  }
}

/** Valida o corpo com Zod e documenta o schema no OpenAPI. */
export const ZBody = (schema: ZodType) =>
  applyDecorators(ApiBody({ schema: jsonSchema(schema) as any }), UsePipes(new ZodPipe(schema, 'body')));

/** Valida a query string com Zod. */
export const ZQuery = (schema: ZodType) => UsePipes(new ZodPipe(schema, 'query'));

// ── Tipos reutilizáveis ──
export const zDecimal = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).replace(',', '.'))
  .refine((v) => /^-?\d+(\.\d+)?$/.test(v), 'Número inválido');
export const zPositiveDecimal = zDecimal.refine((v) => Number(v) > 0, 'Deve ser maior que zero');
export const zNonNegDecimal = zDecimal.refine((v) => Number(v) >= 0, 'Não pode ser negativo');
export const zId = z.string().min(1).max(64);
export const zDate = z.coerce.date();
export const zPage = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  q: z.string().max(120).optional(),
});
