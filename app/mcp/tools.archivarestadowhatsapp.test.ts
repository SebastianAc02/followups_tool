// archivar_chat_whatsapp (escritura) y estado_mensajes_whatsapp (lectura), 2026-12-09.
// Proveedor inyectado, sin red. Lo que se fija:
//   - las dos resuelven la linea propia igual que enviar_whatsapp_directo (activa por default,
//     instancia explicita solo si es del owner, sin sesion falla);
//   - archivar busca el ULTIMO mensaje del chat y falla explicito si no hay ninguno;
//   - archivar devuelve la confirmacion de Evolution y la operacion pedida, nunca un ok;
//   - si Evolution dice que la instancia no existe, la linea queda caida;
//   - estado_mensajes calcula entregado/leido/respuesta desde los acuses y los entrantes.
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { crearDbPrueba, borrarDbPrueba } from '../db/test-helpers.ts';

const dbPath = crearDbPrueba();
process.env.ISPS_DB_PATH = dbPath;
process.env.FOLLOWUPS_CRYPTO_KEY = Buffer.alloc(32, 5).toString('base64');
process.env.EVOLUTION_API_BASE_URL = 'http://localhost:8080';

const { archivarChatWhatsappTool, estadoMensajesWhatsappTool } = await import('./tools.ts');
const { crearMcpServer, TOOLS_ESCRITURA, TOOLS_LECTURA } = await import('./server.ts');
const { guardarCredencialConector } = await import('../db/repository.ts');

const OWNER = 'Sebastian Acosta Molina';
const sesion = (s: string) => ({ idUsuario: `u-arch-${s}`, owner: OWNER });

function seedLinea(idUsuario: string, ref: string, estado: string): number {
  const db = new Database(dbPath);
  const r = db
    .prepare(
      `INSERT INTO linea_whatsapp (numero, tipo, id_usuario, referencia_proveedor, estado, techo_diario) VALUES (?, 'personal', ?, ?, ?, 10)`,
    )
    .run(ref.replace(/\D/g, '') || '000', idUsuario, ref, estado);
  db.close();
  return Number(r.lastInsertRowid);
}
function estadoLinea(id: number): string {
  const db = new Database(dbPath);
  const r = db.prepare('SELECT estado FROM linea_whatsapp WHERE id = ?').get(id) as { estado: string };
  db.close();
  return r.estado;
}

const msg = (id: string, ts: number, fromMe: boolean, remoteJid = '12368895214@s.whatsapp.net', alt: string | null = null, texto: string | null = null) => ({
  idInterno: `c${id}`,
  key: { id, remoteJid, remoteJidAlt: alt, fromMe },
  messageTimestamp: ts,
  messageType: 'conversation',
  texto,
});

// --- archivar_chat_whatsapp ---

test('archivar: resuelve la linea activa, usa el ultimo mensaje y devuelve lo que confirmo Evolution', async () => {
  const s = sesion('ok');
  seedLinea(s.idUsuario, 'wa-573105182997', 'activa');
  const llamadas: any[] = [];
  const r = await archivarChatWhatsappTool({ telefono: '+1 (236) 889-5214' }, s, {
    ultimoMensaje: async (inst, tel) => {
      llamadas.push(['ultimo', inst, tel]);
      return msg('ULT', 1765310000, false, '9988@lid', '12368895214@s.whatsapp.net');
    },
    archivar: async (inst, ultimo, archivar) => {
      llamadas.push(['archivar', inst, ultimo.key.id, archivar]);
      return { chatId: '9988@lid', respuestaCruda: { chatId: '9988@lid', archived: true } };
    },
  });
  assert.deepEqual(llamadas, [
    ['ultimo', 'wa-573105182997', '12368895214'],
    ['archivar', 'wa-573105182997', 'ULT', true],
  ]);
  assert.equal(r.operacion, 'archivar');
  assert.equal(r.chatIdConfirmado, '9988@lid');
  assert.equal(r.ultimoMensaje.proveedorMensajeId, 'ULT');
  assert.equal(r.ultimoMensaje.enviadoEn, new Date(1765310000 * 1000).toISOString());
  assert.deepEqual(r.respuestaEvolution, { chatId: '9988@lid', archived: true });
  assert.equal(r.owner, OWNER);
});

test('archivar:false desarchiva y lo dice en operacion, aunque Evolution responda archived:true', async () => {
  const s = sesion('des');
  seedLinea(s.idUsuario, 'wa-des', 'activa');
  let pedido: boolean | null = null;
  const r = await archivarChatWhatsappTool({ telefono: '12368895214', archivar: false }, s, {
    ultimoMensaje: async () => msg('U', 1, true),
    archivar: async (_i, _u, a) => {
      pedido = a;
      return { chatId: '12368895214@s.whatsapp.net', respuestaCruda: { archived: true } };
    },
  });
  assert.equal(pedido, false);
  assert.equal(r.operacion, 'desarchivar');
});

