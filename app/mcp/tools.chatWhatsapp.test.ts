// chat_whatsapp (lectura, 2026-12-21): hilo de WhatsApp sin exigir empresa. Fixtures anonimos:
// numeros y nombres inventados. Cubre telefono, remote_jid, grupo, @lid con y sin telefono,
// nombre ambiguo, editado/eliminado, hora Bogota, paginacion y la busqueda por palabra.
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { crearDbPrueba, borrarDbPrueba, agregarEsquemaAuthOAuth } from '../db/test-helpers.ts';

const dbPath = crearDbPrueba();
agregarEsquemaAuthOAuth(dbPath); // tabla user, para resolver el email del operador
process.env.ISPS_DB_PATH = dbPath;
process.env.CHAT_WHATSAPP_USUARIO = 'u-operador';
delete process.env.WHATSAPP_CAPTURA_INSTANCIAS; // default: solo la linea del operador

const { chatWhatsappTool: chatReal } = await import('./tools.ts');
const chatWhatsappTool = (i: Parameters<typeof chatReal>[0]) => chatReal(i, { idUsuario: 'u-operador' });
const { crearMcpServer, TOOLS_LECTURA, TOOLS_ESCRITURA } = await import('./server.ts');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');

test.after(() => borrarDbPrueba(dbPath));

type Entrada = Parameters<typeof chatWhatsappTool>[0];
function hilo(i: Entrada) {
  const r = chatWhatsappTool(i);
  assert.equal(r.modo, 'hilo');
  return r as Extract<typeof r, { modo: 'hilo' }>;
}

const I = 'wa-573105182997';
const raw = new Database(dbPath);
const ins = raw.prepare(
  `INSERT INTO mensaje_whatsapp (mensaje_id,referencia_proveedor,telefono,texto,fecha,direccion,remote_jid,tipo,es_grupo,participante,push_name,metadatos,texto_original,editado_en,eliminado_en)
   VALUES (@id,@inst,@tel,@texto,@fecha,@dir,@jid,@tipo,@grupo,@part,@push,@meta,@orig,@edit,@elim)`,
);
function m(o: Record<string, unknown>) {
  ins.run({ inst: I, tel: null, texto: null, dir: 'entrante', jid: null, tipo: 'conversation', grupo: 0, part: null, push: null, meta: null, orig: null, edit: null, elim: null, ...o });
}
// Jorge (Peru): chat por telefono, 3 mensajes. 02:30Z del dia 22 = 21:30 del dia 21 en Bogota.
m({ id: 'j1', tel: '51900000001', jid: '51900000001@s.whatsapp.net', texto: 'Hola, te escribo por la integracion', fecha: '2026-12-22T02:30:00.000Z', push: 'Jorge Demo', dir: 'saliente' });
m({ id: 'j2', tel: '51900000001', jid: '51900000001@s.whatsapp.net', texto: 'El plan cuesta 50.000 mensuales', fecha: '2026-12-22T02:40:00.000Z', push: 'Jorge Demo', orig: 'El plan cuesta 40.000', edit: '2026-12-22T02:41:00.000Z' });
m({ id: 'j3', tel: '51900000001', jid: '51900000001@s.whatsapp.net', tipo: 'imageMessage', texto: null, meta: JSON.stringify({ caption: 'foto de pagos' }), fecha: '2026-12-23T15:00:00.000Z', push: 'Jorge Demo', elim: '2026-12-23T15:05:00.000Z' });
// El mismo Jorge por un @lid con telefono resuelto.
raw.exec(`INSERT INTO lid_telefono (lid,telefono,fuente,created_at) VALUES ('111111@lid','51900000001','remoteJidAlt','2026-12-21T00:00:00.000Z')`);
m({ id: 'j4', tel: '51900000001', jid: '111111@lid', texto: 'Ya te mande los pagos', fecha: '2026-12-24T10:00:00.000Z', push: 'Jorge Demo' });
// Un lid SIN telefono resuelto.
m({ id: 'l1', jid: '222222@lid', texto: 'Quien es este', fecha: '2026-12-24T11:00:00.000Z', push: 'Persona Lid' });
m({ id: 'l2', jid: '222222@lid', texto: 'Respondo luego', fecha: '2026-12-24T11:05:00.000Z', push: 'Persona Lid', dir: 'saliente' });
// Grupo.
m({ id: 'g1', jid: '120363000000000001@g.us', grupo: 1, part: '51900000001@s.whatsapp.net', texto: 'Bienvenidos al grupo', fecha: '2026-12-20T14:00:00.000Z', push: 'Jorge Demo' });
m({ id: 'g2', jid: '120363000000000001@g.us', grupo: 1, part: '573100000000@s.whatsapp.net', texto: 'Los pagos de enero', fecha: '2026-12-20T14:10:00.000Z', push: 'Operador', dir: 'saliente' });
// Dos personas con el mismo nombre (ambiguo) y otra instancia (no debe verse).
m({ id: 'a1', tel: '573001110001', jid: '573001110001@s.whatsapp.net', texto: 'hola', fecha: '2026-12-21T10:00:00.000Z', push: 'Maria Demo' });
m({ id: 'a2', tel: '573001110002', jid: '573001110002@s.whatsapp.net', texto: 'buenas', fecha: '2026-12-21T11:00:00.000Z', push: 'Maria Demo' });
m({ id: 'o1', inst: 'wa-otra', tel: '51900000001', jid: '51900000001@s.whatsapp.net', texto: 'de otra linea', fecha: '2026-12-21T12:00:00.000Z', push: 'Jorge Demo' });
raw.close();

