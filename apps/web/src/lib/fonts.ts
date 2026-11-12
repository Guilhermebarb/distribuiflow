import { Bricolage_Grotesque, JetBrains_Mono, Saira_Stencil_One } from 'next/font/google';

/** Fontes da identidade "galpão" (login e boas-vindas). */
const display = Bricolage_Grotesque({ subsets: ['latin'], weight: ['700'], variable: '--font-df-display', display: 'swap' });
const mono = JetBrains_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-df-mono', display: 'swap' });
const stencil = Saira_Stencil_One({ subsets: ['latin'], weight: '400', variable: '--font-df-stencil', display: 'swap' });

export const dfFonts = `${display.variable} ${mono.variable} ${stencil.variable}`;
