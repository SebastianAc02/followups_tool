// Customer success (2026-12-11): estado de cliente, sin comunicaciones masivas, rol de cliente y
// estado del email del contacto. Lo que este archivo fija:
//
//   - marcar_estado_cliente escribe el lote entero o nada, deja historial por cambio, es
//     idempotente y lo que devuelve sale de releer la base (se cruza contra una conexion aparte).
//   - marcar_sin_comunicaciones exige motivo, y una empresa marcada no sale por ningun camino
//     masivo: ni la inscripcion de campana, ni programar_envios, ni correr_cadencia, ni el worker.
//   - un correo con rebote_hard no se intenta: el worker no lo empuja, programar_envios lo
//     rechaza y enviar_correo_directo lo saca de los destinatarios.
//   - el backfill desde notas es seco por default, idempotente y no pisa lo que ya tiene valor.
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { crearDbPrueba } from '../db/test-helpers.ts';

const dbPath = crearDbPrueba();
process.env.ISPS_DB_PATH = dbPath;

const {
  marcarEstadoClienteTool,
  marcarSinComunicacionesTool,
  clientesTool,
  backfillMarcasContactoTool,
  crearContactoTool,
  actualizarContactoTool,
  programarEnviosTool,
  correrCadenciaTool,
  enviarCorreoDirectoTool,
  lanzarCampanaTool,
} = await import('./tools.ts');
const { TOOLS_ESCRITURA, TOOLS_LECTURA } = await import('./server.ts');
const repo = await import('../db/repository.ts');

const ORG = 1;

function raw() {
  return new Database(dbPath);
}

function seedEmpresa(id: string, ciudad = 'cs-ciudad', opts: { operaBajoId?: string; org?: number } = {}) {
  const db = raw();
  db.prepare(
    `INSERT INTO empresa (id_empresa, tipo_id, nombre_oficial, nombre_normalizado, estado_comercial, estado_notion, ciudad_principal, organizacion_activa_id, owner, opera_bajo_id)
     VALUES (?, 'nit', ?, ?, 'activo', 'firma_pago', ?, ?, 'Sebastian Acosta Molina', ?)`,
  ).run(id, `Empresa ${id}`, id, ciudad, opts.org ?? ORG, opts.operaBajoId ?? null);
  db.close();
}

function seedContacto(idEmpresa: string, campos: { nombre?: string; email?: string | null; telefono?: string | null; notas?: string | null; rol?: string | null; estadoEmail?: string | null }) {
  const db = raw();
  const r = db
    .prepare(
      `INSERT INTO contacto (id_empresa, nombre, es_key_decision_maker, es_principal, telefono, email, notas, fuente, rol_cliente, estado_email)
       VALUES (?, ?, 0, 0, ?, ?, ?, 'seed', ?, ?)`,
    )
    .run(idEmpresa, campos.nombre ?? 'Persona', campos.telefono ?? null, campos.email ?? null, campos.notas ?? null, campos.rol ?? null, campos.estadoEmail ?? null);
  db.close();
  return Number(r.lastInsertRowid);
}

function filaEmpresa(id: string) {
  const db = raw();
  const f = db.prepare('SELECT * FROM empresa WHERE id_empresa = ?').get(id) as Record<string, unknown>;
  db.close();
  return f;
}

function filaContacto(id: number) {
  const db = raw();
  const f = db.prepare('SELECT * FROM contacto WHERE id_contacto = ?').get(id) as Record<string, unknown>;
  db.close();
  return f;
}

function contar(sqlTxt: string, ...params: unknown[]): number {
  const db = raw();
  const r = db.prepare(sqlTxt).get(...params) as { n: number };
  db.close();
  return r.n;
}

test('las acciones nuevas estan registradas en las constantes correctas', () => {
  for (const t of ['marcar_estado_cliente', 'marcar_sin_comunicaciones', 'backfill_marcas_contacto']) {
    assert.ok((TOOLS_ESCRITURA as readonly string[]).includes(t), t);
  }
  assert.ok((TOOLS_LECTURA as readonly string[]).includes('clientes'));
});