test('por telefono: une el chat y su @lid resuelto, cronologico, con hora Bogota', () => {
  const r = hilo({ telefono: '+51 900 000 001' });
  assert.equal(r.modo, 'hilo');
  assert.deepEqual(r.mensajes.map((x) => x.mensajeId), ['j1', 'j2', 'j3', 'j4']);
  assert.equal(r.total, 4);
  assert.equal(r.mensajes[0].direccion, 'saliente');
  assert.equal(r.mensajes[0].fechaBogota, '2026-12-21 21:30:00'); // 02:30Z del 22 = 21:30 del 21
  assert.equal(r.mensajes[0].fechaUtc, '2026-12-22T02:30:00.000Z');
  assert.ok(!r.mensajes.some((x) => x.mensajeId === 'o1'), 'la otra instancia no se mezcla');
});

test('editado y eliminado: conserva texto_original y marcas; caption cuando no hay texto', () => {
  const r = hilo({ telefono: '51900000001' });
  const j2 = r.mensajes.find((x) => x.mensajeId === 'j2')!;
  assert.equal(j2.editado, true);
  assert.equal(j2.textoOriginal, 'El plan cuesta 40.000');
  const j3 = r.mensajes.find((x) => x.mensajeId === 'j3')!;
  assert.equal(j3.eliminado, true);
  assert.equal(j3.tipo, 'imageMessage');
  assert.equal(j3.texto, 'foto de pagos');
  assert.equal(j3.esCaption, true);
});

test('por remote_jid @s.whatsapp.net trae tambien el @lid ya resuelto', () => {
  const r = hilo({ remoteJid: '51900000001@s.whatsapp.net' });
  assert.deepEqual(r.mensajes.map((x) => x.mensajeId), ['j1', 'j2', 'j3', 'j4']);
});

test('por remote_jid @lid con telefono resuelto: trae el hilo del telefono y no advierte', () => {
  const r = hilo({ remoteJid: '111111@lid' });
  assert.equal(r.total, 4);
  assert.equal(r.advertencias.length, 0);
});

test('grupo: se lee por remote_jid, trae participante y no mezcla personas', () => {
  const r = hilo({ remoteJid: '120363000000000001@g.us' });
  assert.deepEqual(r.mensajes.map((x) => x.mensajeId), ['g1', 'g2']);
  assert.equal(r.mensajes[0].esGrupo, true);
  assert.equal(r.mensajes[0].participante, '51900000001@s.whatsapp.net');
});

test('@lid sin telefono resuelto: devuelve lo que hay y lo dice explicito', () => {
  const r = hilo({ remoteJid: '222222@lid' });
  assert.deepEqual(r.mensajes.map((x) => x.mensajeId), ['l1', 'l2']);
  assert.deepEqual(r.resuelto.lidsSinTelefonoResuelto, ['222222@lid']);
  assert.ok(r.advertencias.some((a) => a.includes('NO tiene telefono resuelto')));
});

test('@lid desconocido: no devuelve vacio mudo', () => {
  const r = hilo({ remoteJid: '999999@lid' });
  assert.equal(r.total, 0);
  assert.ok(r.advertencias.some((a) => a.includes('NO tiene telefono resuelto')));
});

test('por nombre: un solo contacto resuelve el hilo; el pushName del grupo no cuenta', () => {
  const r = hilo({ nombre: 'jorge demo' });
  assert.equal(r.total, 4);
  assert.ok(!r.mensajes.some((x) => x.esGrupo));
});

test('por nombre ambiguo: candidatos y cero mensajes, nunca un hilo mezclado', () => {
  const r = hilo({ nombre: 'maria demo' });
  assert.equal(r.ambiguo, true);
  assert.equal(r.total, 0);
  assert.equal(r.candidatos.length, 2);
  assert.ok(r.advertencias.some((a) => a.includes('2 chats distintos')));
});

test('rango de fechas en dia de Bogota: 21-dic incluye 02:30Z del 22', () => {
  const r = hilo({ telefono: '51900000001', desde: '2026-12-21', hasta: '2026-12-21' });
  assert.deepEqual(r.mensajes.map((x) => x.mensajeId), ['j1', 'j2']);
});

