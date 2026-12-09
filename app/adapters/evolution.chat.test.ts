// Llamadas de chat de Evolution (archivar, buscar mensajes, acuses) con fetch mockeado. Las
// formas de request y respuesta salen del codigo del tag 2.3.7 de evolution-api, la version
// que corre en el VPS (GET / -> version 2.3.7, 2026-12-09). Ver el bloque de comentarios en
// evolution.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { crearDbPrueba, borrarDbPrueba } from '../db/test-helpers.ts';
import { marcarModoPrueba } from '../lib/modo-prueba.ts';

marcarModoPrueba(false);
const dbPath = crearDbPrueba();
process.env.ISPS_DB_PATH = dbPath;
process.env.FOLLOWUPS_CRYPTO_KEY = Buffer.alloc(32, 5).toString('base64');
process.env.EVOLUTION_API_BASE_URL = 'http://localhost:8080';

const { guardarCredencialConector } = await import('../db/repository.ts');
const { fechaDeCuid, buscarMensajesEvolution, acusesMensajeEvolution, archivarChatEvolution, ErrorEvolution } = await import('./evolution.ts');

function fetchFalso(handler: (path: string, body: any) => { status: number; body: unknown }) {
  return async (url: string | URL, init: RequestInit = {}) => {
    const href = url.toString().replace('http://localhost:8080', '');
    const { status, body } = handler(href, init.body ? JSON.parse(init.body as string) : null);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
}

const registro = (id: string, ts: number, fromMe: boolean, remoteJid = '12368895214@s.whatsapp.net', alt?: string) => ({
  id: `c${id}`,
  key: { id, remoteJid, fromMe, ...(alt ? { remoteJidAlt: alt } : {}) },
  messageType: 'conversation',
  message: { conversation: `texto ${id}` },
  messageTimestamp: ts,
  MessageUpdate: [],
});

test('fechaDeCuid: saca los ms del cuid v1 real; algo que no es cuid devuelve null', () => {
  // Par real: Message.id cms50if2r1qgmqr4x912xb6ne con messageTimestamp 1785264705.
  assert.equal(fechaDeCuid('cms50if2r1qgmqr4x912xb6ne'), '2026-07-28T18:51:45.747Z');
  assert.equal(fechaDeCuid('3EB0ABCDEF'), null);
  assert.equal(fechaDeCuid('c0000000000000000000000000'.slice(0, 25)), null, 'fuera de la ventana de cordura');
});

test('buscarMensajesEvolution manda remoteJid Y remoteJidAlt siempre que filtra por chat, y pagina', async (t) => {
  guardarCredencialConector('whatsapp', 'k');
  const cuerpos: any[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    fetchFalso((path, body) => {
      assert.equal(path, '/chat/findMessages/wa-573105182997');
      cuerpos.push(body);
      const recs = body.page === 1 ? [registro('A', 200, false), registro('B', 100, true)] : [registro('C', 50, true)];
      return { status: 200, body: { messages: { total: 3, pages: 2, currentPage: body.page, records: recs } } };
    }),
  );
  const jid = '12368895214@s.whatsapp.net';
  const r = await buscarMensajesEvolution(
    'wa-573105182997',
    { jids: [jid, jid], soloSalientes: true, desde: '2026-12-09T19:49:00.000Z', hasta: '2026-12-09T22:30:00.000Z' },
    { porPagina: 2 },
  );
  assert.deepEqual(cuerpos[0], {
    where: {
      key: { fromMe: true, remoteJid: jid, remoteJidAlt: jid },
      messageTimestamp: { gte: '2026-12-09T19:49:00.000Z', lte: '2026-12-09T22:30:00.000Z' },
    },
    offset: 2,
    page: 1,
  });
  assert.equal(cuerpos.length, 2);
  assert.deepEqual(r.mensajes.map((m) => m.key.id), ['A', 'B', 'C']);
  assert.equal(r.mensajes[0].texto, 'texto A');
  assert.equal(r.truncado, false);
});

test('buscarMensajesEvolution: un rango con un solo extremo falla (Evolution lo ignoraria en silencio)', async () => {
  await assert.rejects(() => buscarMensajesEvolution('x', { desde: '2026-12-09T00:00:00Z' }), /desde Y hasta/);
});

test('acusesMensajeEvolution filtra por keyId y deriva la hora del cuid de cada acuse', async (t) => {
  guardarCredencialConector('whatsapp', 'k');
  let cuerpo: any = null;
  t.mock.method(
    globalThis,
    'fetch',
    fetchFalso((path, body) => {
      assert.equal(path, '/chat/findStatusMessage/wa-1');
      cuerpo = body;
      return {
        status: 200,
        body: [
          { id: 'cms50if2r1qgmqr4x912xb6ne', keyId: 'MSG', status: 'DELIVERY_ACK' },
          { id: 'otro', keyId: 'MSG', status: 'READ' },
        ],
      };
    }),
  );
  const a = await acusesMensajeEvolution('wa-1', 'MSG');
  assert.deepEqual(cuerpo.where, { id: 'MSG' });
  assert.deepEqual(a, [
    { idInterno: 'cms50if2r1qgmqr4x912xb6ne', status: 'DELIVERY_ACK', registradoEn: '2026-07-28T18:51:45.747Z' },
    { idInterno: 'otro', status: 'READ', registradoEn: null },
  ]);
});

test('archivarChatEvolution manda lastMessage con key y messageTimestamp, y archive tal cual (tambien false)', async (t) => {
  guardarCredencialConector('whatsapp', 'k');
  let cuerpo: any = null;
  t.mock.method(
    globalThis,
    'fetch',
    fetchFalso((path, body) => {
      assert.equal(path, '/chat/archiveChat/wa-1');
      cuerpo = body;
      return { status: 201, body: { chatId: '12368895214@s.whatsapp.net', archived: true } };
    }),
  );
  const ultimo = {
    idInterno: 'cX',
    key: { id: 'MSG', remoteJid: '12368895214@s.whatsapp.net', remoteJidAlt: null, fromMe: true },
    messageTimestamp: 1765310000,
    messageType: 'conversation',
    texto: 'hola',
  };
  const r = await archivarChatEvolution('wa-1', ultimo, false);
  assert.deepEqual(cuerpo, {
    lastMessage: { key: { id: 'MSG', remoteJid: '12368895214@s.whatsapp.net', fromMe: true }, messageTimestamp: 1765310000 },
    archive: false,
  });
  assert.equal(r.chatId, '12368895214@s.whatsapp.net');
});

test('archivarChatEvolution: instancia inexistente sale como ErrorEvolution con instanciaNoExiste', async (t) => {
  guardarCredencialConector('whatsapp', 'k');
  t.mock.method(
    globalThis,
    'fetch',
    fetchFalso(() => ({ status: 404, body: { status: 404, error: 'Not Found', response: { message: ['The "wa-x" instance does not exist'] } } })),
  );
  const ultimo = { idInterno: 'c', key: { id: 'M', remoteJid: 'j', remoteJidAlt: null, fromMe: true }, messageTimestamp: 1, messageType: null, texto: null };
  await assert.rejects(
    () => archivarChatEvolution('wa-x', ultimo, true),
    (e: unknown) => e instanceof ErrorEvolution && e.instanciaNoExiste,
  );
});

test.after(() => borrarDbPrueba(dbPath));
