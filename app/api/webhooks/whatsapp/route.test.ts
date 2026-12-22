// El webhook de Evolution guardando lo que SALE (2026-07-26). Lo que estas pruebas cubren y
// no cubren ni el parser ni el repository por separado: que el saliente entra por el mismo
// endpoint sin desviar el camino del entrante, que se matchea contra el contacto por el
// telefono del destinatario, y que un error guardandolo no se convierte en 5xx (Evolution
// reintenta ante un 5xx y eso reprocesaria el payload).
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { crearDbPrueba } from '../../../db/test-helpers.ts';

const dbPath = crearDbPrueba();
process.env.ISPS_DB_PATH = dbPath;
// Base de pruebas REAL (un archivo con esquema), no :memory:. El webhook resuelve a que base
// pertenece la linea consultando linea_whatsapp en LAS DOS conexiones (db/ruteo-linea.ts), asi
// que la de pruebas tiene que existir con su esquema o el endpoint truena antes de guardar
// nada. Ninguna de las dos tiene lineas sembradas: sin fila en pruebas gana la real, que es
// justo la asimetria que ruteo-linea documenta.
process.env.PRUEBAS_DB_PATH = crearDbPrueba();
delete process.env.WHATSAPP_WEBHOOK_TOKEN; // sin token exigido: dev local procesa igual
process.env.WHATSAPP_CAPTURA_INSTANCIAS = 'linea-hook'; // la captura ampliada solo aplica a lineas listadas

const { POST } = await import('./route.ts');

function raw() {
  return new Database(dbPath);
}

{
  const db = raw();
  db.prepare(
    `INSERT INTO empresa (id_empresa, tipo_id, nombre_oficial, nombre_normalizado, estado_comercial, estado_notion, organizacion_activa_id)
     VALUES ('emp-hook','nit','Emp Hook','emp hook','activo','on_hold',1)`,
  ).run();
  // Telefono guardado con formato humano y sin indicativo: el match es por los ultimos 10
  // digitos, el mismo criterio que ya usaba el entrante.
  db.prepare(
    `INSERT INTO contacto (id_empresa, nombre, es_key_decision_maker, es_principal, telefono, fuente)
     VALUES ('emp-hook','Andres',0,1,'302 248 2292','seed')`,
  ).run();
  db.close();
}

function payloadSaliente(mensajeId: string, texto: string) {
  return {
    event: 'messages.upsert',
    instance: 'linea-hook',
    data: {
      key: { remoteJid: '573022482292@s.whatsapp.net', fromMe: true, id: mensajeId } as Record<string, unknown>,
      message: { conversation: texto },
      messageType: 'conversation',
      messageTimestamp: 1785110400,
    },
  };
}