test('toda empresa nace no_cliente y sin marca de comunicaciones', () => {
  seedEmpresa('cs-default');
  const f = filaEmpresa('cs-default');
  assert.equal(f.estado_cliente, 'no_cliente');
  assert.equal(f.sin_comunicaciones_masivas, 0);
});

test('la base rechaza un estado de cliente o un rol fuera del vocabulario', () => {
  seedEmpresa('cs-check');
  const db = raw();
  assert.throws(() => db.prepare("UPDATE empresa SET estado_cliente = 'ex_cliente' WHERE id_empresa = 'cs-check'").run(), /CHECK/);
  assert.throws(
    () => db.prepare("INSERT INTO contacto (id_empresa, fuente, rol_cliente) VALUES ('cs-check', 's', 'maneja_onepay,gerente')").run(),
    /CHECK/,
  );
  assert.throws(() => db.prepare("INSERT INTO contacto (id_empresa, fuente, estado_email) VALUES ('cs-check', 's', 'rebotado')").run(), /CHECK/);
  db.close();
});

test('marcar_estado_cliente escribe el lote, deja historial y devuelve lo releido', () => {
  seedEmpresa('cs-a1');
  seedEmpresa('cs-a2');
  const r = marcarEstadoClienteTool(
    {
      empresas: [{ idEmpresa: 'cs-a1' }, { idEmpresa: 'cs-a2', nota: 'activo Rio desde 2026-12-10' }],
      estado: 'cliente_activo',
      fecha: '2026-12-01',
      fuente: 'metabase',
      quien: 'Sebastian Acosta Molina',
      nota: 'carga inicial',
    },
    ORG,
  );
  assert.equal(r.cambiadas, 2);
  assert.equal(r.respaldo, null);
  const a2 = r.empresas.find((e) => e.idEmpresa === 'cs-a2')!;
  const f = filaEmpresa('cs-a2');
  assert.equal(f.estado_cliente, 'cliente_activo');
  assert.equal(f.estado_cliente_nota, 'activo Rio desde 2026-12-10');
  assert.equal(f.estado_cliente_fecha, '2026-12-01');
  assert.equal(a2.releida.estadoCliente, f.estado_cliente);
  assert.equal(a2.releida.estadoClienteNota, f.estado_cliente_nota);
  assert.equal(r.empresas.find((e) => e.idEmpresa === 'cs-a1')!.releida.estadoClienteNota, 'carga inicial');
  assert.equal(a2.transicion?.estadoAnterior, 'no_cliente');
  assert.equal(contar("SELECT count(*) n FROM empresa_estado_cliente_historial WHERE id_empresa IN ('cs-a1','cs-a2')"), 2);
  assert.equal(r.conteoPorEstado.cliente_activo, contar("SELECT count(*) n FROM empresa WHERE estado_cliente = 'cliente_activo'"));
  // La etapa del embudo no se mueve.
  assert.equal(f.estado_notion, 'firma_pago');

  // Idempotente: el mismo lote otra vez no escribe nada nuevo.
  const r2 = marcarEstadoClienteTool(
    { empresas: [{ idEmpresa: 'cs-a1' }, { idEmpresa: 'cs-a2' }], estado: 'cliente_activo', fuente: 'metabase', quien: 'Sebastian Acosta Molina' },
    ORG,
  );
  assert.equal(r2.cambiadas, 0);
  assert.equal(r2.sinCambio, 2);
  assert.equal(contar("SELECT count(*) n FROM empresa_estado_cliente_historial WHERE id_empresa IN ('cs-a1','cs-a2')"), 2);

  // churn despues: la transicion guarda de donde venia.
  const r3 = marcarEstadoClienteTool({ empresas: [{ idEmpresa: 'cs-a1' }], estado: 'churn', fuente: 'metabase', quien: 'Sebastian Acosta Molina' }, ORG);
  assert.equal(r3.empresas[0].transicion?.estadoAnterior, 'cliente_activo');
  assert.deepEqual(
    repo.historialEstadoCliente('cs-a1').map((h) => h.estadoNuevo),
    ['cliente_activo', 'churn'],
  );
});

