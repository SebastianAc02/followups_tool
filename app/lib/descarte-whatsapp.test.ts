import test from 'node:test';
import assert from 'node:assert/strict';
import { debeAvisar, registrarDescarte, type DepsDescarte } from './descarte-whatsapp.ts';

test('avisa en el primer descarte de la hora y despues uno de cada diez', () => {
  assert.deepEqual([1, 2, 5, 9, 10, 11, 20].map(debeAvisar), [true, false, false, false, true, false, true]);
});

function deps(total: number, avisos: string[], registrados: unknown[]): DepsDescarte {
  return {
    registrar: (d) => void registrados.push(d),
    contar: () => ({ total, porMotivo: { error_guardando: total } }),
    avisar: async (m) => void avisos.push(m),
    ahora: () => new Date('2026-12-21T12:00:00Z'),
  };
}

test('un descarte se registra y avisa al admin sin incluir texto ni telefono', () => {
  const avisos: string[] = [];
  const reg: unknown[] = [];
  registrarDescarte({ referenciaProveedor: 'wa-x', evento: 'messages.upsert', mensajeId: 'M1', motivo: 'error_guardando', error: 'boom' }, deps(1, avisos, reg));
  assert.equal(reg.length, 1);
  assert.equal(avisos.length, 1);
  assert.match(avisos[0], /1 mensaje/);
});

test('el segundo descarte de la hora registra pero no vuelve a avisar', () => {
  const avisos: string[] = [];
  registrarDescarte({ referenciaProveedor: null, evento: null, mensajeId: null, motivo: 'payload_no_reconocido' }, deps(2, avisos, []));
  assert.equal(avisos.length, 0);
});

test('si registrar falla, no tira (es el ultimo recurso de un camino que ya fallo)', () => {
  const d = deps(1, [], []);
  d.registrar = () => {
    throw new Error('db caida');
  };
  assert.doesNotThrow(() => registrarDescarte({ referenciaProveedor: null, evento: null, mensajeId: null, motivo: 'error_guardando' }, d));
});