function pedir(body: unknown) {
  return POST(
    new Request('http://localhost/api/webhooks/whatsapp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}

function filaDe(mensajeId: string) {
  const db = raw();
  const f = db
    .prepare(`SELECT direccion, es_apertura, texto, id_contacto, referencia_proveedor FROM mensaje_whatsapp WHERE mensaje_id = ?`)
    .get(mensajeId) as { direccion: string; es_apertura: number; texto: string; id_contacto: number | null; referencia_proveedor: string } | undefined;
  db.close();
  return f;
}

test('un mensaje que sale queda guardado, matcheado a su contacto y marcado apertura', async () => {
  const res = await pedir(payloadSaliente('hook-1', 'Hola Andres, te escribo de OnePay'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, saliente: true });

  const f = filaDe('hook-1');
  assert.equal(f?.direccion, 'saliente');
  assert.equal(f?.texto, 'Hola Andres, te escribo de OnePay');
  assert.equal(f?.referencia_proveedor, 'linea-hook');
  assert.ok(f?.id_contacto, 'matcheo al contacto por los ultimos 10 digitos');
  assert.equal(f?.es_apertura, 1);
});

// Evolution reintenta el mismo payload. Sin idempotencia real, el reintento duplicaria el
// mensaje de apertura y el conteo del lunes quedaria inflado por la red.
test('el reintento del mismo mensaje responde 200 y no duplica la fila', async () => {
  const res = await pedir(payloadSaliente('hook-1', 'Hola Andres, te escribo de OnePay'));
  assert.equal(res.status, 200);

  const db = raw();
  const n = (db.prepare(`SELECT count(*) n FROM mensaje_whatsapp WHERE mensaje_id='hook-1'`).get() as { n: number }).n;
  db.close();
  assert.equal(n, 1);
});

test('un segundo saliente a la misma cuenta ya no es apertura', async () => {
  await pedir(payloadSaliente('hook-2', 'Te reitero por si no lo viste'));
  assert.equal(filaDe('hook-2')?.es_apertura, 0);
});

// CAPTURA TOTAL (2026-12-21, revierte el filtro de privacidad del 2026-07-26): un mensaje del
// operador a un numero que no es contacto de ninguna cuenta SE GUARDA, sin contacto y sin ser
// apertura. El operador pidio poder releer cualquier hilo.
test('un saliente a un numero que no es de ninguna cuenta se guarda con id_contacto NULL', async () => {
  const otro = payloadSaliente('hook-sin-cuenta', 'nos vemos a las 7');
  otro.data.key = { remoteJid: '573159876543@s.whatsapp.net', fromMe: true, id: 'hook-sin-cuenta' };
  const res = await pedir(otro);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, saliente: true });

  const f = filaDe('hook-sin-cuenta');
  assert.equal(f?.texto, 'nos vemos a las 7');
  assert.equal(f?.id_contacto, null);
  assert.equal(f?.es_apertura, 0);
});

function totalFilas() {
  const db = raw();
  const n = (db.prepare(`SELECT count(*) n FROM mensaje_whatsapp`).get() as { n: number }).n;
  db.close();
  return n;
}

// El endpoint sigue ignorando lo que no es un mensaje: un evento de conexion no escribe nada.
test('lo que no es un mensaje se sigue ignorando', async () => {
  const antes = totalFilas();
  const res = await pedir({ event: 'connection.update', instance: 'linea-hook', data: { state: 'open' } });
  assert.deepEqual(await res.json(), { ok: true, ignorado: true });
  assert.equal(totalFilas(), antes);
});

// Regresion del camino que ya funcionaba: el entrante entra primero y sigue guardandose como
// entrante. Es la mitad que no se podia romper al agregar el saliente.
test('el entrante sigue entrando por su camino de siempre', async () => {
  const entrante = {
    ...payloadSaliente('hook-in-1', 'Si me interesa, cuentame mas'),
    data: {
      ...payloadSaliente('hook-in-1', 'Si me interesa, cuentame mas').data,
      key: { remoteJid: '573022482292@s.whatsapp.net', fromMe: false, id: 'hook-in-1' },
    },
  };
  const res = await pedir(entrante);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });

  const f = filaDe('hook-in-1');
  assert.equal(f?.direccion, 'entrante');
  assert.equal(f?.es_apertura, 0, 'un entrante nunca abre: no lo redactamos nosotros');
});

function tabla(sql: string, ...params: unknown[]) {
  const db = raw();
  const r = db.prepare(sql).all(...params);
  db.close();
  return r as Record<string, unknown>[];
}

function payloadEntranteLid(id: string, texto: string, conAlt: boolean) {
  return {
    event: 'messages.upsert',
    instance: 'linea-hook',
    data: {
      key: {
        remoteJid: '100000000000042@lid',
        ...(conAlt ? { remoteJidAlt: '573022482292@s.whatsapp.net' } : {}),
        fromMe: false,
        id,
        addressingMode: 'lid',
      },
      pushName: 'Andres',
      message: { conversation: texto },
      messageType: 'conversation',
      messageTimestamp: 1785110500,
    },
  };
}

// El caso central del diagnostico: el 94% llega como @lid. Un mensaje sin telefono se guarda
// con el lid como identidad; cuando otro payload del mismo lid trae el telefono, el hilo se
// reconcilia hacia atras (telefono y contacto) y los siguientes ya llegan resueltos.
test('@lid: sin telefono se guarda por lid; al aprender el par se reconcilia y matchea el contacto', async () => {
  await pedir(payloadEntranteLid('lid-1', 'buenas, soy Andres', false));
  let f = tabla(`SELECT telefono, id_contacto, remote_jid, tipo FROM mensaje_whatsapp WHERE mensaje_id='lid-1'`)[0];
  assert.equal(f.telefono, null, 'no se inventa un telefono');
  assert.equal(f.id_contacto, null);
  assert.equal(f.remote_jid, '100000000000042@lid');
  assert.equal(f.tipo, 'conversation');

  await pedir(payloadEntranteLid('lid-2', 'segundo mensaje', true));
  f = tabla(`SELECT telefono, id_contacto FROM mensaje_whatsapp WHERE mensaje_id='lid-2'`)[0];
  assert.equal(f.telefono, '573022482292');
  assert.ok(f.id_contacto, 'el telefono resuelto matchea el contacto de la cuenta');

  const previo = tabla(`SELECT telefono, id_contacto FROM mensaje_whatsapp WHERE mensaje_id='lid-1'`)[0];
  assert.equal(previo.telefono, '573022482292', 'el mensaje anterior del mismo lid se reconcilio');
  assert.ok(previo.id_contacto);

  await pedir(payloadEntranteLid('lid-3', 'tercero, sin alt', false));
  f = tabla(`SELECT telefono, id_contacto FROM mensaje_whatsapp WHERE mensaje_id='lid-3'`)[0];
  assert.equal(f.telefono, '573022482292', 'se resuelve por lid_telefono sin que el payload lo repita');
  assert.ok(f.id_contacto);
});