test('marcar_estado_cliente: una empresa invalida tumba el lote entero y no escribe nada', () => {
  seedEmpresa('cs-b1');
  seedEmpresa('cs-b-muerta', 'cs-ciudad', { operaBajoId: 'cs-b1' });
  seedEmpresa('cs-b-otra', 'cs-ciudad', { org: 77 });
  assert.throws(
    () =>
      marcarEstadoClienteTool(
        {
          empresas: [{ idEmpresa: 'cs-b1' }, { idEmpresa: 'no-existe' }, { idEmpresa: 'cs-b-muerta' }, { idEmpresa: 'cs-b-otra' }],
          estado: 'cliente_activo',
          fuente: 'metabase',
          quien: 'Sebastian Acosta Molina',
        },
        ORG,
      ),
    (e: Error) => /no se escribio nada/.test(e.message) && /no-existe/.test(e.message) && /absorbida/.test(e.message) && /organizacion 77/.test(e.message),
  );
  assert.equal(filaEmpresa('cs-b1').estado_cliente, 'no_cliente');
  assert.equal(contar("SELECT count(*) n FROM empresa_estado_cliente_historial WHERE id_empresa = 'cs-b1'"), 0);
  // Sin fuente o sin quien no hay escritura.
  assert.throws(() => marcarEstadoClienteTool({ empresas: [{ idEmpresa: 'cs-b1' }], estado: 'churn', fuente: '', quien: 'x' } as never, ORG));
});

test('marcar_sin_comunicaciones exige motivo, escribe, relee y se levanta', () => {
  seedEmpresa('cs-s1');
  assert.throws(() => marcarSinComunicacionesTool({ idsEmpresa: ['cs-s1'], activa: true, quien: 'Sebastian' }, ORG), /motivo/);
  const r = marcarSinComunicacionesTool({ idsEmpresa: ['cs-s1'], activa: true, motivo: 'se habla uno a uno', quien: 'Sebastian' }, ORG);
  const f = filaEmpresa('cs-s1');
  assert.equal(f.sin_comunicaciones_masivas, 1);
  assert.equal(r.empresas[0].releida.sinComunicacionesMasivas, true);
  assert.equal(r.empresas[0].releida.sinComunicacionesMotivo, f.sin_comunicaciones_motivo);
  assert.equal(r.totalMarcadas, contar('SELECT count(*) n FROM empresa WHERE sin_comunicaciones_masivas = 1'));

  const l = marcarSinComunicacionesTool({ idsEmpresa: ['cs-s1'], activa: false, quien: 'Sebastian' }, ORG);
  assert.equal(l.cambiadas, 1);
  const f2 = filaEmpresa('cs-s1');
  assert.equal(f2.sin_comunicaciones_masivas, 0);
  assert.equal(f2.sin_comunicaciones_motivo, null);
});

test('crear_contacto y actualizar_contacto aceptan rol de cliente y estado del email', () => {
  seedEmpresa('cs-c1');
  const r = crearContactoTool(
    {
      idEmpresa: 'cs-c1',
      nombre: 'Gerente',
      email: 'g@cs-c1.co',
      rolCliente: ['maneja_onepay', 'gerente'],
      estadoEmail: 'rebote_soft',
      estadoEmailFuente: 'mailsuite',
      estadoEmailFecha: '2026-12-02',
    },
    ORG,
  );
  assert.equal(r.creado, true);
  if (!r.creado) return;
  const f = filaContacto(r.contacto.idContacto);
  // Orden canonico en la base, sin importar como llego.
  assert.equal(f.rol_cliente, 'gerente,maneja_onepay');
  assert.deepEqual(r.contacto.rolCliente, ['gerente', 'maneja_onepay']);
  assert.equal(f.estado_email, 'rebote_soft');
  assert.equal(r.contacto.estadoEmailFecha, '2026-12-02');

  // estadoEmail sin fuente no entra.
  assert.throws(() => actualizarContactoTool({ idContacto: r.contacto.idContacto, estadoEmail: 'rebote_hard' }, ORG), /estadoEmailFuente/);

  const u = actualizarContactoTool({ idContacto: r.contacto.idContacto, rolCliente: null, estadoEmail: 'rebote_hard', estadoEmailFuente: 'gmail' }, ORG);
  assert.equal(u.actualizado, true);
  const f2 = filaContacto(r.contacto.idContacto);
  assert.equal(f2.rol_cliente, null);
  assert.equal(f2.estado_email, 'rebote_hard');

  // Cambiar el email sin decir su estado lo devuelve a "nadie lo verifico".
  actualizarContactoTool({ idContacto: r.contacto.idContacto, email: 'nuevo@cs-c1.co' }, ORG);
  const f3 = filaContacto(r.contacto.idContacto);
  assert.equal(f3.estado_email, null);
  assert.equal(f3.estado_email_fuente, null);
});

