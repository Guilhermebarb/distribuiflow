import { Controller, Get, Injectable, Logger, Param, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Public } from '../../common/context';
import { BusinessError, NotFound } from '../../common/errors';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Arquivos enviados pelas empresas (fotos de produto), gravados em disco (UPLOAD_DIR).
 *  - Tipo conferido pelo CONTEÚDO (assinatura do arquivo), não pelo nome.
 *  - Nome aleatório e imprevisível; servido só se existir registro no banco (sem varrer o disco).
 *  - Em produção, a pasta é um volume do Docker incluído no backup (scripts/backup.sh).
 */
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const FILE_URL_PREFIX = '/api/files/';

function sniffImage(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

@Injectable()
export class FilesService {
  private readonly log = new Logger('Arquivos');
  readonly root = resolve(process.env.UPLOAD_DIR ?? './uploads');
  constructor(private readonly prisma: PrismaService) {}

  private pathOf(key: string) {
    const p = resolve(join(this.root, key));
    // Impede sair da pasta de envios (inclusive pastas "vizinhas" como uploads2/).
    if (!p.startsWith(this.root + sep)) throw new BusinessError('INVALID_KEY', 'Arquivo inválido');
    return p;
  }

  /** Grava uma imagem (base64) e devolve a URL (pública só para PRODUCT_IMAGE). */
  /** Confere a imagem (tamanho e formato real) sem gravar nada. */
  checkImage(base64: string) {
    const buf = Buffer.from(base64.replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (!buf.length) throw new BusinessError('FILE_REQUIRED', 'Envie a imagem');
    if (buf.length > MAX_IMAGE_BYTES) throw new BusinessError('FILE_TOO_BIG', 'Imagem maior que 2 MB');
    const kind = sniffImage(buf);
    if (!kind) throw new BusinessError('INVALID_IMAGE', 'Envie uma imagem JPEG, PNG ou WebP');
    return { buf, kind };
  }

  async saveImage(tenantId: string, userId: string | null, base64: string, purpose = 'PRODUCT_IMAGE') {
    const { buf, kind } = this.checkImage(base64);
    const key = `${tenantId}/${randomBytes(16).toString('hex')}.${kind.ext}`;
    const path = this.pathOf(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, buf, { mode: 0o644 });
    try {
      await this.prisma.storedFile.create({ data: { tenantId, key, purpose, mime: kind.mime, size: buf.length, createdById: userId } });
    } catch (e) {
      // Sem registro, ninguém acharia o arquivo depois: apaga o que acabou de ser gravado.
      await rm(path, { force: true }).catch(() => undefined);
      throw e;
    }
    return { key, url: `${FILE_URL_PREFIX}${key}`, size: buf.length, mime: kind.mime };
  }

  /** Remove um arquivo nosso a partir da URL (ignora URLs externas e de outra empresa). */
  async removeByUrl(tenantId: string, url?: string | null) {
    if (!url?.startsWith(FILE_URL_PREFIX)) return;
    const key = url.slice(FILE_URL_PREFIX.length);
    const f = await this.prisma.storedFile.findUnique({ where: { key } });
    if (!f || f.tenantId !== tenantId) return;
    await this.prisma.storedFile.delete({ where: { id: f.id } });
    await rm(this.pathOf(key), { force: true }).catch((e) => this.log.warn(`Falha ao apagar ${key}: ${e?.message}`));
  }

  /** Arquivo público (só fotos de produto). Comprovantes de entrega NUNCA saem por aqui. */
  async read(key: string) {
    return this.readWhere(key, (f) => f.purpose === 'PRODUCT_IMAGE');
  }

  /** Arquivo privado da empresa (ex.: comprovante de entrega), lido por uma rota com login e permissão. */
  async readPrivate(tenantId: string, key: string) {
    return this.readWhere(key, (f) => f.tenantId === tenantId);
  }

  private async readWhere(key: string, ok: (f: { tenantId: string; purpose: string }) => boolean) {
    if (!/^[a-z0-9]{10,40}\/[0-9a-f]{32}\.(jpg|png|webp)$/.test(key)) return null;
    const f = await this.prisma.storedFile.findUnique({ where: { key } });
    if (!f || !ok(f)) return null;
    try { return { mime: f.mime, body: await readFile(this.pathOf(key)) }; } catch { return null; }
  }
}

/** Fotos públicas (aparecem também no catálogo da loja online). */
@ApiTags('Arquivos')
@Controller('files')
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Public()
  @SkipThrottle()
  @Get(':tenant/:name')
  async get(@Param('tenant') tenant: string, @Param('name') name: string, @Res() res: Response) {
    const f = await this.files.read(`${tenant}/${name}`);
    if (!f) throw new NotFound('Arquivo');
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); // nome muda a cada envio
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.send(f.body);
  }
}