test('archivar: sin ningun mensaje en el chat falla explicito y no llama a archivar', async () => {
  const s = sesion('vacio');
  seedLinea(s.idUsuario, 'wa-v', 'activa');
  let archivo = false;
  await assert.rejects(
    () =>
      archivarChatWhatsappTool({ telefono: '12368895214' }, s, {
        ultimoMensaje: async () => null,
        archivar: async () => {
          archivo = true;
          return { chatId: 'x', respuestaCruda: {} };
        },
      }),
    /no tiene ningún mensaje con 12368895214/,
  );
  assert.equal(archivo, false);
});

test('archivar: instancia de otro owner se rechaza; sin linea activa se rechaza; sin sesion se rechaza', async () => {
  const s = sesion('ajena');
  seedLinea('otro-usuario', 'wa-ajena', 'activa');
  const deps = { ultimoMensaje: async () => msg('U', 1, true), archivar: async () => ({ chatId: 'x', respuestaCruda: {} }) };
  await assert.rejects(() => archivarChatWhatsappTool({ telefono: '1', instancia: 'wa-ajena' }, s, deps), /no es una línea de/);
  await assert.rejects(() => archivarChatWhatsappTool({ telefono: '1' }, sesion('sin-linea'), deps), /no tiene una línea de WhatsApp activa/);
  await assert.rejects(() => archivarChatWhatsappTool({ telefono: '1' }, { idUsuario: '', owner: '' }, deps), /no trae usuario ni owner/);
  seedLinea(s.idUsuario, 'wa-propia', 'activa');
  await assert.rejects(() => archivarChatWhatsappTool({ telefono: '+++' }, s, deps), /telefono vacío/);
});

test('archivar con el camino real: instancia que Evolution no conoce deja la linea caida y la tool revienta', async (t) => {
  guardarCredencialConector('whatsapp', 'k');
  const s = sesion('caida');
  const idLinea = seedLinea(s.idUsuario, 'wa-muerta', 'activa');
  t.mock.method(globalThis, 'fetch', async () =>
    new Response(JSON.stringify({ status: 404, error: 'Not Found', response: { message: ['The "wa-muerta" instance does not exist'] } }), { status: 404 }),
  );
  await assert.rejects(() => archivarChatWhatsappTool({ telefono: '12368895214' }, s), /instance does not exist/);
  assert.equal(estadoLinea(idLinea), 'caida');
});

// --- estado_mensajes_whatsapp ---

function depsEstado(mensajesPorFiltro: (f: any) => any[], acuses: Record<string, { status: string; registradoEn: string | null }[]>) {
  const filtros: any[] = [];
  return {
    filtros,
    deps: {
      buscar: async (_i: string, f: any) => {
        filtros.push(f);
        return { mensajes: mensajesPorFiltro(f), truncado: false };
      },
      acuses: async (_i: string, id: string) => (acuses[id] ?? []).map((a, k) => ({ idInterno: `c${id}${k}`, ...a })),
      ahora: () => new Date('2026-12-09T23:00:00Z'),
    },
  };
}

test('estado por ids: entregado y leido con hora, primera respuesta posterior al envio con texto', async () => {
  const s = sesion('est-ids');
  seedLinea(s.idUsuario, 'wa-573105182997', 'activa');
  const envio = msg('E1', 1765311960, true, '12368895214@s.whatsapp.net', null, 'Hola, te escribo del webinar');
  const { deps, filtros } = depsEstado(
    (f) => (f.id ? [envio] : [msg('VIEJA', 1765300000, false, undefined, null, 'antes'), envio, msg('R2', 1765313000, false, undefined, null, 'segunda'), msg('R1', 1765312500, false, undefined, null, 'gracias')]),
    { E1: [{ status: 'SERVER_ACK', registradoEn: '2026-12-09T20:26:01Z' }, { status: 'DELIVERY_ACK', registradoEn: '2026-12-09T20:26:03Z' }, { status: 'READ', registradoEn: '2026-12-09T20:30:00Z' }] },
  );
  const r = await estadoMensajesWhatsappTool({ proveedorMensajeIds: ['E1', 'NOEXISTE'] }, s, {
    ...deps,
    buscar: async (i: string, f: any, o?: any) => (f.id === 'NOEXISTE' ? { mensajes: [], truncado: false } : deps.buscar(i, f)),
  });
  const it = r.items[0];
  assert.equal(it.encontrado, true);
  assert.equal(it.telefono, '12368895214');
  assert.deepEqual(it.envios[0].entregado, { si: true, hora: '2026-12-09T20:26:03Z', porLectura: false });
  assert.deepEqual(it.envios[0].leido, { si: true, hora: '2026-12-09T20:30:00Z' });
  assert.equal(it.respuesta.si, true);
  assert.equal(it.respuesta.proveedorMensajeId, 'R1', 'la PRIMERA respuesta posterior, no la ultima ni una anterior al envio');
  assert.equal(it.respuesta.texto, 'gracias');
  assert.equal(r.items[1].encontrado, false);
  assert.deepEqual(r.resumen, { consultados: 2, encontrados: 1, entregados: 1, leidos: 1, respondieron: 1 });
  const chat = filtros.find((f) => f.jids);
  assert.deepEqual(chat.jids, ['12368895214@s.whatsapp.net', '12368895214@s.whatsapp.net']);
});

