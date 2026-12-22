// Helpers SOLO para pruebas de Repository. No se usa en runtime de la app.
// Crea una DB SQLite de prueba (archivo temporal) con el subset de tablas reales
// que necesita registrarToque, replicando a mano las columnas relevantes de isps.db.
// DDL verificado columna por columna contra app/db/schema.ts (Drizzle), no contra
// isps.db directo. Esta duplicación puede desincronizarse en silencio: ver S3 en
// planning/tasks-v2.md.

import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function crearDbPrueba() {
  const dbPath = path.join(os.tmpdir(), `followups-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');

  sqlite.exec(`
    CREATE TABLE empresa (
      id_empresa TEXT PRIMARY KEY,
      tipo_id TEXT NOT NULL,
      nombre_oficial TEXT NOT NULL,
      nombre_normalizado TEXT NOT NULL,
      nombre_legal TEXT,
      opera_bajo_id TEXT,
      id_empresa_matriz TEXT,
      ciudad_principal TEXT,
      departamento TEXT,
      es_cliente INTEGER NOT NULL DEFAULT 0,
      en_conversacion INTEGER NOT NULL DEFAULT 0,
      crm_software TEXT,
      -- Migracion 0023: de quien es la cuenta, y la procedencia de ese dato.
      aliado TEXT,
      aliado_fuente TEXT,
      aliado_fecha TEXT,
      aliado_quien TEXT,
      -- Migracion 0025: por que la cuenta no entra a la lista, y cuando vuelve si estaba congelada.
      motivo_descarte TEXT,
      motivo_descarte_nota TEXT,
      descarte_fecha TEXT,
      descarte_quien TEXT,
      fecha_retorno TEXT,
      -- Migracion 0028: la tarea del operador que tiene quieta a la cuenta.
      tarea_bloqueante TEXT,
      tarea_bloqueante_desde TEXT,
      tarea_bloqueante_quien TEXT,
      estado_comercial TEXT NOT NULL,
      estado_notion TEXT,
      -- Migracion 0032: espejo del Estado de la ficha de Notion, con el mismo CHECK que produccion.
      estado_ficha_notion TEXT CHECK (estado_ficha_notion IS NULL OR estado_ficha_notion IN ('lead','on_hold','contacto_iniciado','reunion_agendada','oportunidad','cierre_documentacion','enviar_contrato','firma_pendiente','contrato_firmado','firma_pago')),
      estado_ficha_notion_fecha TEXT,
      -- Migracion 0034: estado de cliente y sin comunicaciones masivas, con el mismo CHECK que produccion.
      estado_cliente TEXT NOT NULL DEFAULT 'no_cliente' CHECK (estado_cliente IN ('cliente_activo','cliente_sin_operar','churn','no_cliente')),
      estado_cliente_fecha TEXT,
      estado_cliente_fuente TEXT,
      estado_cliente_nota TEXT,
      estado_cliente_quien TEXT,
      sin_comunicaciones_masivas INTEGER NOT NULL DEFAULT 0 CHECK (sin_comunicaciones_masivas IN (0,1)),
      sin_comunicaciones_motivo TEXT,
      sin_comunicaciones_fecha TEXT,
      sin_comunicaciones_quien TEXT,
      prioridad_comercial INTEGER,
      pasarela_actual TEXT,
      categoria TEXT,
      notas_discovery TEXT,
      brief TEXT,
      owner TEXT,
      proximo_follow_up_fecha TEXT,
      proximo_paso TEXT,
      proximo_canal TEXT,
      pbx_forma TEXT,
      notion_page_id TEXT,
      -- Migracion 0011: el nombre como aparece en Notion (marca comercial), al lado de la razon
      -- social del RUES que guarda nombre_oficial. Misma clase de desincronizacion que la nota de
      -- abajo: si falta aca, cualquier INSERT de Drizzle sobre empresa revienta.
      nombre_notion TEXT,
      organizacion_activa_id INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      id_plan INTEGER,
      pct_digital REAL,
      -- Las 11 columnas de CRM portable (commit d637713). Faltaban aca y el harness lo
      -- toleraba porque nadie INSERTABA en empresa desde el codigo, solo UPDATE: Drizzle
      -- mete TODAS las columnas mapeadas en un INSERT, aunque el caller no las nombre, asi
      -- que crearEmpresa reventaba con "table empresa has no column named fuente_lead". Es
      -- la misma clase de desincronizacion que ya documenta la cabecera de este archivo.
      fuente_lead TEXT,
      -- Migracion 0030: la procedencia del origen del lead.
      fuente_lead_procedencia TEXT,
      fuente_lead_fecha TEXT,
      fuente_lead_quien TEXT,
      fecha_primer_contacto TEXT,
      fecha_ultimo_contacto TEXT,
      razon_perdida TEXT,
      contactado INTEGER,
      respondio INTEGER,
      agendado INTEGER,
      se_presento INTEGER,
      califica INTEGER,
      tier TEXT,
      tipo_empresa TEXT,
      -- Las 3 columnas que existen en isps.db y que schema.ts NO mapea (Drizzle nunca las
      -- toca, por eso faltaban aca sin romper nada). Entran con la migracion 0015: el trigger
      -- de auditoria las nombra, y SQLite valida el cuerpo de un trigger al crearlo, asi que
      -- sin ellas el CREATE TRIGGER revienta con "no such column" en cualquier base que se
      -- arme con este DDL. Verificadas contra produccion el 2026-07-25 (empresa: 45 columnas).
      metabase_uid TEXT,
      ubicacion_fuente TEXT,
      score_outbound REAL
    );

    -- Mismo indice UNICO PARCIAL que isps.db real (ux_empresa_notion_page_id): dos cuentas
    -- no pueden apuntar a la misma pagina de Notion, pero muchas pueden no apuntar a ninguna.
    -- Se replica aca (2026-07-24) porque crearEmpresa/actualizarEmpresa dependen de el como
    -- ultima red debajo de su chequeo con mensaje claro; sin el indice, el harness no puede
    -- probar que la red existe.
    CREATE UNIQUE INDEX ux_empresa_notion_page_id
      ON empresa(notion_page_id) WHERE notion_page_id IS NOT NULL;

    CREATE TABLE plan (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL UNIQUE,
      saas_mensual INTEGER NOT NULL,
      tarifa_txn INTEGER NOT NULL
    );

    CREATE TABLE contacto (
      id_contacto INTEGER PRIMARY KEY AUTOINCREMENT,
      id_empresa TEXT NOT NULL,
      nombre TEXT,
      apellido TEXT,
      cargo TEXT,
      cargo_categoria TEXT,
      es_key_decision_maker INTEGER NOT NULL DEFAULT 0,
      es_principal INTEGER NOT NULL DEFAULT 0,
      telefono TEXT,
      email TEXT,
      linkedin TEXT,
      notas TEXT,
      fuente TEXT NOT NULL,
      -- Migracion 0034: papel de la persona del lado del cliente, conjunto en orden canonico.
      rol_cliente TEXT CHECK (rol_cliente IS NULL OR rol_cliente IN ('gerente','maneja_onepay','equipo','gerente,maneja_onepay','gerente,equipo','maneja_onepay,equipo','gerente,maneja_onepay,equipo')),
      estado_email TEXT CHECK (estado_email IS NULL OR estado_email IN ('valido','rebote_hard','rebote_soft')),
      estado_email_fecha TEXT,
      estado_email_fuente TEXT
    );

    CREATE UNIQUE INDEX uq_contacto_principal ON contacto(id_empresa) WHERE es_principal = 1;

    CREATE TABLE toque (
      id_toque INTEGER PRIMARY KEY AUTOINCREMENT,
      id_empresa TEXT NOT NULL,
      id_contacto INTEGER,
      fecha TEXT,
      -- Migracion 0014: el dia canonico del toque (ISO) y el texto que no se pudo parsear.
      fecha_dia TEXT,
      fecha_texto TEXT,
      canal TEXT,
      -- Migracion 0022: a QUE fue el toque (TIPOS_TOQUE), eje distinto de por donde se toco.
      tipo_toque TEXT,
      resultado TEXT,
      -- Migracion 0014: cuanto duro, en segundos.
      duracion_segundos INTEGER,
      que_paso TEXT,
      proximo_paso TEXT,
      proximo_follow_up_fecha TEXT,
      transcript_proveedor TEXT,
      transcript_id TEXT,
      transcript_url TEXT,
      resumen TEXT,
      transcript_resumen TEXT,
      razon_perdida TEXT,
      -- Migracion 0014: la prosa que acompania al valor acotado, en razon de perdida y objecion.
      razon_perdida_nota TEXT,
      objecion TEXT,
      objecion_nota TEXT,
      accion_cliente TEXT,
      -- Migracion 0014: las dos fechas de la reunion, la que se agendo y la que ocurrio.
      reunion_fecha_propuesta TEXT,
      reunion_fecha_ocurrida TEXT,
      fuente TEXT NOT NULL,
      -- Migracion 0012: quien ejecuto el toque, distinto del owner del deal. Nullable, sin
      -- default (NULL = no atribuido). Si falta aca, cualquier INSERT de Drizzle sobre toque
      -- revienta, igual que paso con nombre_notion.
      ejecutado_por TEXT,
      id_organizacion INTEGER NOT NULL DEFAULT 1,
      created_at TEXT
    );

    CREATE TABLE empresa_usuarios (
      id_empresa TEXT PRIMARY KEY,
      usuarios_reales REAL,
      usuarios_reales_fuente TEXT,
      usuarios_estimados REAL,
      usuarios_est_fuente TEXT,
      -- En isps.db real esta columna es GENERATED ALWAYS ... STORED. En el harness de
      -- pruebas se deja como REAL plano a proposito: otros tests (repository.embudo.test.ts)
      -- insertan usuarios_efectivos con un valor distinto de usuarios_estimados para probar
      -- la suma del embudo, cosa que una columna generada rechazaria. El recalculo automatico
      -- lo cubre la DB real, no se asegura aca.
      usuarios_efectivos REAL,
      -- NOT NULL DEFAULT como en isps.db real: sin esto el harness no reproduce el
      -- NOT NULL constraint que rompe los inserts sin actualizado_en explicito.
      actualizado_en TEXT NOT NULL DEFAULT (datetime('now')),
      actualizado_por TEXT
    );

    CREATE TABLE sync_cambios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fecha TEXT,
      corrida TEXT,
      fuente TEXT,
      entidad TEXT,
      id_registro TEXT,
      accion TEXT,
      detalle TEXT
    );

    CREATE TABLE conector (
      id_conector INTEGER PRIMARY KEY AUTOINCREMENT,
      proveedor TEXT NOT NULL,
      id_usuario TEXT,
      id_organizacion INTEGER,
      credencial_ciphertext TEXT,
      estado TEXT NOT NULL DEFAULT 'sin_credencial',
      ultima_corrida TEXT,
      ultimo_resultado TEXT,
      created_at TEXT,
      updated_at TEXT,
      UNIQUE(proveedor, id_usuario)
    );

    CREATE TABLE conector_config (
      proveedor TEXT PRIMARY KEY,
      id_organizacion INTEGER,
      modo TEXT NOT NULL,
      habilitado INTEGER NOT NULL DEFAULT 1,
      agregado_por TEXT,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE configuracion_admin (
      clave TEXT PRIMARY KEY,
      valor TEXT NOT NULL,
      actualizado_por TEXT,
      updated_at TEXT
    );

    CREATE TABLE identidad_decision (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      a TEXT NOT NULL,
      b TEXT NOT NULL,
      veredicto TEXT NOT NULL CHECK (veredicto IN ('mismo','distinto','satelite_de')),
      decidido_por TEXT NOT NULL,
      nota TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE empresa_alias (
      id_alias INTEGER PRIMARY KEY AUTOINCREMENT,
      id_empresa TEXT NOT NULL,
      alias TEXT NOT NULL,
      fuente TEXT NOT NULL,
      confianza TEXT NOT NULL DEFAULT 'alta',
      created_at TEXT
    );

    CREATE TABLE prospeccion (
      id_prospeccion INTEGER PRIMARY KEY AUTOINCREMENT,
      id_empresa TEXT,
      empresa_nombre_raw TEXT NOT NULL,
      usuarios_estimados REAL,
      ciudad_principal TEXT,
      departamento TEXT,
      website TEXT,
      telefonos_raw TEXT,
      fuente TEXT NOT NULL DEFAULT 'prospeccion_7',
      created_at TEXT
    );

    CREATE TABLE outbox (
      id_outbox INTEGER PRIMARY KEY AUTOINCREMENT,
      entidad TEXT NOT NULL,
      id_registro TEXT NOT NULL,
      payload TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'aprobado',
      intentos INTEGER NOT NULL DEFAULT 0,
      proximo_intento TEXT,
      created_at TEXT
    );

    CREATE TABLE cadencia (
      id_cadencia INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      descripcion TEXT,
      activa INTEGER NOT NULL DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE paso_cadencia (
      id_paso INTEGER PRIMARY KEY AUTOINCREMENT,
      id_cadencia INTEGER NOT NULL,
      orden INTEGER NOT NULL,
      dia_offset INTEGER NOT NULL,
      canal TEXT NOT NULL,
      objetivo TEXT,
      es_manual INTEGER NOT NULL DEFAULT 0,
      proveedor_step_id TEXT,
      created_at TEXT
    );

    CREATE TABLE version_paso (
      id_version INTEGER PRIMARY KEY AUTOINCREMENT,
      id_paso INTEGER NOT NULL,
      nombre TEXT,
      asunto TEXT,
      cuerpo TEXT,
      es_default INTEGER NOT NULL DEFAULT 0,
      activa INTEGER NOT NULL DEFAULT 1,
      peso INTEGER NOT NULL DEFAULT 1,
      firma_apollo INTEGER NOT NULL DEFAULT 0,
      variables TEXT,
      proveedor_template_id TEXT,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE segmento (
      id_segmento INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      definicion TEXT NOT NULL,
      descripcion_natural TEXT,
      id_organizacion INTEGER NOT NULL DEFAULT 1,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE TABLE segmento_exclusion (
      id_exclusion INTEGER PRIMARY KEY AUTOINCREMENT,
      id_segmento INTEGER NOT NULL,
      id_empresa TEXT NOT NULL,
      created_at TEXT,
      UNIQUE(id_segmento, id_empresa)
    );

    CREATE TABLE campana (
      id_campana INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      id_cadencia INTEGER NOT NULL,
      id_segmento INTEGER NOT NULL,
      estado TEXT NOT NULL DEFAULT 'borrador',
      modo TEXT NOT NULL DEFAULT 'prioritaria',
      regla_faltante TEXT NOT NULL DEFAULT 'cola',
      intake_diario INTEGER,
      ritmo_ingreso TEXT NOT NULL DEFAULT 'diario',
      tope_toques_dia INTEGER,
      fecha_inicio TEXT,
      owner TEXT,
      id_organizacion INTEGER NOT NULL DEFAULT 1,
      proveedor_campana_id TEXT,
      created_at TEXT,
      updated_at TEXT,
      aprobada_envio_gmail INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE inscripcion (
      id_inscripcion INTEGER PRIMARY KEY AUTOINCREMENT,
      id_campana INTEGER NOT NULL,
      id_empresa TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'activa',
      paso_actual INTEGER,
      fecha_inscripcion TEXT,
      fecha_fin TEXT,
      motivo_fin TEXT,
      origen_fin TEXT,
      created_at TEXT,
      updated_at TEXT
    );

    CREATE UNIQUE INDEX ux_inscripcion_activa
      ON inscripcion(id_empresa) WHERE estado = 'activa';

    CREATE TABLE destinatario (
      id_destinatario INTEGER PRIMARY KEY AUTOINCREMENT,
      id_inscripcion INTEGER NOT NULL,
      id_contacto INTEGER NOT NULL,
      estado TEXT NOT NULL DEFAULT 'activo',
      created_at TEXT
    );

    CREATE TABLE paso_inscripcion (
      id_paso_inscripcion INTEGER PRIMARY KEY AUTOINCREMENT,
      id_destinatario INTEGER NOT NULL,
      id_paso INTEGER NOT NULL,
      id_version INTEGER NOT NULL,
      id_toque INTEGER,
      canal TEXT NOT NULL,
      proveedor TEXT,
      proveedor_mensaje_id TEXT,
      -- Migracion 0020: el hilo de Gmail del envio, por donde el poll de tracking lee las
      -- respuestas. Misma clase de desincronizacion que ya avisa la cabecera de este archivo.
      proveedor_hilo_id TEXT,
      estado TEXT NOT NULL DEFAULT 'pendiente',
      fecha_programada TEXT,
      fecha_enviada TEXT,
      cuerpo_final TEXT,
      aprobado_en TEXT,
      aprobado_por TEXT,
      intentos INTEGER NOT NULL DEFAULT 0,
      proximo_intento TEXT,
      created_at TEXT
    );

    CREATE UNIQUE INDEX ux_paso_inscripcion_destinatario_paso
      ON paso_inscripcion(id_destinatario, id_paso);

    CREATE TABLE evento_tracking (
      id_evento INTEGER PRIMARY KEY AUTOINCREMENT,
      id_paso_inscripcion INTEGER NOT NULL,
      tipo TEXT NOT NULL,
      canal TEXT NOT NULL,
      proveedor_evento_id TEXT NOT NULL,
      detalle TEXT,
      fecha_evento TEXT,
      created_at TEXT
    );

    CREATE UNIQUE INDEX ux_evento_tracking_proveedor_evento_id
      ON evento_tracking(proveedor_evento_id);

    CREATE INDEX ix_evento_tracking_paso_inscripcion
      ON evento_tracking(id_paso_inscripcion);

    CREATE INDEX ix_evento_tracking_fecha_evento
      ON evento_tracking(fecha_evento);

    CREATE TABLE notificacion_respuesta (
      id_notificacion INTEGER PRIMARY KEY AUTOINCREMENT,
      id_inscripcion INTEGER NOT NULL,
      id_empresa TEXT NOT NULL,
      canal TEXT NOT NULL,
      detectada_en TEXT NOT NULL,
      vista_en TEXT,
      created_at TEXT
    );

    CREATE TABLE organizacion (
      id_organizacion INTEGER PRIMARY KEY AUTOINCREMENT,
      nombre TEXT NOT NULL,
      created_at TEXT
    );

    CREATE TABLE organizacion_miembro (
      id_miembro INTEGER PRIMARY KEY AUTOINCREMENT,
      id_organizacion INTEGER NOT NULL,
      owner_canonico TEXT NOT NULL,
      nombre_display TEXT NOT NULL,
      id_user TEXT,
      created_at TEXT
    );

    CREATE UNIQUE INDEX ux_organizacion_miembro_id_user
      ON organizacion_miembro(id_user) WHERE id_user IS NOT NULL;

    CREATE TABLE preferencia_usuario (
      id_user TEXT PRIMARY KEY,
      color_avatar TEXT,
      vista_inicio TEXT,
      cargo TEXT,
      telefono TEXT,
      updated_at TEXT
    );

    CREATE TABLE panel_tablero (
      id_user TEXT PRIMARY KEY,
      layout TEXT,
      updated_at TEXT
    );

    CREATE TABLE mensaje_whatsapp (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mensaje_id TEXT NOT NULL UNIQUE,
      referencia_proveedor TEXT,
      telefono TEXT,
      texto TEXT,
      id_contacto INTEGER,
      fecha TEXT,
      created_at TEXT,
      direccion TEXT NOT NULL DEFAULT 'entrante',
      es_apertura INTEGER NOT NULL DEFAULT 0,
      remote_jid TEXT,
      tipo TEXT,
      es_grupo INTEGER NOT NULL DEFAULT 0,
      participante TEXT,
      push_name TEXT,
      metadatos TEXT,
      texto_original TEXT,
      editado_en TEXT,
      eliminado_en TEXT
    );

    CREATE TABLE lid_telefono (
      lid TEXT PRIMARY KEY NOT NULL,
      telefono TEXT NOT NULL,
      fuente TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE whatsapp_descarte (
      id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
      fecha TEXT NOT NULL,
      referencia_proveedor TEXT,
      evento TEXT,
      mensaje_id TEXT,
      motivo TEXT NOT NULL,
      error TEXT
    );

    CREATE TABLE linea_whatsapp (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      numero TEXT NOT NULL,
      tipo TEXT NOT NULL,
      id_usuario TEXT,
      referencia_proveedor TEXT,
      estado TEXT NOT NULL DEFAULT 'calentando',
      techo_diario INTEGER NOT NULL DEFAULT 25,
      fecha_creacion TEXT
    );

    -- Migracion 0034: historial del estado de cliente.
    CREATE TABLE empresa_estado_cliente_historial (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      id_empresa TEXT NOT NULL,
      estado_anterior TEXT,
      estado_nuevo TEXT NOT NULL CHECK (estado_nuevo IN ('cliente_activo','cliente_sin_operar','churn','no_cliente')),
      fecha TEXT NOT NULL,
      fuente TEXT NOT NULL,
      nota TEXT,
      quien TEXT NOT NULL,
      registrado_en TEXT NOT NULL,
      id_organizacion INTEGER NOT NULL
    );

    CREATE TABLE empresa_estado_historial (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      id_empresa TEXT NOT NULL,
      estado_anterior TEXT,
      estado_nuevo TEXT NOT NULL,
      fecha TEXT NOT NULL,
      -- Migracion 0014: de donde salio la fila (toque | perdida | manual | reconciliacion |
      -- backfill). NULL = no lo dijo, que es lo que tienen las filas anteriores a la columna.
      origen TEXT,
      id_organizacion INTEGER NOT NULL DEFAULT 1
    );

    -- Migracion 0014: foto diaria de la etapa de cada empresa. De comparar dos fotos
    -- consecutivas salen las transiciones del tramo que se mueve a mano en Notion.
    CREATE TABLE empresa_estado_snapshot (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      id_empresa TEXT NOT NULL,
      estado TEXT,
      fecha_snapshot TEXT NOT NULL,
      id_organizacion INTEGER NOT NULL,
      created_at TEXT
    );

    CREATE UNIQUE INDEX idx_snapshot_empresa_fecha
      ON empresa_estado_snapshot (id_empresa, fecha_snapshot, id_organizacion);

    CREATE INDEX idx_snapshot_fecha
      ON empresa_estado_snapshot (fecha_snapshot, id_organizacion);

    -- Migracion 0013: cada vez que un seguimiento programado no se ejecuto y se corrio a
    -- otra fecha. Append-only.
    CREATE TABLE seguimiento_aplazado (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      id_empresa TEXT NOT NULL,
      fecha_incumplida TEXT NOT NULL,
      fecha_nueva TEXT NOT NULL,
      -- motivo acotado a MOTIVOS_APLAZO, enforzado por Zod y no por un CHECK: se replica el
      -- DDL de la migracion tal cual, sin agregarle restricciones que la base real no tiene.
      motivo TEXT,
      nota TEXT,
      aplazado_por TEXT,
      id_organizacion INTEGER NOT NULL,
      created_at TEXT
    );

    -- Migracion 0016, SIN APLICAR en produccion al 2026-07-26: el plan del dia. Copiado del
    -- DDL propuesto en drizzle/manual/0016_toque_planeado.sql, columna por columna. Sin columna
    -- de estado a proposito: si se ejecuto se deriva del enlace id_toque o, cuando no lo hay,
    -- del cruce por (id_empresa, fecha_dia).
    CREATE TABLE toque_planeado (
      id_toque_planeado INTEGER PRIMARY KEY AUTOINCREMENT,
      id_empresa TEXT NOT NULL,
      fecha_dia TEXT NOT NULL,
      canal TEXT,
      -- tipo acotado a TIPOS_PLAN, origen a ORIGENES_PLAN y motivo_no_ejecutado a
      -- MOTIVOS_APLAZO, enforzados por Zod y no por un CHECK: mismo criterio que motivo en
      -- seguimiento_aplazado.
      tipo TEXT NOT NULL,
      origen TEXT NOT NULL,
      id_paso_inscripcion INTEGER,
      id_planeado_origen INTEGER,
      id_toque INTEGER,
      motivo_no_ejecutado TEXT,
      nota TEXT,
      id_seguimiento_aplazado INTEGER,
      planeado_por TEXT,
      id_organizacion INTEGER NOT NULL,
      created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
    );

    -- COALESCE(canal,'') porque en SQLite dos NULL no chocan en un UNIQUE: sin eso, "tocar a X
    -- el martes, canal sin decidir" entraria dos veces.
    CREATE UNIQUE INDEX ux_toque_planeado_dia_empresa_canal
      ON toque_planeado (fecha_dia, id_empresa, COALESCE(canal, ''));
    CREATE INDEX idx_toque_planeado_dia ON toque_planeado (fecha_dia, id_organizacion);
    CREATE INDEX idx_toque_planeado_empresa ON toque_planeado (id_empresa, fecha_dia);
    -- Parcial: la cola de lo que todavia no tiene enlace explicito, sobre la que corre el cierre.
    CREATE INDEX idx_toque_planeado_sin_toque ON toque_planeado (fecha_dia) WHERE id_toque IS NULL;
    -- El primer indice de la tabla toque. La 0016 lo crea porque el cruce del cierre del dia va
    -- exactamente por este par y hasta hoy la tabla no tenia ninguno.
    CREATE INDEX idx_toque_empresa_dia ON toque (id_empresa, fecha_dia);

    CREATE TABLE empresa_clasificacion (
      id_empresa TEXT PRIMARY KEY REFERENCES empresa(id_empresa) ON DELETE CASCADE,
      es_carrier INTEGER NOT NULL DEFAULT 0,
      es_corporativo_grande INTEGER NOT NULL DEFAULT 0,
      es_utility_no_isp INTEGER NOT NULL DEFAULT 0,
      es_extranjero INTEGER NOT NULL DEFAULT 0,
      es_no_isp_confirmado INTEGER NOT NULL DEFAULT 0,
      alianza_sae_plus INTEGER NOT NULL DEFAULT 0,
      motivo TEXT,
      fuente TEXT,
      actualizado_en TEXT NOT NULL DEFAULT (datetime('now')),
      actualizado_por TEXT
    );

    -- Migracion 0027: estado por canal, una fila por (id_empresa, canal). estado sin CHECK a
    -- proposito (mismo criterio que canal/resultado en toque): el dominio lo enforza Zod en
    -- app/db/canal-estado.ts, no un CHECK que no se puede ampliar despues sin recrear la tabla.
    CREATE TABLE canal_estado (
      id_canal_estado INTEGER PRIMARY KEY AUTOINCREMENT,
      id_empresa TEXT NOT NULL,
      canal TEXT NOT NULL,
      estado TEXT NOT NULL,
      nota TEXT,
      fuente TEXT NOT NULL,
      quien TEXT NOT NULL,
      fecha TEXT NOT NULL,
      id_organizacion INTEGER NOT NULL,
      created_at TEXT
    );

    CREATE UNIQUE INDEX ux_canal_estado_empresa_canal_org
      ON canal_estado (id_empresa, canal, id_organizacion);

    CREATE VIEW empresa_categoria AS
        SELECT e.id_empresa, e.nombre_oficial,
            CASE
                WHEN c.alianza_sae_plus      = 1 THEN 'sae_plus'
                WHEN c.es_corporativo_grande = 1 THEN 'telco_grande'
                WHEN c.es_carrier            = 1 THEN 'carrier'
                WHEN c.es_utility_no_isp     = 1 THEN 'utility'
                WHEN c.es_extranjero         = 1 THEN 'extranjero'
                WHEN c.es_no_isp_confirmado  = 1 THEN 'no_isp'
                ELSE 'isp'
            END AS categoria,
            CASE
                WHEN c.id_empresa IS NULL THEN 1
                WHEN (c.alianza_sae_plus + c.es_corporativo_grande + c.es_carrier
                      + c.es_utility_no_isp + c.es_extranjero + c.es_no_isp_confirmado) = 0 THEN 1
                ELSE 0
            END AS atacable
        FROM empresa e
        LEFT JOIN empresa_clasificacion c ON c.id_empresa = e.id_empresa;
  `);

  sqlite.close();
  return dbPath;
}

// Enciende la compuerta del encolado hacia Notion (2026-07-26) en una DB de prueba ya
// creada. Existe porque el default de produccion es APAGADO: un test que verifique que un
// cambio VIAJA a Notion tiene que decir explicitamente que la compuerta esta abierta, y esa
// linea es la que deja escrito en el test cual de los dos estados se esta probando. Se
// escribe con SQL crudo, sin importar el repository, para que el helper sirva igual en los
// tests que importan el modulo despues de sembrar.
export function encenderEncoladoNotion(dbPath: string) {
  const sqlite = new Database(dbPath);
  sqlite
    .prepare(`INSERT OR REPLACE INTO configuracion_admin (clave, valor, actualizado_por, updated_at) VALUES (?, 'true', 'test', ?)`)
    .run('outbox_notion_encolado', new Date().toISOString());
  sqlite.close();
}

export function borrarDbPrueba(dbPath: string) {
  for (const suffix of ['', '-wal', '-shm']) {
    const p = dbPath + suffix;
    if (fs.existsSync(p)) fs.rmSync(p);
  }
}

// Agrega las tablas de Better Auth que necesita el login OAuth del MCP (Fase 6,
// docs/superpowers/specs/2026-07-23-mcp-oauth-login-design.md) a una DB YA creada por
// crearDbPrueba(). `user` (identidad: owner/admin/verTodoPipeline) + las 3 del plugin `mcp`
// (oauth_application/oauth_access_token/oauth_consent, esta ultima sin usar en los tests de
// hoy pero se crea para que un INSERT futuro no la encuentre faltante) + `verification`
// (better-auth guarda ahi el authorization code de corta duracion; /mcp/token lo consulta
// via internalAdapter.consumeVerificationValue incluso para un code que no existe, asi que
// hace falta la tabla aunque el test no inserte ninguna fila) -- session/account quedan
// afuera porque el login por bearer token no las toca (esas son para el login por cookie de
// /login, ya cubierto por otras pruebas). Mismo criterio de test-helpers.ts arriba: DDL a
// mano, verificado contra app/db/auth-schema.ts, no contra isps.db directo.
export function agregarEsquemaAuthOAuth(dbPath: string) {
  const sqlite = new Database(dbPath);

  sqlite.exec(`
    CREATE TABLE user (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      email_verified INTEGER NOT NULL DEFAULT 0,
      image TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      owner TEXT,
      admin INTEGER DEFAULT 0,
      ver_todo_pipeline INTEGER DEFAULT 0,
      escritura_mcp INTEGER DEFAULT 0
    );

    CREATE TABLE oauth_application (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      icon TEXT,
      metadata TEXT,
      client_id TEXT NOT NULL UNIQUE,
      client_secret TEXT,
      redirect_urls TEXT NOT NULL,
      type TEXT NOT NULL,
      disabled INTEGER DEFAULT 0,
      user_id TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    );

    CREATE TABLE oauth_access_token (
      id TEXT PRIMARY KEY,
      access_token TEXT NOT NULL UNIQUE,
      refresh_token TEXT NOT NULL UNIQUE,
      access_token_expires_at INTEGER NOT NULL,
      refresh_token_expires_at INTEGER NOT NULL,
      client_id TEXT NOT NULL,
      user_id TEXT,
      scopes TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    );

    CREATE TABLE oauth_consent (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      scopes TEXT NOT NULL,
      consent_given INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    );

    CREATE TABLE verification (
      id TEXT PRIMARY KEY,
      identifier TEXT NOT NULL,
      value TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    );
  `);

  sqlite.close();
}
