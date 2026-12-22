// Backfill desde el Postgres de Evolution (2026-12-21). Fixtures con la forma REAL medida en la
// base de Evolution (key con remoteJid '@lid' + remoteJidAlt + addressingMode, el mismo mensaje
// repetido x3 por los eventos que lo tocaron), con numeros y textos anonimizados.
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { crearDbPrueba } from '../db/test-helpers.ts';
import type { FilaEvolution } from './backfill-whatsapp.ts';

const dbPath = crearDbPrueba();
process.env.ISPS_DB_PATH = dbPath;
process.env.WHATSAPP_CAPTURA_INSTANCIAS = 'wa-test';
// Import dinamico DESPUES de fijar ISPS_DB_PATH: el adaptador de Evolution arrastra el repository.
const { deduplicar, aprenderLids, ejecutarBackfill } = await import('./backfill-whatsapp.ts');
const repo = await import('../db/repository.ts');

function fila(id: string, extra: Partial<FilaEvolution['key']> = {}, over: Partial<FilaEvolution> = {}): FilaEvolution {
  return {
    instance: 'wa-test',
    key: { remoteJid: '573000000100@s.whatsapp.net', fromMe: false, id, ...extra },
    pushName: 'Persona',
    messageType: 'conversation',
    message: { conversation: `texto ${id}` },
    messageTimestamp: 1785110400,
    ...over,
  };
}

const lidSinAlt = (id: string) => fila(id, { remoteJid: '100000000000500@lid', addressingMode: 'lid' });
const lidConAlt = (id: string) =>
  fila(id, { remoteJid: '100000000000500@lid', remoteJidAlt: '573000000500@s.whatsapp.net', addressingMode: 'lid' });

test('deduplicar: el mismo mensaje x3 cuenta una vez y se queda con la fila que trae el telefono', () => {
  const out = deduplicar([lidSinAlt('A'), lidSinAlt('A'), lidConAlt('A'), fila('B')]);
  assert.equal(out.length, 2);
  assert.equal(out.find((f) => f.key.id === 'A')?.key.remoteJidAlt, '573000000500@s.whatsapp.net');
});

test('aprenderLids: un mensaje con el par resuelve el lid para todos los demas', () => {
  const lids = aprenderLids([lidSinAlt('A'), lidConAlt('B')]);
  assert.equal(lids.get('100000000000500@lid'), '573000000500');
});

test('dry-run: cuenta lo que se insertaria y no escribe nada', () => {
  const filas = [
    fila('1'), fila('1'), fila('1'), // x3
    lidSinAlt('2'), lidConAlt('3'),
    fila('4', { remoteJid: '120363000000000009@g.us', participant: '573000000700@s.whatsapp.net' }),
    fila('5', {}, { messageType: 'audioMessage', message: { audioMessage: { seconds: 5 } } }),
    fila('6', { fromMe: true }),
  ];
  const guardados = new Map([['1', { sinJid: false }], ['6', { sinJid: true }]]);
  const r = ejecutarBackfill(filas, { guardados, candidatos: [] });
  assert.equal(r.filasLeidas, 8);
  assert.equal(r.mensajesUnicos, 6);
  assert.equal(r.yaGuardados, 1);
  assert.equal(r.aEnriquecer, 1);
  assert.equal(r.aInsertar, 4);
  assert.equal(r.mensajesDespues, 6, 'unicos = lo que tendra la tabla');
  assert.equal(r.lidsTotal, 2);
  assert.equal(r.lidsConTelefono, 2, 'el lid sin alt se resuelve con el par de otro mensaje');
  assert.equal(r.grupos, 1);
  assert.equal(r.porTipo.audioMessage, 1);
  const db = new Database(dbPath);
  assert.equal((db.prepare('SELECT count(*) n FROM mensaje_whatsapp').get() as { n: number }).n, 0);
  db.close();
});

