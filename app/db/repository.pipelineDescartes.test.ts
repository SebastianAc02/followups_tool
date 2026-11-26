// Los leads con descarte vigente no salen en el pipeline (2026-11-26). Caso que lo origino:
// GCP-ENTERPRISE Google LLC, descartada no_califica el 24-nov, seguia en la columna Lead porque
// conservaba el notion_page_id de una ficha ya borrada.
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { crearDbPrueba, borrarDbPrueba } from './test-helpers.ts';

const dbPath = crearDbPrueba();
process.env.ISPS_DB_PATH = dbPath;

const { embudoPipeline, empresasDeEtapa, pipelineParaEndpoint } = await import('./repository.ts');

test.after(() => borrarDbPrueba(dbPath));

const HOY = '2026-11-26';

function seed(id: string, estado: string | null, motivo: string | null, fechaRetorno: string | null = null) {
  const raw = new Database(dbPath);
  raw.prepare(
    `INSERT INTO empresa (id_empresa, tipo_id, nombre_oficial, nombre_normalizado, estado_comercial, estado_notion,
                          organizacion_activa_id, notion_page_id, motivo_descarte, fecha_retorno)
     VALUES (?, 'nit', ?, ?, 'activo', ?, 1, ?, ?, ?)`,
  ).run(id, id, id, estado, `ntn-${id}`, motivo, fechaRetorno);
  raw.close();
}

seed('lead_limpio', 'lead', null);
seed('lead_no_califica', 'lead', 'no_califica');
seed('lead_ya_cliente', 'lead', 'ya_es_cliente');
seed('lead_congelada_vencida', 'lead', 'congelada', '2026-11-01');
seed('lead_congelada_vence_hoy', 'lead', 'congelada', HOY);
seed('lead_congelada_vigente', 'lead', 'congelada', '2027-05-25');
seed('hold_no_califica', 'on_hold', 'no_califica');
seed('sin_etapa_no_califica', null, 'no_califica');

const ids = (filas: { idEmpresa: string }[]) => filas.map((f) => f.idEmpresa).sort();

test('empresasDeEtapa lead: saca la descartada no_califica y la congelada vigente', () => {
  assert.deepEqual(ids(empresasDeEtapa('lead', 1, { hoy: HOY })), [
    'lead_congelada_vence_hoy',
    'lead_congelada_vencida',
    'lead_limpio',
    'lead_ya_cliente',
  ]);
});

test('ya_es_cliente nunca se oculta', () => {
  assert.ok(ids(empresasDeEtapa('lead', 1, { hoy: HOY })).includes('lead_ya_cliente'));
});

test('la congelada vuelve el dia de su fechaRetorno, no despues', () => {
  assert.equal(ids(empresasDeEtapa('lead', 1, { hoy: '2026-11-30' })).includes('lead_congelada_vence_hoy'), true);
  assert.equal(ids(empresasDeEtapa('lead', 1, { hoy: '2026-11-25' })).includes('lead_congelada_vence_hoy'), false);
  assert.equal(ids(empresasDeEtapa('lead', 1, { hoy: '2027-05-25' })).includes('lead_congelada_vigente'), true);
});

test('fuera de lead el descarte no saca a nadie: on_hold y sin etapa siguen', () => {
  assert.deepEqual(ids(empresasDeEtapa('on_hold', 1, { hoy: HOY })), ['hold_no_califica']);
  assert.deepEqual(ids(empresasDeEtapa('__sin_etapa__', 1, { hoy: HOY })), ['sin_etapa_no_califica']);
});

test('embudoPipeline cuenta lo mismo que lista empresasDeEtapa', () => {
  const conteos = embudoPipeline(1, { hoy: HOY });
  assert.equal(conteos.find((c) => c.estado === 'lead')?.total, 4);
  assert.equal(conteos.find((c) => c.estado === 'on_hold')?.total, 1);
});

test('pipelineParaEndpoint: solo filtra si se pide, para que el REST y deal_historia sigan viendo todo', () => {
  assert.equal(pipelineParaEndpoint(1).length, 8);
  const filtrada = ids(pipelineParaEndpoint(1, { sinDescartesEnLead: HOY }));
  assert.equal(filtrada.includes('lead_no_califica'), false);
  assert.equal(filtrada.includes('lead_congelada_vigente'), false);
  assert.equal(filtrada.includes('hold_no_califica'), true);
  assert.equal(filtrada.length, 6);
});
