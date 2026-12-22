// desenlazar_notion y el pipeline sin descartes, por el Client real del SDK: el inputSchema de
// registerTool bota en silencio las llaves que no declaro, y el gate de escritura se prueba
// listando las tools sin el permiso.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { crearDbPrueba, borrarDbPrueba } from '../db/test-helpers.ts';

const dbPath = crearDbPrueba();

// auditoria_campo y su trigger vienen de las migraciones reales, igual que en produccion (mismo
// corte que tools.fusionarEmpresas.test.ts): el rastro del page id viejo lo escribe el trigger.
{
  const raw = new Database(dbPath);
  const dir = path.join(process.cwd(), 'drizzle');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    const contenido = fs.readFileSync(path.join(dir, f), 'utf8');
    if (!contenido.includes('auditoria_campo')) continue;
    for (const stmt of contenido.split('--> statement-breakpoint')) if (stmt.trim()) raw.exec(stmt);
  }
  raw.close();
}

process.env.ISPS_DB_PATH = dbPath;

const { crearMcpServer, TOOLS_ESCRITURA, TOOLS_LECTURA } = await import('./server.ts');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');

test.after(() => borrarDbPrueba(dbPath));

const QUIEN = 'Sebastian Acosta Molina';
const PAGE = '30c95153c5cd810ebac5e5a2e1ecfced';

function seed(id: string, o: { estado?: string; page?: string | null; motivo?: string | null } = {}) {
  const db = new Database(dbPath);
  db.prepare(
    `INSERT INTO empresa (id_empresa, tipo_id, nombre_oficial, nombre_normalizado, estado_comercial,
                          estado_notion, organizacion_activa_id, notion_page_id, motivo_descarte)
     VALUES (?, 'nit', ?, ?, 'activo', ?, 1, ?, ?)`,
  ).run(id, `NOMBRE ${id}`, id, o.estado ?? 'lead', o.page === undefined ? `ntn-${id}` : o.page, o.motivo ?? null);
  db.close();
}

async function conectar(escritura = true) {
  const servidor = crearMcpServer({ escritura, idOrganizacion: 1 });
  const cliente = new Client({ name: 'prueba-desenlazar', version: '1.0.0' });
  const [t1, t2] = InMemoryTransport.createLinkedPair();
  await Promise.all([servidor.connect(t2), cliente.connect(t1)]);
  return cliente;
}

type Respuesta = { isError?: boolean; content: { text: string }[] };
const leer = (res: unknown) => JSON.parse((res as Respuesta).content[0].text);

test('desenlazar_notion es de escritura y no se lista sin el permiso', async () => {
  assert.ok((TOOLS_ESCRITURA as readonly string[]).includes('desenlazar_notion'));
  assert.equal((TOOLS_LECTURA as readonly string[]).includes('desenlazar_notion'), false);
  const lector = await conectar(false);
  const { tools } = await lector.listTools();
  assert.equal(tools.some((t) => t.name === 'desenlazar_notion'), false);
});

test('el inputSchema de desenlazar_notion exige idEmpresa, motivo y quien', async () => {
  const cliente = await conectar();
  const { tools } = await cliente.listTools();
  const t = tools.find((x) => x.name === 'desenlazar_notion')!;
  assert.deepEqual([...(t.inputSchema.required ?? [])].sort(), ['idEmpresa', 'motivo', 'quien']);
});