test('aplicar es idempotente: la segunda corrida no inserta nada y completa las filas viejas', () => {
  const db = new Database(dbPath);
  db.prepare(
    `INSERT INTO empresa (id_empresa, tipo_id, nombre_oficial, nombre_normalizado, estado_comercial, estado_notion, organizacion_activa_id)
     VALUES ('emp-bf','nit','Emp BF','emp bf','activo','on_hold',1)`,
  ).run();
  db.prepare(
    `INSERT INTO contacto (id_empresa, nombre, es_key_decision_maker, es_principal, telefono, fuente) VALUES ('emp-bf','Ana',0,1,'300 000 0500','seed')`,
  ).run();
  // Una fila de ANTES de la captura total: privacidad la dejo sin texto, sin telefono y sin jid.
  db.prepare(
    `INSERT INTO mensaje_whatsapp (mensaje_id, referencia_proveedor, telefono, texto, id_contacto, fecha, created_at, direccion)
     VALUES ('vieja', 'wa-test', NULL, NULL, NULL, '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z', 'entrante')`,
  ).run();
  db.close();

  const filas = [lidSinAlt('x1'), lidConAlt('x2'), fila('vieja', { remoteJid: '573000000500@s.whatsapp.net' }), fila('x3', { fromMe: true, remoteJid: '573000000500@s.whatsapp.net' })];
  const correr = () =>
    ejecutarBackfill(filas, {
      guardados: repo.idsMensajesWhatsapp(),
      candidatos: repo.candidatosContactoConTelefono(),
      insertar: (b, id) => repo.guardarMensajeBackfill(b.direccion, b.mensaje, id),
      enriquecer: (m, id) => repo.enriquecerMensajeWhatsapp(m, id),
      guardarLid: (lid, tel) => void repo.guardarLidTelefono(lid, tel, 'backfill'),
    });

  const uno = correr();
  assert.equal(uno.aInsertar, 3);
  assert.equal(uno.aEnriquecer, 1);
  const dos = correr();
  assert.equal(dos.aInsertar, 0, 'idempotente');
  assert.equal(dos.aEnriquecer, 0);
  assert.equal(dos.yaGuardados, 4);

  const d = new Database(dbPath);
  const x1 = d.prepare(`SELECT telefono, id_contacto, es_apertura, direccion FROM mensaje_whatsapp WHERE mensaje_id='x1'`).get() as Record<string, unknown>;
  assert.equal(x1.telefono, '573000000500', 'el @lid sin alt se resolvio con el par de x2');
  assert.ok(x1.id_contacto, 'y matchea el contacto de la cuenta');
  const vieja = d.prepare(`SELECT texto, telefono, id_contacto, remote_jid FROM mensaje_whatsapp WHERE mensaje_id='vieja'`).get() as Record<string, unknown>;
  assert.equal(vieja.texto, 'texto vieja', 'se llenaron los huecos de privacidad');
  assert.equal(vieja.remote_jid, '573000000500@s.whatsapp.net');
  const apert = d.prepare(`SELECT count(*) n FROM mensaje_whatsapp WHERE es_apertura=1`).get() as { n: number };
  assert.equal(apert.n, 0, 'el backfill nunca marca apertura');
  d.close();
});

test('lista permitida: las filas de otra linea no se cuentan, no ensenan lids y no se escriben', () => {
  const personal = { instance: 'wa-12368895214' };
  const insertados: string[] = [];
  const lids: string[] = [];
  const r = ejecutarBackfill(
    [fila('P1', {}, personal), { ...lidConAlt('P2'), ...personal }],
    { guardados: new Map(), candidatos: [], insertar: (b) => { insertados.push(b.mensaje.mensajeId); return 'insertado'; }, guardarLid: (l) => void lids.push(l) },
  );
  assert.equal(r.instanciaNoPermitida, 2);
  assert.equal(r.aInsertar, 0);
  assert.deepEqual(insertados, []);
  assert.deepEqual(lids, []);
  const m = { referenciaProveedor: 'wa-12368895214', telefono: '573000000001', texto: 'x', mensajeId: 'P3', fecha: '2026-07-27T00:00:00.000Z' };
  assert.equal(repo.guardarMensajeBackfill('entrante', m, null), 'no_permitido');
});
