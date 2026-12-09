import type { CanalEntrega, DestinatarioEnvio, PasoEnvio, EnvioResultado } from '../core/ports/envio';
import type { ConexionLinea, InicioConexion, EstadoLinea } from '../core/ports/conexion';
import type { MensajeEntrante, MensajeSaliente } from '../core/llego-respuesta';
import { leerCredencialConector } from '../db/repository';

// Base local de Fase 0 (planning/plan-whatsapp-adapter.md, ../whatsapp-osserver/README.md):
// self-hosted, sin default a un dominio publico (a diferencia de Apollo, que es SaaS).
// En VPS (Fase 1) esta variable pasa a apuntar al proxy interno de Docker, nunca a una
// URL publica -- Evolution nunca se expone directo a internet.
const EVOLUTION_API_BASE = process.env.EVOLUTION_API_BASE_URL ?? 'http://localhost:8080';
const TIMEOUT_MS = 10_000; // mismo limite que apollo.ts: un fetch colgado no traba el ciclo del worker

// Credencial GLOBAL (una sola instalacion de Evolution para toda OnePay), mismo patron
// admin-mode que Notion: se guarda una vez en /conectores, no por usuario.
function credencial(): string {
  const key = leerCredencialConector('whatsapp');
  if (!key) throw new Error('No hay credencial de Evolution (whatsapp) configurada');
  return key;
}

// Decision de Sebastian (2026-07-15): antes que una linea sorda, ninguna. Una instancia
// creada sin webhook manda y aparea bien -- se ve verde en /conectores -- pero no recibe
// nada, y la cadencia le sigue escribiendo a quien ya contesto. Eso rompe el requisito
// duro del plan (MESSAGES_UPSERT corta la cadencia) EN SILENCIO, asi que se prefiere
// fallar ruidoso al primer intento antes que dejar la linea muda en produccion.
//
// El token va aparte (no embebido en WHATSAPP_WEBHOOK_URL) para que exista UNA sola copia
// del secreto: con dos, rotarlo en un lado y olvidar el otro deja la ruta respondiendo 401
// y la linea sorda por la puerta de atras. Es opcional porque la ruta solo lo EXIGE si
// esta seteado (dev local procesa sin token); si existe, se manda siempre.
type WebhookCreacion = { url: string; byEvents: boolean; base64: boolean; events: string[] };
function webhookDeCreacion(): WebhookCreacion {
  const url = process.env.WHATSAPP_WEBHOOK_URL;
  if (!url) {
    throw new Error(
      'Falta WHATSAPP_WEBHOOK_URL: sin webhook la linea no recibiria respuestas y la cadencia le seguiria escribiendo a quien ya contesto. No se crea la linea.',
    );
  }
  const token = process.env.WHATSAPP_WEBHOOK_TOKEN;
  return {
    url: token ? `${url}?token=${encodeURIComponent(token)}` : url,
    byEvents: false,
    base64: false,
    // MESSAGES_UPSERT corta la cadencia con la respuesta entrante (el requisito duro).
    // MESSAGES_UPDATE trae el acuse de lectura (status READ) que arma el pill de
    // tracking (parsearAcuseLectura/guardarVistoWhatsapp) -- sin suscribirlo, ese
    // camino esta construido y nunca se ejecuta: Evolution simplemente no lo manda.
    // Medido 2026-07-16: instancia ya conectada mostraba 0 vistos pese a leerlos de verdad.
    events: ['MESSAGES_UPSERT', 'MESSAGES_UPDATE'],
  };
}

// Evolution resuelve la instancia ANTES de validar la apikey: por eso una llave mala
// contra /instance/logout/X vuelve como 404 ("no existe") y no como 401. Guardar el
// status crudo deja que el que llama decida sin tener que hurgar el texto del Error.
export class ErrorEvolution extends Error {
  status: number;
  cuerpo: string;
  path: string;

  constructor(status: number, cuerpo: string, path: string) {
    // Mensaje IDENTICO al de antes: evolution.test.ts y la UI lo leen tal cual.
    super(`Evolution respondio ${status} en ${path}: ${cuerpo}`);
    this.name = 'ErrorEvolution';
    this.status = status;
    this.cuerpo = cuerpo;
    this.path = path;
  }