test('desenlazar_notion pone el page id en NULL, deja rastro y devuelve la empresa releida', async () => {
  seed('9990000145', { page: PAGE, motivo: 'no_califica' });
  const cliente = await conectar();
  const res = await cliente.callTool({
    name: 'desenlazar_notion',
    arguments: { idEmpresa: '9990000145', motivo: 'ficha borrada en Notion', quien: QUIEN },
  });
  assert.equal((res as Respuesta).isError, undefined);
  const r = leer(res);
  assert.deepEqual(r, {
    idEmpresa: '9990000145',
    nombre: 'NOMBRE 9990000145',
    notionPageId: null,
    estadoNotion: 'lead',
    motivoDescarte: 'no_califica',
    notionPageIdAnterior: PAGE,
  });

  const db = new Database(dbPath, { readonly: true });
  const emp = db.prepare(`SELECT notion_page_id, motivo_descarte, estado_notion FROM empresa WHERE id_empresa = ?`).get('9990000145') as Record<string, unknown>;
  const sync = db.prepare(`SELECT corrida, detalle FROM sync_cambios WHERE id_registro = ? AND corrida = 'desenlazar_notion'`).all('9990000145') as { detalle: string }[];
  const audit = db.prepare(`SELECT valor_anterior, valor_nuevo FROM auditoria_campo WHERE id_registro = ? AND campo = 'notion_page_id'`).all('9990000145') as Record<string, unknown>[];
  db.close();
  // La empresa no se borra y el descarte y la etapa no se tocan.
  assert.deepEqual(emp, { notion_page_id: null, motivo_descarte: 'no_califica', estado_notion: 'lead' });
  assert.equal(sync.length, 1);
  assert.match(sync[0].detalle, new RegExp(`${PAGE} -> NULL`));
  assert.match(sync[0].detalle, /ficha borrada en Notion/);
  assert.match(sync[0].detalle, new RegExp(QUIEN));
  assert.deepEqual(audit, [{ valor_anterior: PAGE, valor_nuevo: null }]);
});

test('desenlazar_notion falla explicito si la cuenta no tiene page id, y no escribe nada', async () => {
  seed('sin-page', { page: null });
  const cliente = await conectar();
  const res = (await cliente.callTool({
    name: 'desenlazar_notion',
    arguments: { idEmpresa: 'sin-page', motivo: 'x', quien: QUIEN },
  })) as Respuesta;
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /no tiene notion_page_id/);
  const db = new Database(dbPath, { readonly: true });
  const n = db.prepare(`SELECT count(*) n FROM sync_cambios WHERE id_registro = 'sin-page'`).get() as { n: number };
  db.close();
  assert.equal(n.n, 0);
});

test('desenlazar_notion falla si la empresa no existe', async () => {
  const cliente = await conectar();
  const res = (await cliente.callTool({
    name: 'desenlazar_notion',
    arguments: { idEmpresa: 'no-existe', motivo: 'x', quien: QUIEN },
  })) as Respuesta;
  assert.equal(res.isError, true);
  assert.match(res.content[0].text, /no existe/);
});

test('desenlazar_notion rechaza motivo o quien vacios', async () => {
  seed('vacio');
  const cliente = await conectar();
  for (const args of [
    { idEmpresa: 'vacio', motivo: '   ', quien: QUIEN },
    { idEmpresa: 'vacio', motivo: 'ficha borrada', quien: '' },
  ]) {
    const res = (await cliente.callTool({ name: 'desenlazar_notion', arguments: args })) as Respuesta;
    assert.equal(res.isError, true);
  }
  const db = new Database(dbPath, { readonly: true });
  const page = (db.prepare(`SELECT notion_page_id p FROM empresa WHERE id_empresa = 'vacio'`).get() as { p: string }).p;
  db.close();
  assert.equal(page, 'ntn-vacio');
});

test('pipeline y embudo del MCP no traen los leads con descarte vigente, salvo ya_es_cliente', async () => {
  seed('p-limpio');
  seed('p-descartado', { motivo: 'dijo_que_no' });
  seed('p-cliente', { motivo: 'ya_es_cliente' });
  seed('p-hold', { estado: 'on_hold', motivo: 'no_califica' });
  const cliente = await conectar(false);
  const ids = (leer(await cliente.callTool({ name: 'pipeline', arguments: {} })).empresas as { idEmpresa: string }[]).map(
    (e) => e.idEmpresa,
  );
  assert.ok(ids.includes('p-limpio'));
  assert.ok(ids.includes('p-cliente'));
  assert.ok(ids.includes('p-hold'));
  assert.equal(ids.includes('p-descartado'), false);

  const embudo = leer(await cliente.callTool({ name: 'embudo', arguments: {} }));
  const lead = (embudo.porEtapa as { etapa: string; total: number }[]).find((e) => e.etapa === 'lead')!;
  // Leads vivos sembrados en este archivo: p-limpio, p-cliente, vacio. Las demas quedaron sin
  // page id o descartadas.
  assert.equal(lead.total, 3);
});
