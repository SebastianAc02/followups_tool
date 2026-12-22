// Tarea 6 (plan-whatsapp-adapter.md): una respuesta entrante de WhatsApp corta la
// cadencia de ese contacto. Mismo estilo que tracking.ts/push.ts: logica PURA, deps
// inyectadas, el core no importa Evolution ni Apollo (los toca por el puerto TrackingPoll).
//
// Diferencia clave con pollTracking (leer antes de tocar): alla el evento 'respondio'
// viene de Apollo mismo, que ya sabe que el contacto respondio -> basta pausar la
// inscripcion local. Aca el reply llega por WhatsApp, INVISIBLE para Apollo: pausar lo
// local frena nuestro motor, pero Apollo sigue mandando su secuencia de correo por su
// cuenta. Por eso este caso de uso SI empuja envio.sacarDestinatario(...) -- es la
// decision B (corte directo, 2026-07-09): cortar tambien la secuencia en Apollo.
import type { TrackingPoll } from './ports/envio';
import type { OrigenFin } from './reinscripcion';

// Evento de dominio que cruza del adaptador (parsea el payload de Evolution) al core.
// El core no sabe nada de 'messages.upsert' ni de remoteJid: recibe esto ya limpio.
// Campos comunes de captura total (2026-12-21). Opcionales a proposito: los llena el parser
// de Evolution siempre, pero los tests del core y cualquier caller viejo siguen compilando
// sin ellos.
export type DatosCaptura = {
  remoteJid?: string; // JID crudo del hilo: '...@s.whatsapp.net' | '...@lid' | '...@g.us'
  lid?: string | null; // el '@lid' del hilo, si lo es (aunque el telefono ya se haya resuelto)
  tipo?: string; // messageType de Baileys: 'conversation', 'audioMessage', ...
  esGrupo?: boolean;
  participante?: string | null; // remitente real dentro de un grupo
  pushName?: string | null;
  metadatos?: Record<string, unknown> | null; // caption, mimetype, segundos, nombre de archivo...
  // false en reacciones, protocolo de WhatsApp y claves de cifrado: se guardan pero NO cuentan
  // como "el ISP contesto" ni cortan cadencias.
  esContenido?: boolean;
  // De donde salio el telefono de un @lid: 'remoteJidAlt' | 'senderPn' | null si no se pudo.
  fuenteTelefono?: string | null;
};

// Evento de dominio que cruza del adaptador (parsea el payload de Evolution) al core.
// El core no sabe nada de 'messages.upsert' ni de remoteJid: recibe esto ya limpio.
export type MensajeEntrante = DatosCaptura & {
  referenciaProveedor: string; // instancia/linea por la que entro (data.instance)
  // solo digitos. null cuando es un grupo o un @lid que no se pudo traducir a telefono.
  telefono: string | null;
  texto: string | null; // el cuerpo o caption; null en audio/sticker/etc.
  mensajeId: string; // key.id de Evolution -- correlator de idempotencia
  fecha: string; // ISO
};

// Lo que SALE por la linea (2026-07-26). Mismos campos que el entrante y a proposito NO es
// un alias: `telefono` significa lo contrario (el destinatario, no el remitente) y un alias
// dejaria esa inversion sin decir en ninguna parte. La direccion no es un campo de este tipo
// porque el tipo YA es la direccion: quien recibe un MensajeSaliente no tiene que chequear
// nada para saber quien lo escribio.
export type MensajeSaliente = DatosCaptura & {
  referenciaProveedor: string; // instancia/linea por la que salio
  telefono: string | null; // solo digitos, del DESTINATARIO. null en grupos y @lid sin traducir
  texto: string | null; // el cuerpo del mensaje, tal cual salio
  mensajeId: string; // key.id de Evolution -- correlator de idempotencia
  fecha: string; // ISO
};

// Contacto matcheado + su empresa/organizacion. idOrganizacion se arrastra para poder
// registrar el toque (toque.id_organizacion es NOT NULL e inmutable).
export type ContactoMatch = {
  idContacto: number;
  idEmpresa: string;
  idOrganizacion: number;
};

// Una inscripcion activa de la empresa (lo que hay que cortar). proveedorCampanaId y
// email pueden ser null: campana sin secuencia Apollo, o contacto sin email -> en ese
// caso solo se corta lo local (no hay a quien sacar de Apollo).
export type InscripcionActiva = {
  idInscripcion: number;
  proveedorCampanaId: string | null;
  email: string | null;
};

