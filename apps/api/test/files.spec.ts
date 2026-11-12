/**
 * Fotos de produto: envio validado pelo conteúdo, exibição pública, troca e remoção.
 */
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaService } from '../src/prisma/prisma.service';
import { app, raw, registerCompany, setupStore, startApp } from './helpers';

// PNG 1x1 válido
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a2d0b0e10000000049454e44ae426082', 'hex');
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);

describe('Fotos de produto', () => {
  const dir = mkdtempSync(join(tmpdir(), 'df-uploads-'));
  beforeAll(async () => { process.env.UPLOAD_DIR = dir; await startApp(); });
  afterAll(async () => { delete process.env.UPLOAD_DIR; await app.close(); });

  it('envia, mostra publicamente, troca (apagando a anterior) e remove', async () => {
    const r = await registerCompany();
    const { productId } = await setupStore(r.api);
    const up = await r.api.post(`/products/${productId}/image`, { data: `data:image/png;base64,${PNG.toString('base64')}` });
    expect(up.status).toBe(201);
    expect(up.body.imageUrl).toMatch(/^\/api\/files\/[a-z0-9]+\/[0-9a-f]{32}\.png$/);

    const pub = await raw().get(up.body.imageUrl);
    expect(pub.status).toBe(200);
    expect(pub.headers['content-type']).toBe('image/png');
    expect(pub.headers['cache-control']).toContain('immutable');
    expect(Buffer.from(pub.body).equals(PNG)).toBe(true);
    expect((await r.api.get(`/products/${productId}`)).body.imageUrl).toBe(up.body.imageUrl);

    const firstPath = join(dir, up.body.imageUrl.replace('/api/files/', ''));
    expect(existsSync(firstPath)).toBe(true);
    const up2 = await r.api.post(`/products/${productId}/image`, { data: JPEG.toString('base64') });
    expect(up2.body.imageUrl).toMatch(/\.jpg$/);
    expect(existsSync(firstPath)).toBe(false); // a anterior foi apagada
    expect((await raw().get(up.body.imageUrl)).status).toBe(404);

    expect((await r.api.delete(`/products/${productId}/image`)).body.imageUrl).toBeNull();
    expect((await raw().get(up2.body.imageUrl)).status).toBe(404);
    expect(await app.get(PrismaService).storedFile.count({ where: { tenantId: r.tenantId } })).toBe(0);
  });

  it('recusa o que não é imagem, imagem grande demais e caminhos forjados; outra empresa não mexe', async () => {
    const r = await registerCompany();
    const { productId } = await setupStore(r.api);
    expect((await r.api.post(`/products/${productId}/image`, { data: Buffer.from('<svg onload=alert(1)></svg>'.repeat(3)).toString('base64') })).body.code).toBe('INVALID_IMAGE');
    expect((await r.api.post(`/products/${productId}/image`, { data: Buffer.concat([PNG, Buffer.alloc(2.1 * 1024 * 1024)]).toString('base64') })).body.code).toBe('FILE_TOO_BIG');
    expect((await raw().get('/api/files/..%2F..%2Fetc/passwd')).status).toBe(404);
    expect((await raw().get('/api/files/abc/0123456789abcdef0123456789abcdef.png')).status).toBe(404);

    const other = await registerCompany();
    expect((await other.api.post(`/products/${productId}/image`, { data: PNG.toString('base64') })).status).toBe(404);
    // Link externo continua aceito; texto qualquer não
    expect((await r.api.patch(`/products/${productId}`, { imageUrl: 'https://exemplo.com/foto.jpg' })).status).toBe(200);
    expect((await r.api.patch(`/products/${productId}`, { imageUrl: 'javascript:alert(1)' })).status).toBe(400);
  });
});