test('clientes agrupa contactos por rol, filtra sin gerente y deja fuera a los no_cliente', () => {
  seedEmpresa('cs-l1');
  seedEmpresa('cs-l2');
  seedEmpresa('cs-l3');
  seedContacto('cs-l1', { nombre: 'Ana', rol: 'gerente,maneja_onepay', email: 'ana@l1.co' });
  seedContacto('cs-l1', { nombre: 'Beto', rol: 'equipo' });
  seedContacto('cs-l1', { nombre: 'Caro' });
  seedContacto('cs-l2', { nombre: 'Dani', rol: 'maneja_onepay', estadoEmail: 'rebote_hard' });
  marcarEstadoClienteTool(
    { empresas: [{ idEmpresa: 'cs-l1' }, { idEmpresa: 'cs-l2' }], estado: 'cliente_sin_operar', fuente: 'metabase', quien: 'Sebastian' },
    ORG,
  );
  marcarSinComunicacionesTool({ idsEmpresa: ['cs-l2'], activa: true, motivo: 'uno a uno', quien: 'Sebastian' }, ORG);

  const r = clientesTool({ estados: ['cliente_sin_operar'] }, ORG);
  const l1 = r.empresas.find((e) => e.idEmpresa === 'cs-l1')!;
  assert.deepEqual(l1.contactos.gerente.map((c) => c.nombre), ['Ana']);
  assert.deepEqual(l1.contactos.manejaOnepay.map((c) => c.nombre), ['Ana']);
  assert.deepEqual(l1.contactos.equipo.map((c) => c.nombre), ['Beto']);
  assert.deepEqual(l1.contactos.sinRol.map((c) => c.nombre), ['Caro']);
  assert.equal(l1.tieneGerente, true);
  const l2 = r.empresas.find((e) => e.idEmpresa === 'cs-l2')!;
  assert.equal(l2.tieneGerente, false);
  assert.equal(l2.sinComunicacionesMasivas, true);
  assert.equal(l2.contactos.manejaOnepay[0].estadoEmail, 'rebote_hard');
  assert.equal(r.empresas.some((e) => e.idEmpresa === 'cs-l3'), false);

  const sg = clientesTool({ estados: ['cliente_sin_operar'], soloSinGerente: true }, ORG);
  assert.deepEqual(sg.empresas.map((e) => e.idEmpresa), ['cs-l2']);
  assert.equal(sg.sinGerente, 1);
  assert.equal(clientesTool({ soloSinComunicaciones: true }, ORG).empresas.some((e) => e.idEmpresa === 'cs-l2'), true);
});

test('leerMarcasDeNotas reconoce los formatos de la carga', () => {
  assert.deepEqual(repo.leerMarcasDeNotas('rol: gerente; tambien maneja_onepay').roles, ['gerente', 'maneja_onepay']);
  assert.deepEqual(repo.leerMarcasDeNotas('Rol: equipo\nllamar en la tarde').roles, ['equipo']);
  assert.equal(repo.leerMarcasDeNotas('rol: contador').rolIlegible, true);
  assert.equal(repo.leerMarcasDeNotas('habla con el rol: gerente').roles, null);
  const h = repo.leerMarcasDeNotas('rol: gerente\nemail rebotado (hard) Mailsuite 2026-12-02');
  assert.deepEqual([h.estadoEmail, h.estadoEmailFuente, h.estadoEmailFecha], ['rebote_hard', 'mailsuite', '2026-12-02']);
  const s = repo.leerMarcasDeNotas('email rebotado (soft) Mailsuite 2026-12-02, revisar');
  assert.equal(s.estadoEmail, 'rebote_soft');
});