  // 404 + este texto = Evolution no conoce la instancia. Es informacion definitiva
  // (no una ambiguedad como un timeout): quien llama SI puede corregir la fila.
  get instanciaNoExiste(): boolean {
    return this.status === 404 && /instance does not exist/i.test(this.cuerpo);
  }
}

async function llamarEvolution<T>(path: string, apiKey: string, init: RequestInit = {}): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${EVOLUTION_API_BASE}${path}`, {
      ...init,
      headers: { apikey: apiKey, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
      signal: controller.signal,
    });
  } catch (e) {
    if (e instanceof Error && e.name === 'AbortError') {
      throw new Error(`Evolution no respondio en ${TIMEOUT_MS}ms en ${path}`);
    }
    throw e;
  } finally {
    clearTimeout(timeoutId);
  }
  if (!res.ok) {
    // Forma real verificada en vivo contra Fase 0 (POST /message/sendText con instancia
    // sin conectar): {status, error, response:{message}}. Se cuelga el body crudo en el
    // mensaje para no perder detalle mientras no hay mas variedad de errores capturados.
    const cuerpo = await res.text();
    throw new ErrorEvolution(res.status, cuerpo, path);
  }
  return res.json() as Promise<T>;
}

// Forma real de GET /instance/connect/{instancia}[?number=...], capturada en vivo
// contra Fase 0 (2026-07-09, instancia 'prueba'): {pairingCode, code, base64, count}.
// Sin `?number`, Evolution solo llena `base64` (QR); pairingCode viene null. CON
// `?number=<E164 sin +>`, llena `pairingCode` (string de 8 caracteres) ademas del QR.
//
// El QR quedo INUTIL server-side por el crackdown de WhatsApp de junio 2026
// (Shortcake/passkey): falla desde el primer intento con "no se pueden vincular
// dispositivos" -- no es un bug de Evolution, es WhatsApp bloqueando el flujo no
// oficial de vinculacion por camara. El pairing-code es hoy el UNICO metodo que
// aparea de verdad, por eso iniciarConexion lo pide por defecto (ver mas abajo).
type ConectarRespuesta = { base64?: string; pairingCode?: string | null; count?: number };
type FetchInstanceRespuesta = { name?: string; connectionStatus?: string }[];
// Forma real de POST /instance/create, capturada en vivo contra el Evolution del VPS
// (2026-07-15, instancia temporal creada y borrada para esto): 201 con
// {instance:{instanceName,instanceId,status:'connecting'}, hash, webhook:{}, settings,
// qrcode:{pairingCode,code,base64,count}}. OJO: aca el pairing-code viene ANIDADO en
// `qrcode`, mientras que /instance/connect lo devuelve en la RAIZ -- no son la misma
// forma, y confundirlas devuelve undefined en silencio.
type CrearRespuesta = { qrcode?: { pairingCode?: string | null } };
// Forma de EXITO de POST /message/sendText, CONFIRMADA en vivo (2026-07-09, linea real
// ya conectada por pairing-code): { key: { id }, status: 'PENDING', ... }. key.id es
// el id de mensaje real de WhatsApp (ya no es hipotesis).
type EnviarTextoRespuesta = { key?: { id?: string }; status?: string };

// D5: mapea el connectionStatus crudo de Evolution ('close' | 'connecting' | 'open',
// verificado en vivo via GET /instance/fetchInstances) al vocabulario de dominio.
// 'open' = activa (aparea listo para mandar); todo lo demas que no sea 'connecting'
// se trata como caida -- mas seguro que asumir que un estado desconocido sigue viva.
function mapearEstado(connectionStatus: string | undefined): EstadoLinea {
  if (connectionStatus === 'open') return 'activa';
  if (connectionStatus === 'connecting') return 'calentando';
  return 'caida';
}

// Descubierto en vivo (2026-07-10, prueba multicanal real): a diferencia de Apollo
// (traducirVariablesApollo en apollo.ts traduce [nombre] a {{first_name}}, un
// merge-tag que APOLLO resuelve del lado suyo al mandar), Evolution NO tiene motor
// de plantillas -- el texto que mandamos es EXACTAMENTE lo que le llega a WhatsApp.
// Mismo trio de variables que Apollo, pero sustituidas aca con el valor REAL del
// destinatario (no un merge-tag). Una variable sin dato (null) queda intacta, igual
// que el criterio de Apollo con una variable sin mapear: nunca inventa un vacio.
function sustituirVariablesWhatsapp(texto: string, destinatario: DestinatarioEnvio): string {
  const valores: Record<string, string | null> = {
    nombre: destinatario.nombre,
    empresa: destinatario.empresa,
    cargo: destinatario.cargo,
  };
  return texto.replace(/\[([^[\]]+)\]/g, (match, nombreVariable) => {
    const valor = valores[nombreVariable.trim()];
    return valor ?? match;
  });
}

export function crearEvolutionAdapter(): CanalEntrega & ConexionLinea {
  return {
    async enviarPaso(
      referenciaProveedor: string,
      destinatario: DestinatarioEnvio,
      paso: PasoEnvio,
    ): Promise<EnvioResultado> {
      // telefono nullable (DestinatarioEnvio, D3): WhatsApp es EXCLUSIVAMENTE el
      // proveedor de canal=whatsapp, siempre con telefono real -- si esto truena es un
      // bug de quien enruta (goteo mandando al canal equivocado), no un caso a manejar
      // en silencio.
      if (!destinatario.telefono) throw new Error('Evolution requiere telefono y el destinatario no trae uno');
      const apiKey = credencial();
      // proveedorCampanaId en el resto del puerto es el id de SECUENCIA (Apollo); aca
      // se reusa el mismo parametro posicional para la referenciaProveedor de la LINEA
      // (nombre de instancia) porque es lo que enviarPaso recibe de push.ts -- WhatsApp
      // no tiene concepto de secuencia externa, la linea que manda ocupa ese lugar.
      const data = await llamarEvolution<EnviarTextoRespuesta>(`/message/sendText/${referenciaProveedor}`, apiKey, {
        method: 'POST',
        body: JSON.stringify({ number: destinatario.telefono, text: sustituirVariablesWhatsapp(paso.cuerpo, destinatario), delay: 1200 }),
      });
      const mensajeId = data.key?.id;
      if (!mensajeId) throw new Error(`Evolution no devolvio id de mensaje al enviar por ${referenciaProveedor}`);
      // data.status: 'PENDING' en la forma de exito confirmada en vivo (ver el comentario de
      // EnviarTextoRespuesta). Campo aditivo del puerto (estadoProveedor) -- undefined si algun
      // dia Evolution deja de mandarlo, nunca se inventa un valor.
      return { proveedor: 'evolution', proveedorMensajeId: mensajeId, estadoProveedor: data.status };
    },

    // Pairing-code por DEFAULT (2026-07-09): el QR esta bloqueado server-side (ver
    // comentario de ConectarRespuesta arriba), asi que pedirlo primero solo gastaria un
    // roundtrip para un metodo que ya se sabe que falla. `?number=` es lo que le dice a
    // Evolution que rellene `pairingCode` en la respuesta.
    //
    // La rama de QR queda escrita y accesible (norma extend-only, D-algo del plan: no
    // se borra codigo que funciona), por si WhatsApp reabre el flujo o para debug
    // manual -- ver iniciarConexionPorQr mas abajo, no se llama desde aca.
    // Evolution tiene DOS pasos (crear la instancia, despues aparearla) que el puerto no
    // conoce ni debe conocer: `iniciarConexion` sigue siendo "dame un codigo para aparear
    // esta linea" y el adaptador se encarga del ciclo de vida del proveedor. Meterlo aca
    // (en vez de un metodo `crearLinea` en ConexionLinea) es lo que mantiene el puerto
    // neutral: Meta Cloud API no tiene concepto de "crear instancia", y ahi este paso
    // simplemente no existe.
    //
    // Se PREGUNTA primero (fetchInstances) en vez de tirar connect y crear al ver un 404:
    // asi no se usa una excepcion como control de flujo ni hay que adivinar el status
    // hurgando el texto del Error. Cuesta un GET extra; a cambio, el que lee sabe lo que
    // pasa sin conocer los codigos HTTP de Evolution.
    async iniciarConexion(referenciaProveedor: string, numero: string): Promise<InicioConexion> {
      const apiKey = credencial();
      const instancias = await llamarEvolution<FetchInstanceRespuesta>('/instance/fetchInstances', apiKey);
      const existe = instancias.some((i) => i.name === referenciaProveedor);

      if (!existe) {
        // Se resuelve ANTES del create a proposito: si falta la config, tiene que tronar
        // sin haber creado nada. Al reves dejaria en Evolution justo la instancia sorda
        // que esto existe para evitar.
        const webhook = webhookDeCreacion();
        const creada = await llamarEvolution<CrearRespuesta>('/instance/create', apiKey, {
          method: 'POST',
          body: JSON.stringify({
            instanceName: referenciaProveedor,
            number: numero,
            qrcode: true,
            integration: 'WHATSAPP-BAILEYS',
            webhook,
          }),
        });
        const codigo = creada.qrcode?.pairingCode;
        if (!codigo) throw new Error(`Evolution creo ${referenciaProveedor} pero no devolvio pairing-code`);
        return { tipo: 'codigo', formato: 'pairing', data: codigo };
      }

      const query = new URLSearchParams({ number: numero });
      const data = await llamarEvolution<ConectarRespuesta>(
        `/instance/connect/${referenciaProveedor}?${query}`,
        apiKey,
      );
      if (!data.pairingCode) throw new Error(`Evolution no devolvio pairing-code para ${referenciaProveedor}`);
      return { tipo: 'codigo', formato: 'pairing', data: data.pairingCode };
    },

    async estadoConexion(referenciaProveedor: string): Promise<EstadoLinea> {
      const apiKey = credencial();
      // Verificado en vivo: fetchInstances devuelve TODAS las instancias, no una sola
      // filtrada por nombre -- no hay GET /instance/fetchInstances/{instancia} en esta
      // version. Filtrar aca es mas barato que agregar un adaptador de query aparte.
      const data = await llamarEvolution<FetchInstanceRespuesta>('/instance/fetchInstances', apiKey);
      const instancia = data.find((i) => (i as { name?: string }).name === referenciaProveedor);
      return mapearEstado(instancia?.connectionStatus);
    },

    async desconectar(referenciaProveedor: string): Promise<void> {
      const apiKey = credencial();
      // Ruta documentada de Evolution: DELETE /instance/logout cierra la sesion de
      // WhatsApp sin borrar la instancia (se puede volver a aparear con un
      // pairing-code nuevo via iniciarConexion).
      await llamarEvolution<unknown>(`/instance/logout/${referenciaProveedor}`, apiKey, { method: 'DELETE' });
    },
  };
}

// Rama de QR (norma extend-only: no se borra codigo que funciona, aunque hoy no se
// use). Bloqueada server-side desde el crackdown de WhatsApp de junio 2026 -- falla
// desde el primer intento con "no se pueden vincular dispositivos" en el propio
// telefono, sin importar cuantas veces se regenere el QR. Se deja aparte de
// crearEvolutionAdapter (no forma parte de ConexionLinea) para no competir con
// iniciarConexion como default; sirve para debug manual o si WhatsApp reabre el flujo.
export async function iniciarConexionPorQr(referenciaProveedor: string): Promise<InicioConexion> {
  const apiKey = credencial();
  const data = await llamarEvolution<ConectarRespuesta>(`/instance/connect/${referenciaProveedor}`, apiKey);
  if (!data.base64) throw new Error(`Evolution no devolvio QR para ${referenciaProveedor}`);
  return { tipo: 'codigo', formato: 'qr', data: data.base64 };
}

// ── Entrada: parseo del webhook de Evolution (tarea 5/6, D5) ──────────────────────
// El parseo vive DENTRO del adaptador (no en la ruta): el route solo autentica y delega,
// el core recibe un MensajeEntrante ya limpio y no sabe nada de 'messages.upsert' ni de
// remoteJid. Todo lo de abajo esta modelado contra el payload REAL capturado en vivo en
// Fase 0 (2026-07-09, webhook.site), no inventado.
function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
}
function asString(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

// El texto segun messageType. 'conversation' CONFIRMADO en vivo (payload real Fase 0).
// 'extendedTextMessage.text' (un reply citado o con link preview) es la forma documentada
// de Baileys pero NO capturada en vivo todavia: se soporta para no perder replies reales,
// dejando la marca de que no esta confirmada con dato propio.
function extraerTexto(message: Record<string, unknown> | null): string | null {
  if (!message) return null;
  const conversation = asString(message.conversation);
  if (conversation) return conversation;
  const ext = asRecord(message.extendedTextMessage);
  return ext ? asString(ext.text) : null;
}

// Cuerpo comun de las dos direcciones. Se separo del parser entrante (2026-07-26) al agregar
// el saliente: la unica diferencia real entre los dos es el valor esperado de key.fromMe, y
// duplicar 30 lineas para cambiar un booleano deja dos parsers que se desincronizan en la
// primera forma de payload nueva que aparezca.
//
// fromMeEsperado se compara ESTRICTO contra el booleano, nunca por truthiness: Baileys puede
// no mandar la clave (undefined) y en ese caso no sabemos quien lo mando. Un undefined tratado
// como false habria metido nuestros propios mensajes en la cola de "el ISP contesto", que es
// justo lo que corta cadencias.
function parsearUpsert(payload: unknown, fromMeEsperado: boolean): MensajeEntrante | null {
  const p = asRecord(payload);
  if (!p) return null;
  // Solo mensajes nuevos. El mismo webhook tambien empuja 'messages.update' (acuses
  // DELIVERY_ACK) y 'connection.update' -- se descartan.
  if (p.event !== 'messages.upsert') return null;

  const data = asRecord(p.data);
  const key = data ? asRecord(data.key) : null;
  if (!data || !key) return null;
  if (key.fromMe !== fromMeEsperado) return null;

  const mensajeId = asString(key.id);
  const remoteJid = asString(key.remoteJid);
  if (!mensajeId || !remoteJid) return null;

  const texto = extraerTexto(asRecord(data.message));
  if (!texto) return null; // v1: solo texto (audio/media/sticker se ignoran)

  // remoteJid: '573022482292@s.whatsapp.net' -> solo digitos '573022482292'.
  const telefono = remoteJid.split('@')[0].replace(/\D/g, '');
  if (!telefono) return null;

  // referenciaProveedor = nombre de instancia (p.instance = 'prueba'), lo mismo que
  // guarda linea_whatsapp.referencia_proveedor y usa enviarPaso. instanceId (UUID) NO
  // sirve aca porque no es como identificamos la linea del lado nuestro.
  const referenciaProveedor = asString(p.instance) ?? '';

  // messageTimestamp es unix EN SEGUNDOS (verificado en vivo: 1783648298). Fallback a
  // date_time (ISO) si no viniera.
  const ts = data.messageTimestamp;
  const fecha =
    typeof ts === 'number' ? new Date(ts * 1000).toISOString() : asString(p.date_time) ?? '';

  return { referenciaProveedor, telefono, texto, mensajeId, fecha };
}

// Traduce el body crudo del webhook de Evolution a un evento de dominio, o null si no es
// una respuesta entrante que nos interese (otro evento, algo que mandamos nosotros, o
// un mensaje sin texto). Nunca tira: entrada no confiable, se descarta en silencio.
export function parsearMensajeEntrante(payload: unknown): MensajeEntrante | null {
  // fromMe:false = me lo mandaron. fromMe:true (incluido el self-chat) es el saliente y lo
  // toma parsearMensajeSaliente: sigue sin ser una respuesta entrante y no corta cadencia.
  return parsearUpsert(payload, false);
}

// Lo que SALE por la linea, que Evolution devuelve por el mismo webhook con key.fromMe:true.
// Antes se descartaba y por eso la base tenia respuestas sin la pregunta que las provoco.
//
// Captura TODO lo que sale de esa linea, no solo lo que mando la cadencia: si Sebastian
// escribe desde su telefono, el mensaje pasa por el mismo webhook y queda guardado igual.
// Eso es exactamente lo que se necesita para "que copy hace que la conversacion se mueva",
// porque el copy de apertura de una cuenta chica hoy sale escrito a mano, no por campana.
//
// telefono aca es el del DESTINATARIO (a quien le escribimos), no el del remitente: en un
// upsert con fromMe:true el remoteJid sigue siendo el del otro lado del hilo. Es lo correcto
// para matchear contra el contacto, y es la unica diferencia semantica con el entrante.
export function parsearMensajeSaliente(payload: unknown): MensajeSaliente | null {
  return parsearUpsert(payload, true);
}

export type AcuseLectura = { proveedorMensajeId: string; tipo: 'visto'; referenciaProveedor: string };

// messages.update trae acuses de estado. Solo nos interesa READ (leido); DELIVERY_ACK
// (entregado) se ignora -- el usuario pidio "alguien lo vio", no "llego". Señal no
// confiable a proposito: si la persona desactivo las confirmaciones de lectura, READ
// nunca llega.
//
// data.keyId, PLANO (verificado 2026-07-17 contra el emisor de Evolution v2 y las filas de
// su Postgres). OJO, la trampa que ya mordio una vez: messages.upsert SI trae key.id
// anidado porque es el mensaje crudo de Baileys, pero messages.update lo arma Evolution a
// mano y es plano:
//
//   let l = { messageId, keyId: a.id, remoteJid, fromMe, participant, status, instanceId };
//   this.sendDataWebhook("messages.update", l)
//
// La version anterior leia data.key.id (la forma del hermano) y devolvia null contra TODO
// payload real: el visto estaba muerto en produccion con sus tests en verde, porque los
// tests inventaban la misma forma. Correlaciona con el proveedorMensajeId de enviarPaso.
export function parsearAcuseLectura(payload: unknown): AcuseLectura | null {
  const p = asRecord(payload);
  if (!p || p.event !== 'messages.update') return null;
  const data = asRecord(p.data);
  if (!data) return null;
  if (asString(data.status) !== 'READ') return null;
  const mensajeId = asString(data.keyId);
  if (!mensajeId) return null;
  return { proveedorMensajeId: mensajeId, tipo: 'visto', referenciaProveedor: asString(p.instance) ?? '' };
}

// ── Chat: leer mensajes, leer acuses y archivar (MCP, 2026-12-09) ─────────────────
// Tres llamadas REST de Evolution que el MCP necesitaba y no tenia: archivar_chat_whatsapp
// y estado_mensajes_whatsapp (app/mcp/tools.ts). Todo lo de abajo esta leido contra el
// codigo de la version DESPLEGADA, no contra la documentacion generica: GET / del Evolution
// del VPS responde version "2.3.7" (verificado 2026-12-09), y el codigo es el del tag 2.3.7
// de EvolutionAPI/evolution-api:
//   - POST /chat/findMessages/{instancia}: el override de BaileysStartupService.fetchMessages
//     filtra key.id, key.fromMe y (key.remoteJid OR key.remoteJidAlt), mas messageTimestamp
//     {gte,lte} SOLO si vienen los dos. Ordena por messageTimestamp DESC. `offset` es el
//     TAMANO de pagina (no un salto) y `page` la pagina. Responde
//     {messages:{total,pages,currentPage,records}}, cada record con id (cuid interno), key,
//     messageType, message, messageTimestamp (unix segundos) y MessageUpdate:[{status}].
//     DOS TRAMPAS del filtro que este codigo esquiva a proposito:
//       1. key.fromMe se aplica por truthiness: fromMe:false NO filtra nada. Lo entrante se
//          separa aca, en memoria, nunca se le pide a Evolution.
//       2. el OR de remoteJid/remoteJidAlt mete un {} por cada lado que no venga, y un {} en
//          un OR de Prisma matchea TODO. Por eso cuando se filtra por chat se mandan SIEMPRE
//          los dos lados, aunque sean el mismo jid.
//   - POST /chat/findStatusMessage/{instancia}: devuelve las filas crudas de MessageUpdate
//     (id cuid, keyId, remoteJid, fromMe, status). MessageUpdate NO tiene columna de fecha
//     (prisma/postgresql-schema.prisma, y verificado en vivo el 2026-07-28 en la rama
//     feat/mcp-estado-entrega-whatsapp). La hora sale del propio id: Prisma genera cuid v1,
//     que lleva los milisegundos de creacion en base36 en los caracteres 1 a 8. Ver
//     fechaDeCuid.
//   - POST /chat/archiveChat/{instancia}: body {lastMessage:{key:{id,remoteJid,fromMe},
//     messageTimestamp}, archive} o {chat, archive} (archiveChatSchema). Llama a
//     client.chatModify({archive, lastMessages:[lastMessage]}, jid) y responde 201
//     {chatId, archived:true}. OJO: `archived` es la constante true AUNQUE archive sea false
//     (whatsapp.baileys.service.ts, archiveChat) -- no dice en que estado quedo el chat. Y
//     Evolution no guarda el estado archivado en ningun lado (el modelo Chat no tiene esa
//     columna), asi que no existe una relectura posterior: lo unico verificable es que
//     WhatsApp acepto el chatModify para ESE chatId con ESE ultimo mensaje.
//     Se manda lastMessage explicito y no {chat}: con {chat}, Evolution busca el ultimo
//     mensaje con `where: {key: {remoteJid}}` sobre una columna JSON, que no es el filtro de
//     path que usa el resto de su codigo, y no hay forma de saber desde aca que mensaje uso.

export type ClaveMensajeEvolution = {
  id: string;
  remoteJid: string;
  remoteJidAlt: string | null;
  fromMe: boolean;
};

export type MensajeEvolution = {
  idInterno: string;
  key: ClaveMensajeEvolution;
  messageTimestamp: number;
  messageType: string | null;
  texto: string | null;
};

export type AcuseEvolution = {
  idInterno: string;
  status: string;
  // Derivada del cuid de la fila (fechaDeCuid): cuando Evolution REGISTRO el acuse, no un
  // campo que WhatsApp mande. null si el id no tiene forma de cuid v1.
  registradoEn: string | null;
};

// cuid v1: 'c' + timestamp en ms en base36 (8 caracteres) + contador + huella + azar.
// Verificado contra un par real (Message.id 'cms50if2r1qgmqr4x912xb6ne' con messageTimestamp
// 1785264705): 'ms50if2r' en base36 = 1785264705747 ms, el mismo segundo.
export function fechaDeCuid(id: string): string | null {
  if (!/^c[0-9a-z]{24}$/.test(id)) return null;
  const ms = parseInt(id.slice(1, 9), 36);
  // Ventana de cordura: entre 2020 y 2100. Fuera de ahi no es un cuid v1 de verdad.
  if (!Number.isFinite(ms) || ms < 1_577_836_800_000 || ms > 4_102_444_800_000) return null;
  return new Date(ms).toISOString();
}

type FindMessagesRespuesta = {
  messages?: { total?: number; pages?: number; currentPage?: number; records?: unknown[] };
};

function mapearMensaje(r: unknown): MensajeEvolution | null {
  const rec = asRecord(r);
  const key = rec ? asRecord(rec.key) : null;
  if (!rec || !key) return null;
  const id = asString(key.id);
  const remoteJid = asString(key.remoteJid);
  const idInterno = asString(rec.id);
  const ts = rec.messageTimestamp;
  if (!id || !remoteJid || !idInterno || typeof ts !== 'number' || typeof key.fromMe !== 'boolean') return null;
  return {
    idInterno,
    key: { id, remoteJid, remoteJidAlt: asString(key.remoteJidAlt), fromMe: key.fromMe },
    messageTimestamp: ts,
    messageType: asString(rec.messageType),
    texto: extraerTexto(asRecord(rec.message)),
  };
}

export type FiltroMensajesEvolution = {
  id?: string;
  // Filtra por chat: matchea key.remoteJid O key.remoteJidAlt contra CUALQUIERA de estos
  // dos (ver trampa 2 arriba). Pasar el telefono@s.whatsapp.net y, si se conoce, el @lid.
  jids?: [string, string];
  soloSalientes?: boolean;
  desde?: string; // ISO
  hasta?: string; // ISO
};

export async function buscarMensajesEvolution(
  instancia: string,
  filtro: FiltroMensajesEvolution,
  opts: { porPagina?: number; maxPaginas?: number } = {},
): Promise<{ mensajes: MensajeEvolution[]; truncado: boolean }> {
  const apiKey = credencial();
  const porPagina = opts.porPagina ?? 50;
  const maxPaginas = opts.maxPaginas ?? 10;
  const key: Record<string, unknown> = {};
  if (filtro.id) key.id = filtro.id;
  if (filtro.soloSalientes) key.fromMe = true;
  if (filtro.jids) {
    key.remoteJid = filtro.jids[0];
    key.remoteJidAlt = filtro.jids[1];
  }
  const where: Record<string, unknown> = { key };
  if (filtro.desde || filtro.hasta) {
    if (!filtro.desde || !filtro.hasta) throw new Error('buscarMensajesEvolution: el rango de fechas necesita desde Y hasta (Evolution ignora uno solo)');
    where.messageTimestamp = { gte: filtro.desde, lte: filtro.hasta };
  }

  const mensajes: MensajeEvolution[] = [];
  let pagina = 1;
  let paginas = 1;
  do {
    const data = await llamarEvolution<FindMessagesRespuesta>(`/chat/findMessages/${instancia}`, apiKey, {
      method: 'POST',
      body: JSON.stringify({ where, offset: porPagina, page: pagina }),
    });
    paginas = data.messages?.pages ?? 1;
    for (const r of data.messages?.records ?? []) {
      const m = mapearMensaje(r);
      if (m) mensajes.push(m);
    }
    pagina += 1;
  } while (pagina <= paginas && pagina <= maxPaginas);

  return { mensajes, truncado: paginas > maxPaginas };
}

export async function acusesMensajeEvolution(instancia: string, proveedorMensajeId: string): Promise<AcuseEvolution[]> {
  const apiKey = credencial();
  const data = await llamarEvolution<unknown[]>(`/chat/findStatusMessage/${instancia}`, apiKey, {
    method: 'POST',
    body: JSON.stringify({ where: { id: proveedorMensajeId }, offset: 100, page: 1 }),
  });
  const acuses: AcuseEvolution[] = [];
  for (const r of Array.isArray(data) ? data : []) {
    const rec = asRecord(r);
    const idInterno = rec ? asString(rec.id) : null;
    const status = rec ? asString(rec.status) : null;
    if (!idInterno || !status) continue;
    acuses.push({ idInterno, status, registradoEn: fechaDeCuid(idInterno) });
  }
  return acuses;
}

type ArchivarRespuesta = { chatId?: string; archived?: boolean };

export async function archivarChatEvolution(
  instancia: string,
  ultimo: MensajeEvolution,
  archivar: boolean,
): Promise<{ chatId: string; respuestaCruda: ArchivarRespuesta }> {
  const apiKey = credencial();
  const data = await llamarEvolution<ArchivarRespuesta>(`/chat/archiveChat/${instancia}`, apiKey, {
    method: 'POST',
    body: JSON.stringify({
      lastMessage: {
        key: { id: ultimo.key.id, remoteJid: ultimo.key.remoteJid, fromMe: ultimo.key.fromMe },
        messageTimestamp: ultimo.messageTimestamp,
      },
      archive: archivar,
    }),
  });
  if (!data.chatId) throw new Error(`Evolution no devolvio chatId al archivar por ${instancia}: ${JSON.stringify(data)}`);
  return { chatId: data.chatId, respuestaCruda: data };
}