test('paginacion: limite 2, pagina 2, y desc trae lo mas reciente primero (dentro cronologico)', () => {
  const p2 = hilo({ telefono: '51900000001', limite: 2, pagina: 2 });
  assert.deepEqual(p2.mensajes.map((x) => x.mensajeId), ['j3', 'j4']);
  assert.equal(p2.paginas, 2);
  assert.equal(p2.siguientePagina, null);
  const d1 = hilo({ telefono: '51900000001', limite: 2, orden: 'desc' });
  assert.deepEqual(d1.mensajes.map((x) => x.mensajeId), ['j3', 'j4']);
  assert.equal(d1.siguientePagina, 2);
});

test('busqueda por palabra: devuelve los chats donde aparece, con fragmento', () => {
  const r = chatWhatsappTool({ buscar: 'pagos' });
  assert.equal(r.modo, 'busqueda');
  if (r.modo !== 'busqueda') return;
  assert.equal(r.totalChats, 2); // Jorge (telefono + lid + caption) y el grupo
  const jorge = r.chats.find((c) => c.telefono === '51900000001')!;
  assert.equal(jorge.coincidencias, 2); // caption de j3 y 'Ya te mande los pagos' de j4
  assert.ok(jorge.fragmentos[0].fragmento.toLowerCase().includes('pagos'));
  const grupo = r.chats.find((c) => c.esGrupo)!;
  assert.equal(grupo.remoteJid, '120363000000000001@g.us');
});

test('busqueda con caracter especial "50.000" y filtro de hilo con buscar + clave', () => {
  const b = chatWhatsappTool({ buscar: '50.000' });
  assert.equal(b.modo === 'busqueda' && b.totalChats, 1);
  const h = hilo({ telefono: '51900000001', buscar: 'pagos' });
  assert.deepEqual(h.mensajes.map((x) => x.mensajeId), ['j3', 'j4']);
  const sinComodin = chatWhatsappTool({ buscar: '%' });
  assert.equal(sinComodin.modo === 'busqueda' && sinComodin.totalChats, 0);
});

test('sin clave ni buscar falla; clave inexistente avisa en vez de adivinar', () => {
  assert.throws(() => chatWhatsappTool({}));
  const r = hilo({ telefono: '51999999999' });
  assert.equal(r.total, 0);
});

test('aparece en tools/list y es de LECTURA', async () => {
  assert.ok((TOOLS_LECTURA as readonly string[]).includes('chat_whatsapp'));
  assert.ok(!(TOOLS_ESCRITURA as readonly string[]).includes('chat_whatsapp'));
  const server = crearMcpServer({ idUsuario: 'u-operador' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 't', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const tools = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(tools.includes('chat_whatsapp'));
  const out = await client.callTool({ name: 'chat_whatsapp', arguments: { remoteJid: '120363000000000001@g.us' } });
  assert.ok(JSON.stringify(out).includes('Bienvenidos'));
});

test('permiso: sin identidad, otro usuario, admin o CRO reciben negativa', async () => {
  const db = new Database(dbPath);
  db.prepare(
    `INSERT INTO user (id, name, email, owner, admin, ver_todo_pipeline, escritura_mcp) VALUES ('u-admin','Admin','admin@ejemplo.test','Admin',1,1,1)`,
  ).run();
  db.prepare(`INSERT INTO user (id, name, email) VALUES ('u-mail','Operador','operador@ejemplo.test')`).run();
  db.close();
  const clave = { telefono: '51900000001' };
  for (const sesion of [undefined, {}, { idUsuario: '' }, { idUsuario: 'u-admin' }, { idUsuario: 'no-existe' }]) {
    assert.throws(() => chatReal(clave, sesion), /acceso denegado/);
    assert.throws(() => chatReal({ buscar: 'pagos' }, sesion), /acceso denegado/);
  }
  const server = crearMcpServer({ idUsuario: 'u-admin', owner: 'Admin', escritura: true });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 't', version: '1' });
  await Promise.all([server.connect(a), client.connect(b)]);
  const out = await client.callTool({ name: 'chat_whatsapp', arguments: clave });
  assert.equal(out.isError, true);
  assert.ok(!JSON.stringify(out).includes('integracion'));
});

test('permiso: sin CHAT_WHATSAPP_USUARIO nadie lee; con email configurado entra ese usuario', () => {
  const previo = process.env.CHAT_WHATSAPP_USUARIO;
  try {
    delete process.env.CHAT_WHATSAPP_USUARIO;
    assert.throws(() => chatReal({ telefono: '51900000001' }, { idUsuario: 'u-operador' }), /acceso denegado/);
    process.env.CHAT_WHATSAPP_USUARIO = 'Operador@ejemplo.test';
    assert.equal(chatReal({ telefono: '51900000001' }, { idUsuario: 'u-mail' }).modo, 'hilo');
    assert.throws(() => chatReal({ telefono: '51900000001' }, { idUsuario: 'u-admin' }), /acceso denegado/);
  } finally {
    process.env.CHAT_WHATSAPP_USUARIO = previo;
  }
});

test('una instancia fuera de la lista no se puede leer', () => {
  assert.throws(() => chatWhatsappTool({ telefono: '51900000001', instancia: 'wa-12368895214' }), /lista de captura/);
});