test('leerMarcasDeNotas: "gerente" en texto libre despues del rol no cuenta (notas reales de la carga)', () => {
  // contacto 38
  assert.deepEqual(
    repo.leerMarcasDeNotas('rol: equipo. fuente: plataforma 2026-12-11. probable gerente según análisis previo, sin confirmar. CC 88030657.').roles,
    ['equipo'],
  );
  // contacto 85
  assert.deepEqual(
    repo.leerMarcasDeNotas('rol: equipo. fuente: plataforma 2026-12-11. gerente de la empresa aún en duda').roles,
    ['equipo'],
  );
  // contacto 87
  assert.deepEqual(
    repo.leerMarcasDeNotas('rol: equipo. fuente: plataforma 2026-12-11. probable gerente según análisis previo, sin confirmar').roles,
    ['equipo'],
  );
  // contacto 93
  assert.deepEqual(
    repo.leerMarcasDeNotas('rol: equipo. fuente: plataforma 2026-12-11. sin comunicaciones masivas. probable gerente según análisis previo, sin confirmar').roles,
    ['equipo'],
  );
  assert.deepEqual(
    repo.leerMarcasDeNotas('rol: gerente. fuente: Sebastián 2026-12-11; datos de contacto de la plataforma 2026-12-11').roles,
    ['gerente'],
  );
  assert.deepEqual(repo.leerMarcasDeNotas('rol: gerente; tambien maneja_onepay. fuente: plataforma').roles, ['gerente', 'maneja_onepay']);
  assert.deepEqual(repo.leerMarcasDeNotas('rol: equipo; Owner gerente probable').roles, ['equipo']);
});

test('backfill_marcas_contacto: seco por default, escribe con confirmar, idempotente y no pisa', () => {
  seedEmpresa('cs-bf');
  const a = seedContacto('cs-bf', { notas: 'rol: gerente; tambien maneja_onepay' });
  const b = seedContacto('cs-bf', { notas: 'rol: equipo\nemail rebotado (hard) Mailsuite 2026-12-02', email: 'b@bf.co' });
  const c = seedContacto('cs-bf', { notas: 'rol: gerente', rol: 'equipo' });
  const d = seedContacto('cs-bf', { notas: 'rol: tesorera' });

  const seco = backfillMarcasContactoTool({});
  assert.equal(seco.confirmado, false);
  assert.equal(filaContacto(a).rol_cliente, null);
  assert.ok(seco.rol.aEscribir.some((x) => x.idContacto === a && x.despues === 'gerente,maneja_onepay'));
  assert.ok(seco.rol.conflictos.some((x) => x.idContacto === c));
  assert.ok(seco.rol.ilegibles.some((x) => x.idContacto === d));
  assert.ok(seco.email.aEscribir.some((x) => x.idContacto === b && x.despues === 'rebote_hard'));

  // confirmar:true toma respaldo; la base de prueba es un archivo, asi que se puede.
  const r = backfillMarcasContactoTool({ confirmar: true });
  assert.ok(r.respaldo);
  assert.equal(filaContacto(a).rol_cliente, 'gerente,maneja_onepay');
  assert.equal(filaContacto(b).rol_cliente, 'equipo');
  assert.equal(filaContacto(b).estado_email, 'rebote_hard');
  assert.equal(filaContacto(b).estado_email_fecha, '2026-12-02');
  assert.equal(filaContacto(b).estado_email_fuente, 'mailsuite');
  // El conflicto no se piso.
  assert.equal(filaContacto(c).rol_cliente, 'equipo');
  assert.deepEqual(r.releidos.find((x) => x.idContacto === a)?.rolCliente, ['gerente', 'maneja_onepay']);

  const otra = backfillMarcasContactoTool({ confirmar: true });
  assert.equal(otra.rol.aEscribir.length, 0);
  assert.equal(otra.email.aEscribir.length, 0);
  assert.equal(otra.releidos.length, 0);
});

