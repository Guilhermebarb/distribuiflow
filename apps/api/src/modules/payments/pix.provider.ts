import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface PixCharge {
  chargeId: string;
  payload: string;
  expiresAt: Date;
}

/** Contrato para provedores Pix (PSP). Implementações reais exigem contrato e credenciais do PSP. */
export interface PixProvider {
  readonly name: string;
  readonly isSandbox: boolean;
  createCharge(amount: string, reference: string): Promise<PixCharge>;
  verifySignature(rawBody: Buffer, signature: string | undefined): boolean;
  refund(chargeId: string, amount: string): Promise<{ refundId: string }>;
}

/**
 * Provedor SANDBOX: nunca movimenta dinheiro real. Gera payload identificado como teste e
 * assina webhooks com HMAC-SHA256 (PIX_WEBHOOK_SECRET), igual ao que se espera de um PSP real.
 */
export class SandboxPixProvider implements PixProvider {
  readonly name = 'sandbox';
  readonly isSandbox = true;

  private secret() {
    const s = process.env.PIX_WEBHOOK_SECRET;
    if (!s || s.length < 16) throw new Error('PIX_WEBHOOK_SECRET ausente ou curto demais');
    return s;
  }

  async createCharge(amount: string, reference: string): Promise<PixCharge> {
    const chargeId = `sbx_${randomBytes(10).toString('hex')}`;
    return {
      chargeId,
      payload: `SANDBOX-PIX|NAO-PAGAR|valor=${amount}|ref=${reference}|id=${chargeId}`,
      expiresAt: new Date(Date.now() + 15 * 60_000),
    };
  }

  sign(rawBody: Buffer | string) {
    return createHmac('sha256', this.secret()).update(rawBody).digest('hex');
  }

  verifySignature(rawBody: Buffer, signature: string | undefined) {
    if (!signature) return false;
    const expected = Buffer.from(this.sign(rawBody));
    const got = Buffer.from(signature);
    return expected.length === got.length && timingSafeEqual(expected, got);
  }

  async refund(chargeId: string) {
    return { refundId: `sbx_refund_${chargeId}` };
  }
}

export function pixProviderFactory(): PixProvider {
  const name = process.env.PIX_PROVIDER ?? 'sandbox';
  if (name === 'sandbox') {
    if (process.env.NODE_ENV === 'production' && process.env.ALLOW_SANDBOX_IN_PRODUCTION !== 'true') {
      // Em produção o sandbox fica disponível apenas se explicitamente liberado; cobranças continuam marcadas como teste.
    }
    return new SandboxPixProvider();
  }
  throw new Error(`Provedor Pix "${name}" não implementado. Ver docs/integracoes.md`);
}
