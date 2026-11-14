import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatNcm, suggestNcm } from './ncm';

test('sugere o NCM pelo tipo de bebida (com ou sem acento, maiúsculas, abreviações de nota)', () => {
  const casos: Record<string, string | null> = {
    'Água Mineral sem Gás 500 ml': '22011000', 'agua com gas': '22011000', 'Água Tônica Schweppes': '22021000',
    'Cachaça 51': '22084000', 'Rum Montilla': '22084000', 'Cerveja Pilsen Lata': '22030000', 'Chopp Brahma 30L': '22030000',
    'GELO 5KG': '22019000', 'Coca Cola 2L': '22021000', 'REFRI LATA 350 CX24': '22021000', 'Guaraná Antarctica': '22021000',
    'Vodka Smirnoff': '22086000', 'Vinho Tinto': '22042100', 'Espumante Brut': '22041090', 'Gin Tanqueray': '22085000',
  };
  for (const [d, ncm] of Object.entries(casos)) assert.equal(suggestNcm(d)?.ncm ?? null, ncm, d);
});

test('não sugere quando não tem certeza', () => {
  for (const d of ['Água de coco 1L', 'Energético Red Bull', 'Suco de uva integral', 'Pão de queijo', 'Colar de pérolas', '', null]) {
    assert.equal(suggestNcm(d as string), null, String(d));
  }
});

test('formata o NCM', () => assert.equal(formatNcm('22030000'), '2203.00.00'));