// --- compuertas de envio --------------------------------------------------------------

const CIUDAD_ENVIO = 'cs-envio';
seedEmpresa('cs-e-ok', CIUDAD_ENVIO);
seedEmpresa('cs-e-marcada', CIUDAD_ENVIO);
seedEmpresa('cs-e-rebote', CIUDAD_ENVIO);
seedContacto('cs-e-ok', { email: 'ok@e.co', telefono: '573001110001' });
seedContacto('cs-e-marcada', { email: 'marcada@e.co', telefono: '573001110002' });
const idContactoRebote = seedContacto('cs-e-rebote', { email: 'rebote@e.co', telefono: '573001110003' });

const idCadenciaCorreo = repo.crearCadencia({ nombre: 'cs correo', pasos: [{ orden: 1, diaOffset: 0, canal: 'correo', asunto: 'Hola', cuerpo: 'Cuerpo' }] });
const idSegmento = repo.guardarSegmento(
  { nombre: 'cs-seg', definicion: { condiciones: [{ campo: 'ciudad', op: 'en', valores: [CIUDAD_ENVIO] }] } },
  ORG,
);

test('la inscripcion de campana salta a la empresa marcada y lanzar_campana lo dice', async () => {
  marcarSinComunicacionesTool({ idsEmpresa: ['cs-e-marcada'], activa: true, motivo: 'cliente grande, uno a uno', quien: 'Sebastian' }, ORG);
  const idCampana = repo.crearCampana({ nombre: 'cs camp', idCadencia: idCadenciaCorreo, idSegmento }, ORG);

  const seco = await lanzarCampanaTool({ idCampana }, ORG, { idUsuario: 'u-cs', owner: 'Sebastian Acosta Molina' }, { empujarAhora: async () => {} });
  assert.deepEqual(seco.saltadasSinComunicaciones.map((e) => e.idEmpresa), ['cs-e-marcada']);
  assert.ok(seco.advertencias.some((a) => /sin comunicaciones masivas/.test(a)));
  assert.equal(seco.destinatarios.some((d) => d.idEmpresa === 'cs-e-marcada'), false);

  repo.inscribirCampana(idCampana, ORG);
  assert.equal(contar("SELECT count(*) n FROM inscripcion WHERE id_empresa = 'cs-e-marcada'"), 0);
  assert.equal(contar("SELECT count(*) n FROM inscripcion WHERE id_empresa = 'cs-e-ok'"), 1);
});

