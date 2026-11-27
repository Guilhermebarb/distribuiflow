import { NextRequest, NextResponse } from 'next/server';
import { whatsappSupport } from '@/lib/site';

/**
 * Link curto do WhatsApp do suporte: distribuiflow.tech/whatsapp
 * Usado na bio do Instagram (o Instagram codifica de novo os acentos de links wa.me com texto,
 * e a mensagem chegava como "Ol%C3%A1"). Aqui a mensagem é montada no servidor, já codificada uma vez só.
 *   ?de=instagram (padrão) | site | linkedin
 */
const MESSAGES: Record<string, string> = {
  instagram: 'Olá! Vim pelo Instagram e quero conhecer o DistribuiFlow.',
  linkedin: 'Olá! Vim pelo LinkedIn e quero conhecer o DistribuiFlow.',
  site: 'Olá! Vim pelo site e quero conhecer o DistribuiFlow.',
};

export function GET(req: NextRequest) {
  const from = req.nextUrl.searchParams.get('de') ?? 'instagram';
  return NextResponse.redirect(whatsappSupport(MESSAGES[from] ?? MESSAGES.instagram), 302);
}