test('estado por telefonos: exige desde; busca salientes en la ventana y consulta tambien el @lid del chat', async () => {
  const s = sesion('est-tel');
  seedLinea(s.idUsuario, 'wa-t', 'activa');
  const { deps, filtros } = depsEstado(
    (f) => {
      if (f.soloSalientes) return [msg('S1', 1765311960, true, '7777@lid', '12368895214@s.whatsapp.net')];
      if (f.jids[0] === '7777@lid') return [msg('S1', 1765311960, true, '7777@lid', '12368895214@s.whatsapp.net')];
      return [];
    },
    { S1: [{ status: 'READ', registradoEn: '2026-12-09T20:40:00Z' }] },
  );
  await assert.rejects(() => estadoMensajesWhatsappTool({ telefonos: ['12368895214'] }, s, deps), /hace falta desde/);
  const r = await estadoMensajesWhatsappTool({ telefonos: ['+1 236 889 5214'], desde: '2026-12-09T14:49:00-05:00', hasta: '2026-12-09T17:30:00-05:00' }, s, deps);
  const sal = filtros.find((f) => f.soloSalientes);
  assert.equal(sal.desde, '2026-12-09T19:49:00.000Z');
  assert.equal(sal.hasta, '2026-12-09T22:30:00.000Z');
  assert.deepEqual(
    filtros.filter((f) => !f.soloSalientes).map((f) => f.jids[0]).sort(),
    ['12368895214@s.whatsapp.net', '7777@lid'],
  );
  const e = r.items[0].envios[0];
  assert.deepEqual(e.entregado, { si: true, hora: null, porLectura: true }, 'READ sin DELIVERY_ACK: entregado sin hora inventada');
  assert.equal(r.items[0].respuesta.si, false);
});

test('estado: ids y telefonos a la vez, ninguno, o mas de 100, fallan explicito', async () => {
  const s = sesion('est-err');
  seedLinea(s.idUsuario, 'wa-e', 'activa');
  const { deps } = depsEstado(() => [], {});
  await assert.rejects(() => estadoMensajesWhatsappTool({}, s, deps), /uno de los dos/);
  await assert.rejects(() => estadoMensajesWhatsappTool({ proveedorMensajeIds: ['a'], telefonos: ['1'], desde: '2026-12-09' }, s, deps), /uno de los dos/);
  await assert.rejects(
    () => estadoMensajesWhatsappTool({ proveedorMensajeIds: Array.from({ length: 101 }, (_, i) => `m${i}`) }, s, deps),
    /máximo 100/,
  );
  await assert.rejects(() => estadoMensajesWhatsappTool({ telefonos: ['1'], desde: 'ayer' }, s, deps), /no es una fecha ISO/);
});

test('registro: archivar en TOOLS_ESCRITURA y solo con escritura; estado en TOOLS_LECTURA y siempre listada', async () => {
  assert.ok((TOOLS_ESCRITURA as readonly string[]).includes('archivar_chat_whatsapp'));
  assert.ok((TOOLS_LECTURA as readonly string[]).includes('estado_mensajes_whatsapp'));
  assert.equal((TOOLS_LECTURA as readonly string[]).includes('archivar_chat_whatsapp'), false);

  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  async function nombresDe(server: ReturnType<typeof crearMcpServer>) {
    const [c, sv] = InMemoryTransport.createLinkedPair();
    await server.connect(sv);
    const client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(c);
    const { tools } = await client.listTools();
    await client.close();
    return tools.map((t) => t.name);
  }
  const lectura = await nombresDe(crearMcpServer());
  assert.equal(lectura.includes('archivar_chat_whatsapp'), false);
  assert.equal(lectura.includes('estado_mensajes_whatsapp'), true);
  const escritura = await nombresDe(crearMcpServer({ escritura: true, idOrganizacion: 1, owner: OWNER, idUsuario: 'u' }));
  assert.equal(escritura.includes('archivar_chat_whatsapp'), true);
});

test.after(() => borrarDbPrueba(dbPath));