test('un grupo se guarda con es_grupo, sin telefono y sin contacto', async () => {
  await pedir({
    event: 'messages.upsert',
    instance: 'linea-hook',
    data: {
      key: { remoteJid: '120363000000000001@g.us', participant: '573022482292@s.whatsapp.net', fromMe: false, id: 'grp-1' },
      message: { conversation: 'mensaje de grupo' },
      messageType: 'conversation',
      messageTimestamp: 1785110600,
    },
  });
  const f = tabla(`SELECT es_grupo, telefono, id_contacto, participante, texto FROM mensaje_whatsapp WHERE mensaje_id='grp-1'`)[0];
  assert.equal(f.es_grupo, 1);
  assert.equal(f.telefono, null);
  assert.equal(f.id_contacto, null, 'el participante NO matchea contactos: un grupo no corta cadencias');
  assert.equal(f.participante, '573022482292');
  assert.equal(f.texto, 'mensaje de grupo');
});

test('un audio entrante se guarda con tipo y metadatos', async () => {
  await pedir({
    event: 'messages.upsert',
    instance: 'linea-hook',
    data: {
      key: { remoteJid: '573022482292@s.whatsapp.net', fromMe: false, id: 'aud-1' },
      message: { audioMessage: { url: 'x', mimetype: 'audio/ogg; codecs=opus', seconds: 21, ptt: true } },
      messageType: 'audioMessage',
      messageTimestamp: 1785110700,
    },
  });
  const f = tabla(`SELECT tipo, texto, metadatos, id_contacto FROM mensaje_whatsapp WHERE mensaje_id='aud-1'`)[0];
  assert.equal(f.tipo, 'audioMessage');
  assert.equal(f.texto, null);
  assert.deepEqual(JSON.parse(f.metadatos as string), { mimetype: 'audio/ogg; codecs=opus', seconds: 21, ptt: true });
  assert.ok(f.id_contacto);
});

test('MESSAGES_EDITED conserva el texto original; MESSAGES_DELETE marca y no borra', async () => {
  await pedir(payloadSaliente('ed-1', 'texto con error'));
  await pedir({
    event: 'messages.edited',
    instance: 'linea-hook',
    data: {
      key: { remoteJid: '573022482292@s.whatsapp.net', fromMe: true, id: 'ed-evt' },
      message: { protocolMessage: { key: { id: 'ed-1' }, type: 'MESSAGE_EDIT', editedMessage: { conversation: 'texto corregido' } } },
      messageTimestamp: 1785110800,
    },
  });
  let f = tabla(`SELECT texto, texto_original, editado_en, eliminado_en FROM mensaje_whatsapp WHERE mensaje_id='ed-1'`)[0];
  assert.equal(f.texto, 'texto corregido');
  assert.equal(f.texto_original, 'texto con error');
  assert.ok(f.editado_en);

  const res = await pedir({
    event: 'messages.delete',
    instance: 'linea-hook',
    data: { key: { remoteJid: '573022482292@s.whatsapp.net', fromMe: true, id: 'ed-1' } },
  });
  assert.deepEqual(await res.json(), { ok: true, eliminado: true });
  f = tabla(`SELECT texto, eliminado_en FROM mensaje_whatsapp WHERE mensaje_id='ed-1'`)[0];
  assert.ok(f.eliminado_en);
  assert.equal(f.texto, 'texto corregido', 'borrado no es perder el contenido');
});