export type RespuestaEntranteDeps = {
  // Idempotencia + auditoria en una: inserta la fila en mensaje_whatsapp (mensaje_id es
  // UNIQUE). Devuelve 'duplicado' si el webhook reintenta el mismo mensaje -- molde
  // guardarEventoTracking. Recibe el match para guardar a que contacto matcheo (o null).
  registrarEntrante: (mensaje: MensajeEntrante, match: ContactoMatch | null) => 'insertado' | 'duplicado';
  // Match por ULTIMOS 10 DIGITOS (decision A, 2026-07-09). null si el numero no
  // corresponde a ningun contacto conocido (numero desconocido que escribio).
  matchearContacto: (telefono: string | null) => ContactoMatch | null;
  // Inscripciones activas de la empresa. Puede haber mas de una (aunque el indice
  // ux_inscripcion_activa deja una activa por empresa, se modela lista por robustez).
  inscripcionesActivas: (idEmpresa: string) => InscripcionActiva[];
  // origen: ver reinscripcion.ts. Aca siempre 'respuesta' -- este caso de uso ES el de
  // "el ISP contesto", y una cadencia cortada asi no vuelve sola desde la llamada.
  pausarInscripcion: (idInscripcion: number, motivo: string, origen: OrigenFin) => void;
  // Deja el toque entrante en el historial de la empresa, fuente 'whatsapp_entrante'
  // (decision C: es un hecho ocurrido, se persiste directo, no pasa por borrador).
  registrarToqueEntrante: (match: ContactoMatch, texto: string, fecha: string) => void;
  // Aviso de respuesta (V6.1): mismo dep que core/tracking.ts, se llama SIEMPRE junto
  // a pausarInscripcion, nunca por separado. Canal fijo 'whatsapp' -- este caso de uso
  // ES el de WhatsApp, a diferencia de tracking.ts donde el canal viene del evento.
  registrarRespuestaDetectada: (idInscripcion: number, idEmpresa: string, canal: string) => void;
};

export function normalizarTelefono(t: string): string {
  return t.replace(/\D/g, '');
}

// Match por ULTIMOS 10 DIGITOS (decision A, 2026-07-09): el celular de Colombia tiene 10
// digitos y WhatsApp manda 57+10; comparar los ultimos 10 absorbe +, 57 y separadores de
// cualquiera de los dos lados. Guarda: si el numero normalizado tiene menos de 10 digitos
// no matcheamos (muy corto para confiar). Colision (dos contactos con el mismo sufijo de
// 10): devuelve el primero -- caso de borde aceptable en v1, se afina con dato real.
export function resolverPorUltimos10(
  candidatos: (ContactoMatch & { telefono: string | null })[],
  telefono: string | null,
): ContactoMatch | null {
  if (!telefono) return null;
  const objetivo = normalizarTelefono(telefono).slice(-10);
  if (objetivo.length < 10) return null;
  for (const c of candidatos) {
    if (!c.telefono) continue;
    if (normalizarTelefono(c.telefono).slice(-10) === objetivo) {
      return { idContacto: c.idContacto, idEmpresa: c.idEmpresa, idOrganizacion: c.idOrganizacion };
    }
  }
  return null;
}

export async function procesarRespuestaEntrante(
  deps: RespuestaEntranteDeps,
  envio: TrackingPoll,
  mensaje: MensajeEntrante,
): Promise<void> {
  const match = deps.matchearContacto(mensaje.telefono);

  // Idempotencia primero, ANTES de cualquier efecto: si el webhook reintento el
  // mismo mensaje (mensaje_id repetido), 'duplicado' corta aca y ningun efecto de
  // abajo se re-ejecuta -- mismo criterio que guardarEventoTracking en tracking.ts.
  const resultado = deps.registrarEntrante(mensaje, match);
  if (resultado === 'duplicado') return;

  // Sin match: solo queda el registro de auditoria de arriba. No hay empresa a la
  // que pertenezca una cadencia que cortar, ni contacto para el toque.
  if (!match) return;

  // Captura total (2026-12-21): ahora se guardan reacciones, mensajes de protocolo y claves de
  // cifrado. Ninguno es "el ISP contesto": no cortan cadencia ni dejan toque.
  if (mensaje.esContenido === false) return;

  const activas = deps.inscripcionesActivas(match.idEmpresa);
  for (const activa of activas) {
    // Corte local siempre, incondicional: es lo minimo que garantiza que el motor
    // deja de mandar el siguiente paso, sin depender de que Apollo responda.
    deps.pausarInscripcion(activa.idInscripcion, 'respuesta detectada (whatsapp)', 'respuesta');
    deps.registrarRespuestaDetectada(activa.idInscripcion, match.idEmpresa, 'whatsapp');

    if (activa.proveedorCampanaId && activa.email) {
      try {
        await envio.sacarDestinatario(activa.proveedorCampanaId, activa.email);
      } catch {
        // Apollo caido/errando no debe frenar el corte de las demas inscripciones
        // de la empresa (aislamiento, mismo criterio que el worker por-tarea): lo
        // local ya quedo pausado, que Apollo siga mandando un paso mas es un riesgo
        // menor que dejar sin cortar al resto por un solo fallo de red.
      }
    }
  }

  // Un audio o una imagen sin caption igual es una respuesta: el toque lleva el tipo.
  deps.registrarToqueEntrante(match, mensaje.texto ?? `[${mensaje.tipo ?? 'mensaje'}]`, mensaje.fecha);
}