test('el worker no empuja pasos de una empresa marcada ni correos con rebote_hard; programar_envios los rechaza', () => {
  // Una campana anterior a la marca: los pasos ya existen y la marca igual los frena.
  const db = raw();
  db.prepare("UPDATE empresa SET sin_comunicaciones_masivas = 0 WHERE id_empresa = 'cs-e-marcada'").run();
  db.close();
  const seg2 = repo.guardarSegmento(
    { nombre: 'cs-seg2', definicion: { condiciones: [{ campo: 'ciudad', op: 'en', valores: [CIUDAD_ENVIO] }] } },
    ORG,
  );
  const idCampana = repo.crearCampana({ nombre: 'cs camp 2', idCadencia: idCadenciaCorreo, idSegmento: seg2 }, ORG);
  repo.inscribirCampana(idCampana, ORG);
  const db2 = raw();
  db2.prepare("UPDATE campana SET proveedor_campana_id = 'gmail-camp-cs', estado = 'activa' WHERE id_campana = ?").run(idCampana);
  const paso = db2.prepare('SELECT id_paso FROM paso_cadencia WHERE id_cadencia = ?').get(idCadenciaCorreo) as { id_paso: number };
  const version = db2.prepare('SELECT id_version FROM version_paso WHERE id_paso = ?').get(paso.id_paso) as { id_version: number };
  const destinos = db2
    .prepare(
      `SELECT i.id_empresa, d.id_destinatario FROM inscripcion i JOIN destinatario d ON d.id_inscripcion = i.id_inscripcion WHERE i.id_campana = ?`,
    )
    .all(idCampana) as { id_empresa: string; id_destinatario: number }[];
  db2.close();
  const idPasoDe: Record<string, number> = {};
  for (const d of destinos) {
    idPasoDe[d.id_empresa] = repo.crearPasoInscripcionPendiente({
      idDestinatario: d.id_destinatario,
      idPaso: paso.id_paso,
      idVersion: version.id_version,
      canal: 'correo',
      fechaProgramada: '2026-01-01',
    });
  }
  assert.ok(idPasoDe['cs-e-marcada'] && idPasoDe['cs-e-rebote'] && idPasoDe['cs-e-ok']);

  marcarSinComunicacionesTool({ idsEmpresa: ['cs-e-marcada'], activa: true, motivo: 'uno a uno', quien: 'Sebastian' }, ORG);
  actualizarContactoTool({ idContacto: idContactoRebote, estadoEmail: 'rebote_hard', estadoEmailFuente: 'mailsuite' }, ORG);

  const pendientes = repo.pasoInscripcionesPendientes('correo', '2026-12-11T12:00:00.000Z').map((f) => f.idPasoInscripcion);
  assert.ok(pendientes.includes(idPasoDe['cs-e-ok']));
  assert.equal(pendientes.includes(idPasoDe['cs-e-marcada']), false);
  assert.equal(pendientes.includes(idPasoDe['cs-e-rebote']), false);

  const r = programarEnviosTool({
    pasos: [
      { idPasoInscripcion: idPasoDe['cs-e-marcada'], cuerpo: 'x' },
      { idPasoInscripcion: idPasoDe['cs-e-rebote'], cuerpo: 'x' },
      { idPasoInscripcion: idPasoDe['cs-e-ok'], cuerpo: 'x' },
    ],
    horaInicio: '2026-12-12T16:00:00.000Z',
  });
  assert.deepEqual(
    r.rechazados.map((x) => x.motivo).sort(),
    ['email_rebote_hard', 'sin_comunicaciones_masivas'],
  );
  assert.equal(r.totalProgramados, 1);

  const cc = correrCadenciaTool({ idsEmpresa: ['cs-e-marcada', 'cs-e-rebote'], dias: 3 }, ORG);
  assert.deepEqual(cc.rechazos.map((x) => [x.idEmpresa, x.motivo]), [['cs-e-marcada', 'sin_comunicaciones_masivas']]);
  const rebote = cc.cuentas.find((c) => c.idEmpresa === 'cs-e-rebote')!;
  assert.ok(rebote.pasosSaltadosReboteHard.includes(idPasoDe['cs-e-rebote']));
  assert.equal(rebote.pasosCorridos.some((p) => p.idPasoInscripcion === idPasoDe['cs-e-rebote']), false);
});

test('enviar_correo_directo saca las direcciones con rebote_hard y bloquea si no queda ninguna', async () => {
  const deps = {
    remitente: async () => 'yo@onepay.la',
    enviar: async () => {
      throw new Error('no deberia mandar');
    },
  };
  const sesion = { idUsuario: 'u-cs', owner: 'Sebastian Acosta Molina' };
  const r = await enviarCorreoDirectoTool(
    { idEmpresa: 'cs-e-rebote', destinatarios: ['rebote@e.co', 'otra@e.co'], asunto: 'A', cuerpo: 'B' },
    ORG,
    sesion,
    deps,
  );
  assert.deepEqual(r.destinatarios, ['otra@e.co']);
  assert.deepEqual(r.saltadosReboteHard.map((x) => x.email), ['rebote@e.co']);

  const solo = await enviarCorreoDirectoTool(
    { idEmpresa: 'cs-e-rebote', destinatarios: ['REBOTE@e.co'], asunto: 'A', cuerpo: 'B', confirmar: true },
    ORG,
    sesion,
    deps,
  );
  assert.equal(solo.confirmado, false);
  assert.ok(solo.bloqueos.some((b) => /rebote duro/.test(b)));
});
