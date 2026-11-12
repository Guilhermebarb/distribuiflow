import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addQuantities, toBaseQuantity } from './units';

test('cenário do requisito: 10 CX(24) - 2 CX - 5 UN = 187', () => {
  const entrada = toBaseQuantity(10, 24);
  const saidaCx = toBaseQuantity(2, 24);
  const saidaUn = toBaseQuantity(5, 1);
  assert.equal(entrada, '240');
  assert.equal(saidaCx, '48');
  assert.equal(addQuantities(entrada, '-' + saidaCx, '-' + saidaUn), '187');
});

test('fatores fracionários sem erro de ponto flutuante', () => {
  assert.equal(toBaseQuantity('3', '0.1'), '0.3');
  assert.equal(toBaseQuantity('0.5', '12'), '6');
  assert.equal(addQuantities('0.1', '0.2'), '0.3');
});

test('rejeita conversões que gerariam arredondamento', () => {
  assert.throws(() => toBaseQuantity('1', '0.0005'));
  assert.throws(() => toBaseQuantity('1', '0'));
  assert.throws(() => toBaseQuantity('abc', '1'));
});