test('un evento de mensaje sin id queda contado en whatsapp_descarte y responde 200', async () => {
  const res = await pedir({ event: 'messages.upsert', instance: 'linea-hook', data: { key: { fromMe: false } } });
  assert.equal(res.status, 200);
  const d = tabla(`SELECT motivo, referencia_proveedor FROM whatsapp_descarte`);
  assert.equal(d.length, 1);
  assert.equal(d[0].motivo, 'payload_no_reconocido');
  assert.equal(d[0].referencia_proveedor, 'linea-hook');
});

test('un error guardando responde 200, queda en whatsapp_descarte y no filtra el texto', async () => {
  const db = raw();
  db.exec(`ALTER TABLE mensaje_whatsapp RENAME TO mensaje_whatsapp_x`);
  db.close();
  try {
    const res = await pedir(payloadSaliente('boom-1', 'secreto que no debe quedar en el descarte'));
    assert.equal(res.status, 200);
  } finally {
    const d2 = raw();
    d2.exec(`ALTER TABLE mensaje_whatsapp_x RENAME TO mensaje_whatsapp`);
    d2.close();
  }
  const d = tabla(`SELECT * FROM whatsapp_descarte WHERE mensaje_id='boom-1'`);
  assert.equal(d.length, 1);
  assert.equal(d[0].motivo, 'error_guardando');
  assert.ok(!JSON.stringify(d[0]).includes('secreto'));
});

// Lista permitida (core/captura-whatsapp.ts): una linea fuera de la lista, como la personal,
// conserva exactamente el comportamiento anterior a la captura total.
const PERSONAL = 'wa-12368895214';
function personal(id: string, over: { jid?: string; fromMe?: boolean; message?: Record<string, unknown>; event?: string; alt?: string } = {}) {
  return {
    event: over.event ?? 'messages.upsert',
    instance: PERSONAL,
    data: {
      key: { remoteJid: over.jid ?? '573159000000@s.whatsapp.net', fromMe: over.fromMe ?? false, id, ...(over.alt ? { remoteJidAlt: over.alt } : {}) },
      message: over.message ?? { conversation: 'algo privado' },
      messageType: 'conversation',
      messageTimestamp: 1785110900,
    },
  };
}

test('linea fuera de la lista: saliente sin contacto no se guarda', async () => {
  const res = await pedir(personal('per-1', { fromMe: true }));
  assert.deepEqual(await res.json(), { ok: true, ignorado: 'saliente sin cuenta' });
  assert.equal(filaDe('per-1'), undefined);
});

test('linea fuera de la lista: entrante sin contacto queda sin texto, telefono ni metadatos', async () => {
  await pedir(personal('per-2'));
  const f = tabla(`SELECT texto, telefono, remote_jid, tipo, push_name, metadatos FROM mensaje_whatsapp WHERE mensaje_id='per-2'`)[0];
  assert.deepEqual(f, { texto: null, telefono: null, remote_jid: null, tipo: null, push_name: null, metadatos: null });
});

test('linea fuera de la lista: audio, send.message, ediciones y @lid con alt no amplian nada', async () => {
  const antes = totalFilas();
  await pedir(personal('per-3', { message: { audioMessage: { seconds: 3 } } }));
  await pedir(personal('per-4', { event: 'send.message', fromMe: true }));
  await pedir({ event: 'messages.delete', instance: PERSONAL, data: { key: { id: 'per-2' } } });
  assert.equal(totalFilas(), antes);
  assert.equal(tabla(`SELECT eliminado_en FROM mensaje_whatsapp WHERE mensaje_id='per-2'`)[0].eliminado_en, null);

  await pedir(personal('per-5', { jid: '100000000000077@lid', alt: '573022482292@s.whatsapp.net' }));
  const f = tabla(`SELECT id_contacto FROM mensaje_whatsapp WHERE mensaje_id='per-5'`)[0];
  assert.equal(f.id_contacto, null, 'como antes, un @lid no se traduce a telefono');
  assert.equal(tabla(`SELECT * FROM lid_telefono WHERE lid='100000000000077@lid'`).length, 0);
});

test('linea fuera de la lista: un contacto conocido se sigue guardando y la apertura no cambia', async () => {
  await pedir(personal('per-6', { jid: '573022482292@s.whatsapp.net', message: { conversation: 'respuesta' } }));
  const f = filaDe('per-6');
  assert.equal(f?.texto, 'respuesta');
  assert.ok(f?.id_contacto);
  assert.equal(f?.es_apertura, 0);
});
