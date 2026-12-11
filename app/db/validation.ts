import { z } from 'zod';
import { ESTADOS_NOTION } from '../core/reconciliacion/mapeoEstados';
import { CARGO_CATEGORIAS } from '../core/reconciliacion/clasificarCargo';

// Regla de dominio (no de UI): las 4 salidas cerradas de un toque, y razonPerdida es
// obligatoria cuando resultado = 'contesto_no'. Vive junto al Repository porque es la
// fuente de verdad que CUALQUIER caller (server action, ingest worker de Fase 3,
// EnvioAdapter de Fase 5) debe cumplir. Un solo export reusable, no se duplica en otro lado.

export const CANALES = ['llamada', 'whatsapp', 'correo'] as const;
export type Canal = (typeof CANALES)[number];

// Canal de un TOQUE, que es un superset del canal de una CADENCIA (2026-07-25). La reunion es
// un toque real -- 115 de los 285 toques de produccion ya tienen canal='reunion', metidos por
// el importador de Notion -- pero NO es un canal de cadencia: un paso programado no puede ser
// "reunion" (no hay proveedor que la mande, no se puede encolar ni gotear). Por eso son dos
// listas y no una:
//   CANALES       -> lo que un paso de cadencia puede pedir (pasoParseadoSchema, readiness de
//                    campanas, CANALES_AUTOMATICOS).
//   CANALES_TOQUE -> lo que un toque puede registrar (registrarToqueSchema, marcarPerdida, MCP).
// Meter 'reunion' en CANALES habria abierto un canal de campana que nadie puede ejecutar.
export const CANALES_TOQUE = [...CANALES, 'reunion'] as const;
export type CanalToque = (typeof CANALES_TOQUE)[number];

// Canales con proveedor automatico HOY (sesion 2026-07-09, registro por canal en
// app/adapters/registro-envio.ts). Vive aca -- no en el adaptador -- porque el
// Repository (capa de datos) necesita esta lista para validar/filtrar sin depender de
// un adaptador concreto (romperia la direccion de dependencia: adaptadores dependen del
// Repository, nunca al reves). registro-envio.ts la reusa como fuente unica de verdad;
// un test cruzado (registro-envio.test.ts) verifica que las dos listas no se desincronicen.
export const CANALES_AUTOMATICOS: readonly Canal[] = ['correo', 'whatsapp'];

// Regla de dominio (sesion 2026-07-09): un paso solo puede ser automatico (es_manual=
// false) si su canal tiene proveedor registrado. Sin esto, un paso de whatsapp/llamada
// marcado automatico por error terminaria intentando mandarse por el proveedor de
// correo (el bug real que se encontro en las campanas 2/3/4 antes de esta regla).
// Vive en validation.ts (no en el Repository) para que agregarPasoCadencia y
// actualizarPasoCadencia la compartan sin duplicar el mensaje de error.
export function validarCanalAutomatico(canal: Canal, esManual: boolean): void {
  if (!esManual && !CANALES_AUTOMATICOS.includes(canal)) {
    throw new Error(
      `El canal "${canal}" todavía no tiene proveedor automático; este paso tiene que quedar manual (revisión en /cola).`,
    );
  }
}

// La taxonomia de lo que puede pasar en un toque (2026-07-25). Los CINCO primeros son los
// originales y NO se renombran ni se borran: 285 filas de produccion ya escribieron esos
// valores, y renombrar un enum de texto en SQLite significa reescribir filas historicas.
// Los 15 de abajo son los que faltaban para cubrir la taxonomia real del negocio (la outcome
// library del brain, ventas/frameworks/outcome-library.md): antes todo colapsaba a "contesto /
// no contesto / agendo", asi que "contesto la recepcionista y no paso al gerente" y "el gerente
// dijo que no" quedaban escritos igual.
//
// Mapeo viejo -> nuevo (el viejo sigue siendo valido; el nuevo es el que dice mas):
//   no_contesto                 = no-contesto de la library. Se queda tal cual, no se duplica.
//   contesto_reunion            -> gerente_interesado_agenda (o reactivacion_reinteres si la
//                                  cuenta venia de on_hold). Los tres agendan.
//   contesto_sigue_seguimiento  -> gerente_interesado_sin_agenda (interes sin fecha) o
//                                  reprogramar ("llamame mas tarde"), que no son lo mismo.
//   contesto_no                 -> no_interesado (dijo que no) o perdido (no va) o ghosting
//                                  (dejo de responder). Antes los tres eran "contesto_no".
//   no_llego                    = no-show de una reunion agendada. No esta en la library
//                                  porque la library describe toques, no ausencias.
// Nada obliga a migrar los toques viejos: los cinco valores siguen escribiendose.
export const RESULTADOS = [
  'contesto_reunion',
  'contesto_sigue_seguimiento',
  'contesto_no',
  'no_contesto',
  // No-show de una reunion ya agendada (2026-07-14): distinto a las 4 salidas de arriba,
  // que son intentos de CONTACTO. Esta es el desenlace de algo que ya estaba en el
  // calendario. A proposito NO entra a RESULTADOS_CONTESTO -- no hubo conversacion, nada
  // que buscar en Granola ni que calificar.
  'no_llego',
  // Contacto y conexion: donde se cae la mayoria de los intentos y donde el enum viejo no
  // distinguia nada. Un PBX que no pasa y un PBX que pasa al gerente llevan a acciones
  // opuestas (dejar de llamar vs llamar ya), y los dos eran 'no_contesto'.
  'pbx_sin_decisor',
  'pbx_paso_gerente',
  'reprogramar',
  // Interes y reunion.
  'gerente_interesado_agenda',
  'gerente_interesado_sin_agenda',
  'reactivacion_reinteres',
  'no_interesado',
  // Reunion: como salio la reunion que SI se dio. Con no_llego arriba, estos cuatro son los
  // que permiten el no-show rate (no_llego / reuniones que estaban agendadas).
  'reunion_fria',
  'reunion_buena',
  'se_presento',
  // Cierre.
  'objecion_precio',
  'push_cierre',
  'pago',
  // Perdida.
  'ghosting',
  'perdido',
] as const;
export type Resultado = (typeof RESULTADOS)[number];

// Labels legibles (voz-onepay: sin emojis, sin em dash, directo). Un solo export reusable:
// CaptureForm.tsx (botones) y page.tsx (historial de toques) lo comparten para no duplicar el
// mapeo de texto en dos lugares. Tambien es lo que renderToquesHechos manda a Notion, asi que
// aca no entra ni una palabra de la maquinaria interna.
export const RESULTADO_LABELS: Record<Resultado, string> = {
  contesto_reunion: 'Reunión agendada',
  contesto_sigue_seguimiento: 'Sigue en follow-up',
  contesto_no: 'No sigue',
  no_contesto: 'No contestó',
  no_llego: 'No llegó a la reunión',
  pbx_sin_decisor: 'PBX, no pasó al que decide',
  pbx_paso_gerente: 'PBX pasó al gerente',
  reprogramar: 'Pidió que lo llamaran después',
  gerente_interesado_agenda: 'Interesado y agenda',
  gerente_interesado_sin_agenda: 'Interesado, sin agendar',
  reactivacion_reinteres: 'Se re-interesa',
  no_interesado: 'No interesado',
  reunion_fria: 'Reunión fría',
  reunion_buena: 'Reunión buena',
  se_presento: 'Se presentó',
  objecion_precio: 'Objeción de precio',
  push_cierre: 'Push de cierre',
  pago: 'Pagó',
  ghosting: 'Ghosting',
  perdido: 'Perdido',
};

// Los resultados que AGENDAN una reunion. Se lista aparte porque es lo que dispara la
// transicion de embudo a reunion_agendada (core/transicion-estado.ts): antes esa regla estaba
// escrita contra el literal 'contesto_reunion' y los dos valores nuevos que significan lo mismo
// habrian dejado la cuenta quieta.
export const RESULTADOS_AGENDA: readonly Resultado[] = [
  'contesto_reunion',
  'gerente_interesado_agenda',
  'reactivacion_reinteres',
];

// Los resultados que cierran la cuenta en negativo. Son los que EXIGEN razonPerdida: sin esto,
// 'perdido' y 'no_interesado' entrarian sin razon mientras 'contesto_no' sigue pidiendola, que
// es el hueco por donde razon_perdida se quedo con 1 fila llena sobre 285 toques.
export const RESULTADOS_PERDIDA: readonly Resultado[] = ['contesto_no', 'no_interesado', 'perdido'];

// Los cinco que ofrece el formulario web, que son los cinco originales. La taxonomia completa
// (20 valores) es para el registro por MCP, donde el resultado se elige leyendo la lista y no
// apretando un boton: veinte botones en una pantalla de captura no se leen, se ignoran. El
// formulario sigue escribiendo valores del mismo enum, solo que un subconjunto.
export const RESULTADOS_CAPTURA_WEB: readonly Resultado[] = [
  'contesto_reunion',
  'contesto_sigue_seguimiento',
  'contesto_no',
  'no_contesto',
  'no_llego',
];

// Los resultados de una reunion que SI ocurrio. Con 'no_llego' son el par que responde el
// no-show rate; se listan para no tener que repetir la lista en cada consumidor.
export const RESULTADOS_REUNION_OCURRIDA: readonly Resultado[] = ['reunion_fria', 'reunion_buena', 'se_presento'];

// Por que no se hizo un seguimiento programado (2026-07-25, tabla seguimiento_aplazado).
// Cerrado en cuatro valores a proposito: en texto libre "no me dio el dia" y "se me
// atraveso la U" son la misma causa escrita de dos formas, y con eso no se puede contar
// nada. El detalle en prosa va aparte, en `nota`, y no reemplaza al motivo.
//
// Los cuatro cortan por causa, no por sintoma, porque cada uno lleva a una accion distinta:
//   plan_irreal     - el numero de seguimientos planeados para el dia no era alcanzable.
//                     Se arregla planeando menos, no trabajando mas.
//   dia_atravesado  - el dia se atraveso (imprevisto, universidad, reunion que se alargo).
//                     Capacidad que existia y otra cosa se la comio.
//   tiempo_no_usado - hubo tiempo disponible y no se uso. Ni el plan ni el dia tienen la
//                     culpa; es el unico de los cuatro que habla de ejecucion.
//   cuenta_evitada  - esa cuenta en particular se esta evitando (la incomoda, la que
//                     siempre queda de ultima). Se ve al repetirse sobre la MISMA cuenta.
//
// NULL no es un quinto valor: significa "no lo dijo". Nunca se infiere el motivo desde la
// fecha, el owner ni la cuenta.
export const MOTIVOS_APLAZO = ['plan_irreal', 'dia_atravesado', 'tiempo_no_usado', 'cuenta_evitada'] as const;
export type MotivoAplazo = (typeof MOTIVOS_APLAZO)[number];

// V3.4: variantes de "hubo conversacion real", disparan la busqueda en Granola.
// no_contesto nunca la dispara (nunca hubo con quien hablar, nada que buscar). Tampoco los
// tres de PBX/reprogramar (hubo alguien al otro lado, pero no una conversacion comercial que
// valga la pena buscar grabada) ni ghosting (justamente, no hubo).
export const RESULTADOS_CONTESTO: readonly Resultado[] = [
  'contesto_reunion',
  'contesto_sigue_seguimiento',
  'contesto_no',
  'gerente_interesado_agenda',
  'gerente_interesado_sin_agenda',
  'reactivacion_reinteres',
  'no_interesado',
  'reunion_fria',
  'reunion_buena',
  'se_presento',
  'objecion_precio',
  'push_cierre',
  'pago',
  'perdido',
];

// Por que se pierde o se parquea una cuenta (2026-07-25). Los siete valores que el negocio ya
// usa, dictados por el operador y escritos tal cual en el pipeline. Cerrado por la misma razon
// que MOTIVOS_APLAZO: en texto libre "muy caro" y "el costo fijo le pesa" son la misma causa
// escrita de dos formas, y con eso no se puede contar nada. El detalle en prosa va aparte, en
// razonPerdidaNota, y no reemplaza al valor.
//
// Evidencia de que hacia falta: sobre 285 toques de produccion hay UNA sola razon_perdida
// escrita, y es prosa ("Tamano insuficiente, el ISP es muy pequeno para el pricing actual"),
// que en esta lista es no_califica_icp con su nota. Esa fila NO se toca.
//
// Ghosting no esta aca a proposito, aunque el pipeline lo tenga como opcion: es un RESULTADO
// del toque ('ghosting'), no una causa de perdida. Quien se pierde por ghosting deja las dos
// cosas escritas, el resultado y la razon real si se conoce.
export const RAZONES_PERDIDA = [
  'precio',
  'ya_tiene_pasarela',
  'no_toma_decisiones',
  'timing_malo',
  'no_califica_icp',
  'sin_presupuesto',
  'disputa_interna',
] as const;
export type RazonPerdida = (typeof RAZONES_PERDIDA)[number];

// Como se escribe cada razon donde la lee alguien de afuera. Es lo que viaja al outbox de
// Notion en vez del slug: el slug es la llave para contar, la etiqueta es lo que el pipeline
// muestra.
export const RAZON_PERDIDA_LABELS: Record<RazonPerdida, string> = {
  precio: 'Precio',
  ya_tiene_pasarela: 'Ya tiene pasarela',
  no_toma_decisiones: 'No toma decisiones',
  timing_malo: 'Timing malo',
  no_califica_icp: 'No califica ICP',
  sin_presupuesto: 'Sin presupuesto',
  disputa_interna: 'Disputa interna',
};

// La objecion VIVA, el mismo bloqueo antes de que mate el deal.
//
// OJO, ESTA LISTA ES UNA INFERENCIA, NO DICTADO DEL OPERADOR. Vocabulario inferido de
// ventas/frameworks/embudo.md el 2026-07-25, pendiente de que el operador dicte el suyo. Los
// siete primeros son la lista de razones de perdida que el si dicto, reusada aca bajo la
// hipotesis de que es el mismo bloqueo en dos momentos distintos (vivo mientras se maneja,
// terminal cuando se pierde) -- compartir la llave es lo que permitiria preguntar cuantas
// objeciones de precio se manejaron y cuantas terminaron en perdida por precio. duda_adopcion es
// el octavo y sale del embudo del brain, que distingue dos sabores de la objecion de precio
// ("ROI" vs "duda de adopcion") porque se manejan distinto.
//
// El doc de objeciones del brain (producto/onepay/objeciones.md) esta en estado "pendiente" y
// dice explicito "no inventar contenido", asi que esto no se presenta como suyo. Cuando el
// dicte la lista real, esta se reemplaza y el comentario se borra. Que quien lo lea en tres
// meses sepa que no salio de el.
//
// Cerrada en ESCRITURA, abierta a crecer: agregar un valor es una linea aca. Si la objecion no
// cabe en ninguna, se deja en null y se escribe objecionNota -- igual que el motivo de un
// aplazo. Nunca bloquea el registro del toque, que es lo que hace tolerable que la lista sea
// una hipotesis: lo que no encaje queda en prosa y no se pierde.
// empaquetado y riesgo_percibido los dicto el operador el 2026-07-26, y a diferencia del resto
// de esta lista NO son inferencia. Los dos caian en `precio` y la respuesta comercial a cada
// uno es distinta, que es lo unico que justifica separar un valor de otro:
//   empaquetado      - el plan que SI acepta no soporta lo que necesita. Caso real: acepta
//                      Essential, y con Essential no hay integracion. No esta discutiendo
//                      cuanto cuesta, esta diciendo que lo que cabe en su plan no le sirve.
//                      Se responde moviendo el plan o el alcance, no bajando el precio.
//   riesgo_percibido - no es precio ni producto: es miedo a que no funcione, o a que la gente
//                      no lo adopte. Se responde con prueba (piloto, referencia, garantia),
//                      y un descuento sobre un miedo no lo mueve.
export const OBJECIONES = [...RAZONES_PERDIDA, 'duda_adopcion', 'empaquetado', 'riesgo_percibido'] as const;
export type Objecion = (typeof OBJECIONES)[number];

// La ACCION del cliente en el toque, en escala ORDINAL de compromiso (dictado del operador,
// 2026-07-26). El orden ES el dato, no un detalle de presentacion: por eso hay un nivel
// numerico y no solo una lista de etiquetas.
//
// Para que sirve: la secuencia de niveles de una cuenta, ordenada por fecha, es su buyer
// journey. Y el nivel donde se estancan las cuentas perdidas es donde se frena el embudo. Eso
// solo se puede leer si la escala puede SUBIR Y BAJAR: una cuenta que llego a negocia y volvio
// a concede_atencion retrocedio, y ese retroceso es la senal. Una lista de etiquetas sin orden
// no puede decir eso.
//
// NULL cuando no se dijo, JAMAS inferido. No hay default y no se deduce del resultado del
// toque: "no contesto" hace pensar en sin_cliente, pero el que sabe que paso es quien estuvo en
// la llamada. Un ordinal inventado corrompe justo la medicion para la que existe.
export const ACCIONES_CLIENTE = [
  'sin_cliente',
  'concede_atencion',
  'revela_informacion',
  'invierte_tiempo',
  'evaluacion_interna',
  'negocia',
  'se_compromete',
] as const;
export type AccionCliente = (typeof ACCIONES_CLIENTE)[number];

// El nivel numerico de cada accion. Se guarda el slug en la columna (misma convencion que
// razon_perdida y objecion: el slug es la llave legible) y el orden se resuelve por este mapa,
// que es la unica fuente del numero. Derivarlo de indexOf sobre ACCIONES_CLIENTE tambien
// funcionaria, pero dejaria el nivel atado al orden de escritura del array: reordenarlo por
// error cambiaria la escala en silencio.
export const NIVEL_ACCION_CLIENTE: Record<AccionCliente, number> = {
  sin_cliente: 0, // no contesta, numero malo, gatekeeper bloquea
  concede_atencion: 1, // contesta. "llamame en media hora" cae aca: pospone sin cerrar
  revela_informacion: 2, // cuenta su CRM, sus usuarios, su dolor
  invierte_tiempo: 3, // acepta fecha, se conecta, trae a alguien
  evaluacion_interna: 4, // pide propuesta, la lleva al contador o a los socios
  negocia: 5, // objeta con numero, pide otro plan. negociar es senal de compra
  se_compromete: 6, // "el jueves te confirmo", firma, paga
};

// QUE CLASE de toque fue, en el vocabulario de la secuencia comercial (propuesta de tandas,
// 2026-08-04). Eje distinto de `canal`, y por eso columna distinta: canal es POR DONDE se toco
// (llamada, whatsapp, correo, reunion), tipo es A QUE fue. Un WhatsApp empujando la firma es
// canal whatsapp y tipo cierre, y sin las dos columnas no hay forma de preguntar cuantos cierres
// se trabajaron por WhatsApp.
//
// POR QUE NO SE DERIVA DE LA ETAPA, que es como se venia contando. La etapa de la cuenta la
// MUEVE el toque mismo (estadoDestinoPorToque, unas lineas mas abajo en el write path): la
// llamada fria que consigue la reunion deja la cuenta en reunion_agendada, asi que leer la etapa
// despues del hecho cuenta esa llamada como toque de reunion. El mix medido el 2026-08-04 (18
// cierre, 21 reunion, 41 seguimiento, 15 reactivacion, 1 frio) esta contaminado exactamente por
// ahi, y no tiene arreglo hacia atras: la etapa de origen no quedo guardada en el toque.
//
// NULL cuando no se dijo, jamas inferido, mismo criterio que accion_cliente. Se decidio opcional
// y no obligatorio (operador, 2026-08-04) porque los cuatro caminos de escritura de la web
// (app/actions.ts, app/llamada/[id]/actions.ts) no tienen a quien preguntarle el tipo, y un
// obligatorio ahi se paga inventando el valor. El silencio se mide en vez de taparse: el mix de
// `actividad` devuelve los sin tipo en su propia llave.
export const TIPOS_TOQUE = ['frio', 'reactivacion', 'seguimiento', 'reunion', 'cierre'] as const;
export type TipoToque = (typeof TIPOS_TOQUE)[number];

// DE QUIEN es la cuenta, cuando no es nuestra (propuesta de tandas, 2026-08-04). Hasta hoy esto
// se infería de crm_software, que solo se llena despues del primer toque: o sea que la cuenta que
// nunca se ha tocado, que es justo la que se va a llamar, no tenia como decirlo.
//
// LOS DOS ULTIMOS VALORES NO SON LO MISMO Y AHI ESTA TODO EL PUNTO:
//   ninguno_verificado - alguien miro y esta cuenta no es de ningun aliado. ES un dato.
//   sin_verificar      - nadie miro. NO es un dato, es la falta de uno.
//
// El 4-ago Fiesta Telecomunicaciones y Tunortetv pasaron el filtro de aliados porque su campo
// estaba vacio y el vacio se leyo como "no es aliado". Las dos son de SAE Plus, la lista de
// llamadas salio mal y hubo que rehacerla entera. Colapsar los dos silencios en uno es
// literalmente el error, no una simplificacion de el.
//
// Una columna vacia en la base significa SIEMPRE sin_verificar, y la lectura lo dice con
// advertencia (clasificarAliado en repository.ts) en vez de dejar que quien lea saque la
// conclusion facil. Una cuenta sin verificar SALE en la lista, marcada; no se esconde ni se
// aprueba.
export const ALIADOS = ['sae_plus', 'ultimo_kilometro', 'integrapay', 'ninguno_verificado', 'sin_verificar'] as const;
export type Aliado = (typeof ALIADOS)[number];

// Los tres que sacan una cuenta de la lista. ninguno_verificado y sin_verificar NO estan aca, y
// por razones opuestas: el primero porque ya se verifico que la cuenta es propia, el segundo
// porque nadie sabe y una cuenta que nadie miro no se descarta a ciegas.
export const ALIADOS_CONFIRMADOS: readonly Aliado[] = ['sae_plus', 'ultimo_kilometro', 'integrapay'];

// POR QUE una cuenta no entra a la lista, cuando la razon no es que se haya perdido
// (propuesta de tandas, 2026-08-04). Columna aparte de razon_perdida a proposito: una cuenta
// puede rechazar sin estar perdida, y "ya es cliente" o "congelada hasta octubre" sacan la cuenta
// de la lista de hoy sin que el deal se haya caido. Contarlas como perdidas ensuciaria el embudo.
//
// Los seis salen de los descartes reales del 2026-08-04, que hasta ese dia vivian en la memoria
// del operador o en prosa dentro del proximo paso:
//   dijo_que_no            - lo dijo y quedo escrito en texto libre. Hay que leerlo frase por frase
//   congelada              - vuelve en una fecha. La UNICA que exige fechaRetorno
//   ya_es_cliente          - Servinet Redes y Sistemas Zomac, que produccion mostraba en on hold
//   no_avanzo_tras_reunion - Simect Group: tuvo reunion y no avanzo
//   otro_dueno             - el proximo paso decia "FUP Felipe" y el owner de la ficha decia otra cosa
//   no_califica            - por tamano o por fit, verificado
//
// ESTA LISTA ES DERIVADA, NO DICTADA. La propuesta pide el campo estructurado y no enumera sus
// valores; estos seis se sacaron de los descartes que costaron las cuatro correcciones de esa
// sesion. Es TEXT sin CHECK, asi que corregir la lista es una linea de Zod y ninguna migracion.
export const MOTIVOS_DESCARTE = [
  'dijo_que_no',
  'congelada',
  'ya_es_cliente',
  'no_avanzo_tras_reunion',
  'otro_dueno',
  'no_califica',
] as const;
export type MotivoDescarte = (typeof MOTIVOS_DESCARTE)[number];

// El unico motivo con reloj. Los demas no vencen: "ya es cliente" no deja de ser cierto el mes
// que viene. Que solo este venza es lo que permite exigirle fecha solo a el.
export const MOTIVO_DESCARTE_CON_RETORNO: MotivoDescarte = 'congelada';

// DE DONDE SALIO LA CUENTA (2026-08-05). La columna empresa.fuente_lead existe desde el 24-jul y
// nunca tuvo camino de escritura: verificado, ningun codigo la llenaba, asi que las 1.956 filas
// estan vacias. Es el mismo patron de las tres columnas de transcript, que vivieron meses en la
// tabla sin que nada las escribiera.
//
// Los cuatro salen del comentario que dejo la migracion que creo la columna: "de donde salio el
// lead: inbound, outbound, evento, referido. Es el corte que mas se va a pedir y hoy no existe a
// nivel empresa".
//
// NO HAY UN VALOR PARA "NO SE". El NULL de la columna es ese estado, y se lee como "nadie lo
// registro", jamas como outbound. Es tentador asumir outbound porque casi toda la prospeccion es
// fria, y ese atajo corrompe justo la medicion para la que existe la columna: el costo de una
// reunion partido por origen deja de servir si el grupo grande esta lleno de supuestos.
export const FUENTES_LEAD = ['inbound', 'outbound', 'evento', 'referido'] as const;
export type FuenteLead = (typeof FUENTES_LEAD)[number];

// La relacion de la cuenta con OnePay DESPUES de la venta (vista de customer success, 2026-12-11).
// Eje distinto de la etapa del embudo: estado_notion dice donde esta el deal, esto dice si la
// empresa opera como cliente. Hasta hoy la unica accion cercana era marcar_perdida, que deja a un
// cliente que se fue contado como deal perdido y lo devuelve al embudo de prospeccion.
//   - cliente_activo: opera con OnePay.
//   - cliente_sin_operar: firmo y nunca opero (cero pagos procesados).
//   - churn: ya fue cliente y se fue. No se vuelve a atacar por ahora.
//   - no_cliente: el default de toda la base.
export const ESTADOS_CLIENTE = ['cliente_activo', 'cliente_sin_operar', 'churn', 'no_cliente'] as const;
export type EstadoCliente = (typeof ESTADOS_CLIENTE)[number];
// Los que cuentan como cartera: los que lee la accion `clientes` por default.
export const ESTADOS_CARTERA: readonly EstadoCliente[] = ['cliente_activo', 'cliente_sin_operar', 'churn'];

// Que papel cumple una persona del lado de un cliente. Una persona puede tener mas de uno (el
// gerente que ademas maneja OnePay), por eso la columna guarda un CONJUNTO y no un valor: se
// escribe en orden canonico separado por coma, y el CHECK de la migracion 0034 acepta solo las
// siete combinaciones de este orden.
export const ROLES_CLIENTE = ['gerente', 'maneja_onepay', 'equipo'] as const;
export type RolCliente = (typeof ROLES_CLIENTE)[number];

// Si el correo de un contacto sirve (2026-12-11). NULL = nadie lo verifico, que NO es valido.
// rebote_hard saca al contacto de todo envio de correo (campanas, cadencias, correo directo);
// rebote_soft es una advertencia y no bloquea.
export const ESTADOS_EMAIL = ['valido', 'rebote_hard', 'rebote_soft'] as const;
export type EstadoEmail = (typeof ESTADOS_EMAIL)[number];

export const ADVERTENCIA_SIN_VERIFICAR =
  'nadie verifico si esta cuenta es de un aliado: entra a la lista MARCADA, no como limpia';

// Quien ejecuta un toque cuando el caller no lo dice (decision del operador, 2026-07-25).
// Revierte la regla anterior ("NULL = no atribuido, nunca se asume"): en la practica dejo 71 de
// 71 toques del ultimo mes sin ejecutor, o sea el 100% del dato perdido por proteger un caso
// que casi no pasa. El campo sigue existiendo y se sigue mandando explicito cuando ejecuta otra
// persona (Felipe Castro, Camilo Fonseca); el default solo cubre el silencio.
export const EJECUTOR_POR_DEFECTO = 'Sebastian Acosta Molina';

// De donde salio una fila de empresa_estado_historial (2026-07-25). Los cinco cortan por
// QUIEN la escribio, que es lo que decide si cuenta para el ciclo de venta:
//   toque          - la gradua un toque real (registrarToque). Es movimiento comercial.
//   perdida        - la baja a on_hold de marcarPerdida. Tambien es real.
//   manual         - alguien movio la etapa a proposito, una cuenta a la vez (mover_estado).
//   snapshot       - la derivo comparar la foto de hoy contra la de ayer (empresa_estado_
//                    snapshot). Es OBSERVADA, no inferida: la cuenta estaba en cierre en la
//                    foto del lunes y en firma_pago en la del martes, asi que el cambio pasó el
//                    martes. Resolucion de un dia. Es el unico camino que fecha bien el tramo
//                    que se mueve a mano en Notion (cierre -> pago).
//   reconciliacion - la base se alineo a lo que Notion YA decia. La fecha es la de la CORRIDA
//                    del barrido, o sea un limite superior, no el dia del cambio: si el
//                    operador movio la cuenta el martes y el barrido corrio el jueves, la fila
//                    dice jueves. Por eso queda fuera de ORIGENES_FECHA_CONFIABLE y por eso
//                    existe el snapshot.
//   backfill       - corrida de script sobre muchas filas. Ruido puro para el ciclo.
//   fusion         - fusionar_empresas: el destino con NIT adopta la etapa mas avanzada de la
//                    cuenta duplicada que absorbe. La fecha es la de la fusion, no la del cambio
//                    comercial (ese quedo en el historial del origen, que se mueve al destino), asi
//                    que tampoco es fecha confiable.
// NULL = no lo dijo. Las 63 filas anteriores a esta columna quedan asi y no se rellenan.
export const ORIGENES_TRANSICION = [
  'toque',
  'perdida',
  'manual',
  'snapshot',
  'reconciliacion',
  'backfill',
  'fusion',
] as const;
export type OrigenTransicion = (typeof ORIGENES_TRANSICION)[number];

// Los origenes cuya FECHA se puede usar para medir tiempo entre etapas. reconciliacion queda
// fuera: su fecha es la de la corrida del barrido, no la del cambio. backfill tambien.
export const ORIGENES_FECHA_CONFIABLE: readonly OrigenTransicion[] = ['toque', 'perdida', 'manual', 'snapshot'];

// Un dia calendario, y solo eso: 2026-07-27. Sin hora, sin prosa, sin "inicios de junio".
// Se valida el FORMATO y la existencia real del dia (2026-02-31 no pasa).
export const FECHA_DIA_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const fechaDiaSchema = z
  .string()
  .regex(FECHA_DIA_REGEX, 'la fecha tiene que ser un dia ISO YYYY-MM-DD')
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, 'ese dia no existe en el calendario');

// Una fecha de reunion: el dia, con hora opcional. La hora sirve para el calendario; el dia es
// lo que se cuenta. Se acepta 2026-07-27 y 2026-07-27T15:00 (o con segundos y Z).
export const FECHA_REUNION_REGEX = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{3})?)?Z?)?$/;

export const fechaReunionSchema = z
  .string()
  .regex(FECHA_REUNION_REGEX, 'la fecha de la reunion tiene que ser YYYY-MM-DD, con hora opcional YYYY-MM-DDTHH:MM')
  .refine((v) => {
    const dia = v.slice(0, 10);
    const d = new Date(`${dia}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === dia;
  }, 'ese dia no existe en el calendario');

export const kdmSchema = z.object({
  nombre: z.string().min(1),
  // Normaliza "" a undefined ANTES de exigir min(1): la garantía "string vacío = no vino
  // telefono" vive aquí, en el dominio, no en cada caller (server action, ingest worker de
  // Fase 3, EnvioAdapter de Fase 5).
  telefono: z
    .string()
    .trim()
    .transform((v) => (v === '' ? undefined : v))
    .optional(),
});

// V4.2: validacion de dominio de una cadencia parseada, antes de persistirla. El
// parser (app/core/cadencia-parser.ts) solo hace estructura; aqui se cierra la regla:
// canal es una de las 4 salidas conocidas, offsets enteros no negativos, al menos un
// paso. Vive junto al Repository (misma fuente de verdad que registrarToqueSchema),
// no en el core, para que el parser siga puro.
export const pasoParseadoSchema = z.object({
  orden: z.number().int().nonnegative(),
  diaOffset: z.number().int().nonnegative(),
  canal: z.enum(CANALES),
  asunto: z.string().min(1).optional(),
  cuerpo: z.string().min(1).optional(),
  objetivo: z.string().min(1).optional(),
  // esManual (V5.6): paso que espera revision humana antes de contar como enviado
  // (Tier 1). Default false: todo paso que no lo diga explicito es automatico.
  esManual: z.boolean().optional().default(false),
  // Parte 3 campanas: variables/firmaApollo salen del parser ([corchetes]/[[firma]]);
  // default vacio/false para callers que arman el paso a mano (tests, CSV sin copy).
  variables: z.array(z.string()).optional().default([]),
  firmaApollo: z.boolean().optional().default(false),
});

export const cadenciaParseadaSchema = z.object({
  nombre: z.string().min(1),
  descripcion: z.string().min(1).optional(),
  pasos: z.array(pasoParseadoSchema).min(1, 'una cadencia necesita al menos un paso'),
});

export type CadenciaParseadaInput = z.infer<typeof cadenciaParseadaSchema>;

// V4.3: lenguaje de segmentacion sobre la base propia. definicion es JSON con
// condiciones ANDeadas; cada campo es de esta whitelist cerrada (nombres de DOMINIO,
// no de columna: el Repository mapea nombre->columna). Zod rechaza cualquier campo u
// operador fuera de este set ANTES de tocar la DB, asi no hay SQL libre ni inyeccion.
export const CAMPOS_SEGMENTO = [
  'estado', // empresa.estado_notion (on_hold, oportunidad, lead...)
  // OJO: la VISTA empresa_categoria (derivada de empresa_clasificacion), NO la columna
  // plana empresa.categoria. Son dos vocabularios distintos y no se solapan del todo:
  // la vista contesta isp/sae_plus/telco_grande/carrier/utility/extranjero/no_isp y la
  // columna plana isp/utility/otro. 'otro' NO existe de este lado. Ver DOMINIO_SEGMENTO.
  'categoria',
  'estado_comercial',
  'prioridad', // empresa.prioridad_comercial (el "tier", numerico)
  'es_cliente', // 0 / 1
  'ciudad',
  'departamento', // empresa.departamento (la "region" del wall)
  'owner',
  'usuarios', // empresa_usuarios.usuarios_estimados (via LEFT JOIN)
  'rol', // contacto.cargo_categoria: la empresa tiene >=1 contacto con ese rol (EXISTS)
  // Task 15: empresa.notion_page_id. es_null = nunca entro al CRM (lead muerto que la
  // Task 7 ya saca del embudo); no_null = si esta en Notion. Segmentacion, no embudo:
  // aca es donde vive filtrar "cazar leads que nunca entraron al CRM" (causa raiz 1).
  'en_notion',
  // empresa.id_empresa (la PK). Existe para el caso que ningun otro campo cubre: una
  // lista de empresas puntuales que no comparten ninguna columna que las agrupe (ej. las
  // que entraron a un evento por scraping/patron de correo, campana ConmuTV 2026-08-25).
  // Sin esto, apuntar a una lista curada de N empresas exactas no tenia forma de
  // expresarse en un segmento: departamento/ciudad sobregeneralizan y no hay columna
  // "campana"/"evento" en empresa. Texto libre, igual que ciudad/departamento/owner: no
  // tiene DOMINIO_SEGMENTO (un id que no matchea nada SI es cero, no un error) y se
  // excluye de es_null/no_null (ver CAMPOS_SEGMENTO_NULEABLES): es PK NOT NULL, esas dos
  // operaciones siempre contestarian lo mismo (todo o nada) y no dicen nada util; el
  // caller que llega aca ya trae la lista de ids, así que en/no_en es el unico operador
  // con sentido.
  'id_empresa',
] as const;
export type CampoSegmento = (typeof CAMPOS_SEGMENTO)[number];

// Los 7 valores que puede contestar la vista empresa_categoria, que es lo que lee el campo
// 'categoria' de un segmento (COLUMNA_SEGMENTO en repository.ts). Salen del CASE de la vista
// -- no de la columna plana empresa.categoria, que es otra cosa (CATEGORIAS_EMPRESA en
// core/empresa-identidad.ts: isp/utility/otro) y que la app dejo de leer porque solo el 8% de
// las filas se clasifico ahi. Sin clasificacion, la vista contesta 'isp' por el ELSE.
export const CATEGORIAS_VISTA = ['isp', 'sae_plus', 'telco_grande', 'carrier', 'utility', 'extranjero', 'no_isp'] as const;

// Los 6 valores del CHECK de empresa.estado_comercial. Lista en runtime por lo mismo que
// ESTADOS_NOTION: el segmento filtra por este campo y hay que poder validarlo antes de consultar.
export const ESTADOS_COMERCIALES = ['cliente', 'negociacion', 'contactado', 'pausado', 'lead', 'descartado'] as const;

// Dominios CERRADOS de los campos de segmento que leen una columna con CHECK, o una vista
// derivada, o un enum del dominio. Los campos que NO estan aca (ciudad, departamento, owner,
// en_notion) son texto libre y no tienen dominio que imponer.
//
// Existe por el segmento 32 (2026-07-28): se creo por MCP con categoria='otro', devolvio
// "0 empresas" y se leyo como un resultado legitimo. No lo era: 'otro' es un valor real de la
// COLUMNA plana empresa.categoria -- lo que escribe crear_empresa -- y el segmento lee la
// VISTA empresa_categoria, cuyo dominio no tiene 'otro'. Ese filtro no podia matchear NUNCA,
// ni ese dia ni ninguno. Un valor fuera del dominio no es un conjunto vacio, es una consulta
// mal escrita, y la unica forma de que se note es fallar aca en vez de contestar cero.
export const DOMINIO_SEGMENTO: Partial<Record<CampoSegmento, readonly string[]>> = {
  estado: ESTADOS_NOTION,
  categoria: CATEGORIAS_VISTA,
  estado_comercial: ESTADOS_COMERCIALES,
  rol: CARGO_CATEGORIAS,
};

// Los valores de una condicion en/no_en que no pertenecen al dominio de su campo. Devuelve
// vacio para los campos de texto libre (no hay dominio contra el cual medir).
export function valoresFueraDeDominio(campo: CampoSegmento, valores: string[]): string[] {
  const dominio = DOMINIO_SEGMENTO[campo];
  if (!dominio) return [];
  return valores.filter((v) => !dominio.includes(v));
}

// Parte 1 campanas: subset de campos donde un rango numerico tiene sentido.
// rol es string (usa en/no_en) y NO va aqui; personas (cantidad de contactos de la
// empresa, via COUNT) si.
export const CAMPOS_SEGMENTO_NUMERICOS = ['prioridad', 'es_cliente', 'usuarios', 'personas'] as const;
export type CampoSegmentoNumerico = (typeof CAMPOS_SEGMENTO_NUMERICOS)[number];

// rol vive en contacto (1-a-muchos, resuelto via EXISTS en condicionRol): es_null/no_null
// no tiene una semantica de columna ahi, y condicionRol lo rechaza en tiempo de ejecucion.
// Excluirlo aca mueve ese rechazo a Zod (falla explicita en el Copiloto) en vez de reventar
// la query al correr el segmento.
//
// id_empresa tambien se excluye: es la PK, NOT NULL siempre, asi que es_null/no_null
// contestarian "todas" o "ninguna" de forma constante y nunca lo que el caller quiere
// (matchear una lista puntual). No es una trampa de dominio como categoria='otro' -- la
// consulta correria y daria un numero real -- pero es un numero que no informa nada, y
// se rechaza en Zod para que el unico camino sea en/no_en con la lista de ids.
const CAMPOS_SEGMENTO_NULEABLES = CAMPOS_SEGMENTO.filter((c) => c !== 'rol' && c !== 'id_empresa');

const condicionEnSchema = z.object({
  campo: z.enum(CAMPOS_SEGMENTO),
  op: z.enum(['en', 'no_en']),
  valores: z.array(z.string().min(1)).min(1, 'la condicion en/no_en necesita al menos un valor'),
});
const condicionNullSchema = z.object({
  campo: z.enum(CAMPOS_SEGMENTO_NULEABLES),
  op: z.enum(['es_null', 'no_null']),
});

// Parte 1 campanas: operador de rango, solo sobre campos numericos (usuarios,
// prioridad, es_cliente). refine corre DESPUES de que desde/hasta ya son numeros
// validos, mismo patron que el superRefine de registrarToqueSchema mas abajo.
const condicionEntreSchema = z
  .object({
    campo: z.enum(CAMPOS_SEGMENTO_NUMERICOS),
    op: z.literal('entre'),
    desde: z.number(),
    hasta: z.number(),
  })
  .refine((c) => c.desde <= c.hasta, {
    message: "'desde' no puede ser mayor que 'hasta' en una condicion entre",
    path: ['desde'],
  });

// Parte 5 campanas: comparadores abiertos sobre campos numericos. La UI muestra
// "Usuarios > 200.000"; mayor_que/menor_que evitan tener que expresarlo como entre
// con un limite infinito artificial. Estrictos (>/<), no inclusivos: para inclusivo
// ya existe 'entre'.
const condicionComparaSchema = z.object({
  campo: z.enum(CAMPOS_SEGMENTO_NUMERICOS),
  op: z.enum(['mayor_que', 'menor_que']),
  valor: z.number(),
});

const condicionSegmentoSchema = z.union([condicionEnSchema, condicionNullSchema, condicionEntreSchema, condicionComparaSchema]);

// BORRADOR: lo que el Copiloto puede proponer y la UI puede tener en pantalla mientras se
// arma el segmento. Admite cero condiciones a proposito -- vacio es el estado inicial
// (NuevoSegmento.tsx lo llama VACIO) y es la respuesta CORRECTA a una instruccion que no
// mapea a ningun campo ("test" -> condiciones: [], noMapeado: ['test']).
//
// Existe separado por un bug real (2026-07-15): el Copiloto validaba su salida contra el
// schema estricto de abajo, asi que cualquier frase sin criterio de segmentacion moria en
// "El Copiloto propuso un segmento invalido" -- culpando al modelo por acertar. Los dos
// contratos vivian bajo un mismo nombre; separarlos es lo que arregla el bug sin tocar la
// reja. A nivel de TypeScript los dos tipos son IDENTICOS (min(1) no cambia el tipo
// inferido), asi que la separacion es puramente de validacion en runtime.
export const definicionSegmentoBorradorSchema = z.object({
  condiciones: z.array(condicionSegmentoSchema),
  // Ranking + tope: "las 50 mas grandes" = orden por usuarios desc, limite 50. Ambos
  // opcionales; sin ellos el segmento es el conjunto completo que cumple condiciones.
  orden: z.object({ campo: z.enum(CAMPOS_SEGMENTO_NUMERICOS), dir: z.enum(['asc', 'desc']) }).optional(),
  limite: z.number().int().positive().optional(),
});

// ESTRICTO: lo que se puede GUARDAR y EJECUTAR. min(1) es una reja de seguridad, no una
// formalidad: un segmento sin condiciones matchea la base ENTERA, o sea una campana
// masiva a todo el mundo. Todo lo que persiste o inscribe pasa por aca (repository.ts,
// guardarSegmentoAction); el Copiloto no.
//
// El dominio de cada valor se impone aca y NO en el borrador, a proposito y por la misma
// razon que la separacion de arriba: el Copiloto propone mientras el usuario escribe y una
// propuesta a medio armar no tiene por que reventar la pantalla. Lo que no puede pasar es
// que un valor imposible se GUARDE y se EJECUTE contestando "0 empresas" (segmento 32,
// 2026-07-28: categoria='otro', un valor que la vista empresa_categoria no contesta nunca).
export const definicionSegmentoSchema = definicionSegmentoBorradorSchema
  .extend({
    condiciones: z.array(condicionSegmentoSchema).min(1, 'un segmento necesita al menos una condicion'),
  })
  .superRefine((def, ctx) => {
    def.condiciones.forEach((c, i) => {
      if (c.op !== 'en' && c.op !== 'no_en') return;
      const fuera = valoresFueraDeDominio(c.campo, c.valores);
      if (fuera.length === 0) return;
      ctx.addIssue({
        code: 'custom',
        path: ['condiciones', i, 'valores'],
        message:
          `el campo '${c.campo}' no acepta [${fuera.join(', ')}]: sus valores validos son ` +
          `[${DOMINIO_SEGMENTO[c.campo]!.join(', ')}]. Un valor fuera del dominio no matchea cero empresas, ` +
          'no puede matchear ninguna nunca, asi que se rechaza en vez de devolver un conjunto vacio que parece un resultado.',
      });
    });
  });

export type DefinicionSegmento = z.infer<typeof definicionSegmentoSchema>;
export type DefinicionSegmentoBorrador = z.infer<typeof definicionSegmentoBorradorSchema>;

// V4.4: alta de una version A/B colgada de un paso. peso reparte el trafico en el
// motor en seco (0 = version apagada, no recibe). Iterar copy = agregar una version,
// no editar la ya enviada.
export const versionPasoInputSchema = z.object({
  nombre: z.string().min(1),
  asunto: z.string().min(1).optional(),
  cuerpo: z.string().min(1).optional(),
  peso: z.number().int().nonnegative().default(1),
  esDefault: z.boolean().optional(),
});

export type VersionPasoInput = z.infer<typeof versionPasoInputSchema>;

// V4.5: una campana es una cadencia aplicada a un segmento. estado nace 'borrador';
// inscribir la pasa a correr.
export const MODOS_CAMPANA = ['prioritaria', 'batch'] as const;
export type ModoCampana = (typeof MODOS_CAMPANA)[number];

// Parte 5 campanas: que hacer cuando un paso pide un canal que la empresa no
// tiene. Default 'cola': la empresa espera en vez de que se le mande cualquier
// cosa o se le salte un paso sin que nadie lo decida a proposito.
export const REGLAS_FALTANTE = ['reemplazar', 'saltar', 'cola'] as const;
export type ReglaFaltanteInput = (typeof REGLAS_FALTANTE)[number];

// Fase 8 (Lanzar): ritmo del goteo de INGRESO (cuando arranca cada cuenta nueva),
// no del calendario de toques (eso ya lo fija dia_offset en paso_cadencia).
// 'personalizado' se deja abierto para el detalle que arme calcularGoteo (Task 8.2),
// no se cierra aqui a una forma concreta.
export const RITMOS_INGRESO = ['diario', 'dia_si_dia_no', 'personalizado'] as const;
export type RitmoIngresoInput = (typeof RITMOS_INGRESO)[number];

export const campanaInputSchema = z.object({
  nombre: z.string().min(1),
  idCadencia: z.number().int().positive(),
  idSegmento: z.number().int().positive(),
  owner: z.string().min(1).optional(),
  // Parte 4 campanas: prioritaria = revisar/personalizar toque a toque; batch = el
  // copy default sale tal cual al grupo del dia. Default prioritaria: mas segura,
  // batch es un opt-in explicito (para tiers bajos donde no vale la pena personalizar).
  modo: z.enum(MODOS_CAMPANA).optional().default('prioritaria'),
  reglaFaltante: z.enum(REGLAS_FALTANTE).optional().default('cola'),
  // intake_diario: cuantas cuentas nuevas arrancan la cadencia por dia (goteo).
  // undefined = todas el dia 1.
  intakeDiario: z.number().int().positive().optional(),
  ritmoIngreso: z.enum(RITMOS_INGRESO).optional().default('diario'),
  // topeToquesDia: control REAL por campana (Fase 8), editable en el wizard de Lanzar.
  // undefined/null = sin tope.
  topeToquesDia: z.number().int().positive().optional(),
  // fechaInicio: ISO date. undefined = arranca hoy.
  fechaInicio: z.string().min(1).optional(),
});

// z.input (no z.infer/z.output): modo tiene default(), asi que en la salida ya
// parseada queda obligatorio, pero el caller (antes de parsear) no esta obligado
// a mandarlo. Mismo problema que tendria owner si tuviera default.
export type CampanaInput = z.input<typeof campanaInputSchema>;

export const registrarToqueSchema = z
  .object({
    idEmpresa: z.string().min(1),
    canal: z.enum(CANALES_TOQUE),
    resultado: z.enum(RESULTADOS),
    // El DIA del toque. Opcional: sin fecha se usa hoy, que es el caso normal (se registra el
    // mismo dia). Existe para el toque que se dicta al dia siguiente, que antes entraba con la
    // fecha de cuando se escribio y no de cuando paso.
    fecha: fechaDiaSchema.optional(),
    // A QUE fue el toque, en el vocabulario de la secuencia. Opcional de verdad y SIN default:
    // ausente queda NULL, que significa "no se dijo". No se deriva del canal ni de la etapa de
    // la cuenta, que es de donde salia hasta hoy y por donde entra la contaminacion.
    tipoToque: z.enum(TIPOS_TOQUE).optional(),
    duracionSegundos: z.number().int().nonnegative().optional(),
    quePaso: z.string().min(1).optional(),
    proximoFollowUp: z.string().min(1).optional(),
    proximoCanal: z.string().min(1).optional(),
    usuarios: z.number().optional(),
    crm: z.string().min(1).optional(),
    pasarela: z.string().min(1).optional(),
    // Vocabulario cerrado + nota libre, el mismo par que motivo/nota en aplazar_seguimiento.
    // Lo que no cabe en la lista NO se fuerza: se deja la nota y el campo acotado en null.
    razonPerdida: z.enum(RAZONES_PERDIDA).optional(),
    razonPerdidaNota: z.string().min(1).optional(),
    objecion: z.enum(OBJECIONES).optional(),
    objecionNota: z.string().min(1).optional(),
    // Hasta donde se movio el CLIENTE en este toque (escala ordinal, ver ACCIONES_CLIENTE).
    // Opcional de verdad y sin default: ausente queda NULL, que significa "no se dijo". No se
    // deriva de `resultado` -- quien sabe que hizo el cliente es quien estuvo en la llamada.
    accionCliente: z.enum(ACCIONES_CLIENTE).optional(),
    // Puntero a la grabacion, si existe. Las tres columnas ya estaban en la tabla y ningun
    // camino de escritura las llenaba, asi que un toque no podia enlazar su grabacion. Se
    // exponen; el pipeline de audio detras queda aplazado por decision del operador.
    //
    // Dos proveedores distintos y no intercambiables: las REUNIONES se graban en tldv, las
    // LLAMADAS en granola. El proveedor se guarda como DATO (string abierto), no como enum, por
    // la misma regla del repo que ya aplica a canal. Y los tres son OPCIONALES de verdad: una
    // llamada por telefono o por WhatsApp puede no quedar grabada en ninguna parte, y eso no
    // invalida el toque ni bloquea la escritura.
    transcriptProveedor: z.string().min(1).optional(),
    transcriptId: z.string().min(1).optional(),
    transcriptUrl: z.string().min(1).optional(),
    // Las dos fechas de la reunion. Solo tienen sentido con canal 'reunion' o con un resultado
    // que agenda; se enforza abajo.
    reunionFechaPropuesta: fechaReunionSchema.optional(),
    reunionFechaOcurrida: fechaReunionSchema.optional(),
    // Quien hizo la llamada o mando el mensaje. Con default desde el 2026-07-25: sin default,
    // 71 de 71 toques del ultimo mes quedaron sin atribuir. Se sigue mandando explicito cuando
    // ejecuta otra persona.
    ejecutadoPor: z.string().min(1).optional().default(EJECUTOR_POR_DEFECTO),
    // A QUE PERSONA se toco, cuando ya existe en `contacto` (2026-07-26). Antes solo se podia
    // enlazar creando el contacto por `kdm`, asi que quien ya tenia el contacto en la base no
    // tenia como decirlo y toque.id_contacto se quedaba en NULL. Cinco llamadas a la
    // recepcionista y dos al dueno no son el mismo proceso, y sin esta columna se cuentan igual.
    //
    // Se valida contra la base (existe Y pertenece a esa empresa) dentro de la transaccion de
    // registrarToque: aca solo se comprueba que sea un id entero positivo.
    idContacto: z.number().int().positive().optional(),
    kdm: kdmSchema.optional(),
  })
  .superRefine((data, ctx) => {
    invariantesToque(data, ctx);
    // Las dos formas de decir a quien se toco son excluyentes: idContacto apunta a un contacto
    // que YA existe, kdm crea o actualiza uno. Mandar las dos deja sin definir cual gana, y
    // elegir en silencio es lo que produce un enlace equivocado que nadie revisa despues.
    if (data.idContacto != null && data.kdm) {
      ctx.addIssue({
        code: 'custom',
        path: ['idContacto'],
        message: 'manda idContacto (contacto que ya existe) o kdm (contacto a crear), no los dos',
      });
    }
  });

// z.input, no z.infer: ejecutadoPor tiene default(), asi que en la salida ya parseada queda
// obligatorio pero el caller no esta obligado a mandarlo. Mismo caso que CampanaInput.
export type RegistrarToqueInput = z.input<typeof registrarToqueSchema>;
export type RegistrarToqueParsed = z.output<typeof registrarToqueSchema>;

// Las reglas que un toque tiene que cumplir MIRE COMO MIRE, se este creando o corrigiendo
// (2026-07-26). Vivian dentro del superRefine de registrarToqueSchema; se extraen porque
// editarToque tiene que reimponerlas sobre la fila YA MEZCLADA (lo que hay en la base + el
// parche), no sobre el parche suelto: corregir el resultado a 'no_llego' sin mandar la fecha
// propuesta tiene que fallar aunque el parche no la mencione. Copiar las cuatro reglas en el
// segundo camino era garantizar que se desincronizaran.
//
// Los mensajes y los `path` quedan identicos a los que ya devolvia registrarToqueSchema: quien
// los lea no tiene por que enterarse de este refactor.
export type ToqueInvariantes = {
  canal?: string | null;
  resultado?: string | null;
  razonPerdida?: string | null;
  reunionFechaPropuesta?: string | null;
  reunionFechaOcurrida?: string | null;
};

export function invariantesToque(data: ToqueInvariantes, ctx: z.RefinementCtx): void {
  if (data.resultado && RESULTADOS_PERDIDA.includes(data.resultado as Resultado) && !data.razonPerdida) {
    ctx.addIssue({
      code: 'custom',
      path: ['razonPerdida'],
      message: `razonPerdida es obligatoria cuando resultado es '${data.resultado}': uno de ${RAZONES_PERDIDA.join(' | ')}`,
    });
  }
  // Un no-show es el desenlace de una reunion que estaba en el calendario: sin la fecha
  // propuesta no se puede calcular el no-show rate, que es justo para lo que existe el
  // resultado. Se exige en vez de dejarlo pasar a medias.
  if (data.resultado === 'no_llego' && !data.reunionFechaPropuesta) {
    ctx.addIssue({
      code: 'custom',
      path: ['reunionFechaPropuesta'],
      message: "reunionFechaPropuesta es obligatoria cuando resultado es 'no_llego': sin la fecha que se incumplio no hay no-show que contar",
    });
  }
  // Una reunion que ocurrio y un no-show son excluyentes. Dejar las dos escritas produce una
  // fila que dice que la reunion paso y no paso.
  if (data.resultado === 'no_llego' && data.reunionFechaOcurrida) {
    ctx.addIssue({
      code: 'custom',
      path: ['reunionFechaOcurrida'],
      message: "un toque con resultado 'no_llego' no puede tener reunionFechaOcurrida: la reunion no ocurrio",
    });
  }
  if (data.reunionFechaOcurrida && data.canal !== 'reunion') {
    ctx.addIssue({
      code: 'custom',
      path: ['reunionFechaOcurrida'],
      message: "reunionFechaOcurrida solo aplica con canal 'reunion': una llamada no es una reunion",
    });
  }
}

// --- editar_toque (2026-07-26) ---------------------------------------------------------
//
// El parche de un toque YA ESCRITO. Existe porque registrarToque solo crea: tres reuniones con
// duracion conocida (55, 71 y 50 minutos, sacadas de tl;dv) y un texto de procedencia
// incompleto se quedaron sin arreglo esta semana, y la unica salida era un UPDATE a mano contra
// produccion.
//
// Que NO se puede cambiar por aca, a proposito:
//   idEmpresa      - mover un toque de cuenta no es corregir, es reescribir la historia de dos
//                    cuentas a la vez. Si el toque quedo en la empresa equivocada, se registra
//                    en la correcta y el otro se corrige con quePaso diciendo que fue un error.
//   fuente         - dice de donde nacio la fila (cockpit, notion_toques, whatsapp_entrante).
//                    Es procedencia, no contenido.
//   idOrganizacion - la fija la sesion, nunca el cliente.
//
// null vs ausente: ausente = no se toca, null = se borra. Es la unica forma de vaciar un campo
// que quedo mal sin inventar un valor centinela. resultado y canal no aceptan null: son la
// espina del toque y un toque sin ninguno de los dos no se puede contar en nada.
export const editarToqueSchema = z
  .object({
    idToque: z.number().int().positive(),
    // Por que se edita. OBLIGATORIO y en prosa: es lo unico que distingue "llego el dato de
    // tl;dv" de "me equivoque al dictar", y sin el la bitacora dice que algo cambio pero no
    // por que. Se guarda en sync_cambios junto a los campos que se movieron.
    motivo: z.string().min(1),
    canal: z.enum(CANALES_TOQUE).optional(),
    resultado: z.enum(RESULTADOS).optional(),
    fecha: fechaDiaSchema.optional(),
    // nullable ademas de optional, igual que sus vecinos: un tipo puesto por costumbre tiene que
    // poder volver a "no se dijo", no solo cambiarse por otro.
    tipoToque: z.enum(TIPOS_TOQUE).nullable().optional(),
    duracionSegundos: z.number().int().nonnegative().nullable().optional(),
    quePaso: z.string().min(1).nullable().optional(),
    razonPerdida: z.enum(RAZONES_PERDIDA).nullable().optional(),
    razonPerdidaNota: z.string().min(1).nullable().optional(),
    objecion: z.enum(OBJECIONES).nullable().optional(),
    objecionNota: z.string().min(1).nullable().optional(),
    // nullable ademas de optional, igual que sus vecinos: corregir un toque tiene que poder
    // BORRAR una accion mal puesta (volverla a "no se dijo"), no solo cambiarla por otra.
    accionCliente: z.enum(ACCIONES_CLIENTE).nullable().optional(),
    reunionFechaPropuesta: fechaReunionSchema.nullable().optional(),
    reunionFechaOcurrida: fechaReunionSchema.nullable().optional(),
    transcriptProveedor: z.string().min(1).nullable().optional(),
    transcriptId: z.string().min(1).nullable().optional(),
    transcriptUrl: z.string().min(1).nullable().optional(),
    ejecutadoPor: z.string().min(1).optional(),
    idContacto: z.number().int().positive().nullable().optional(),
  })
  .refine(
    (d) => Object.keys(d).some((k) => k !== 'idToque' && k !== 'motivo'),
    { message: 'no viene ningun campo que editar: manda al menos uno ademas de idToque y motivo' },
  );

export type EditarToqueInput = z.input<typeof editarToqueSchema>;
export type EditarToqueParsed = z.output<typeof editarToqueSchema>;

// --- plan del dia (2026-07-26) ---------------------------------------------------------
//
// Que se PENSABA tocar, frente a lo que se toco. Hasta hoy el plan del dia vivia en un markdown
// del brain: no se podia preguntar cuantas cuentas se planearon en la semana ni cuantas de las
// planeadas se quedaron sin tocar.
//
// Los dos vocabularios salen del DDL propuesto por experto-followups
// (drizzle/manual/0016_toque_planeado.sql) y se declaran aca porque es donde vive toda lista
// cerrada del dominio. No se inventa una lista paralela para lo mismo.
//
// tipo = que CLASE de toque es, no por donde va. El canal es aparte y opcional (se puede
// planear tocar una cuenta sin haber decidido todavia si es llamada o WhatsApp):
//   frio         - primer contacto, la cuenta no viene de nada.
//   seguimiento  - continua una conversacion que ya existe.
//   cierre       - empuja una cuenta que ya esta en la parte baja del embudo.
export const TIPOS_PLAN = ['frio', 'seguimiento', 'cierre'] as const;
export type TipoPlan = (typeof TIPOS_PLAN)[number];

// De donde salio la linea del plan. Separa lo que pidio el sistema de lo que decidio la persona,
// y deja ver la cuenta que lleva dias rodando sin que nadie la toque:
//   cadencia  - la pidio una cadencia (hay un paso instanciado con su fecha).
//   rodado    - venia del plan de un dia anterior y no se ejecuto, se rodo a este.
//   manual    - la puso el operador, sin que ningun motor la pidiera.
export const ORIGENES_PLAN = ['cadencia', 'rodado', 'manual'] as const;
export type OrigenPlan = (typeof ORIGENES_PLAN)[number];

export const planearDiaSchema = z.object({
  fecha: fechaDiaSchema,
  cuentas: z
    .array(
      z.object({
        idEmpresa: z.string().min(1),
        tipo: z.enum(TIPOS_PLAN),
        origen: z.enum(ORIGENES_PLAN),
        // Opcional de verdad: NULL significa "se planeo tocarla y todavia no se decidio el
        // canal". No se rellena con el proximo_canal de la cuenta, que seria inventar la
        // decision que justamente no se tomo.
        canal: z.enum(CANALES_TOQUE).optional(),
        nota: z.string().min(1).optional(),
      }),
    )
    .min(1),
  // Mismo default y misma razon que ejecutadoPor en un toque: hoy el unico que planea dictando
  // es el operador, y un campo que nunca se llena no protege nada.
  planeadoPor: z.string().min(1).optional().default(EJECUTOR_POR_DEFECTO),
});
export type PlanearDiaInput = z.input<typeof planearDiaSchema>;

// --- marcar_no_ejecutado (2026-07-26) ---------------------------------------------------
//
// El cierre del dia: de lo que se planeo, esto no se hizo, y por esto. Escribe
// motivo_no_ejecutado sobre la linea del plan.
//
// Existe porque hasta hoy el motivo SOLO existia si ademas se corrio un aplazo, y las dos cosas
// no son la misma: "no lo hice porque el dia se atraveso" no siempre mueve una fecha. Una cuenta
// que no se toco y cuyo follow-up sigue donde estaba quedaba sin motivo posible, y su ausencia
// se leia igual que la de una cuenta que nadie planeo.
//
// El motivo reusa MOTIVOS_APLAZO tal cual, no un vocabulario paralelo: la pregunta es la misma
// (por que no se hizo lo que estaba para hacerse) y dos listas para lo mismo se desincronizan.
// Sigue siendo opcional: NULL = no lo dijo, y jamas se infiere. Marcar sin motivo tambien es
// registrar, porque deja escrito que el operador REVISO esa linea y decidio no dar razon, que es
// distinto de una linea que nadie miro.
export const marcarNoEjecutadoSchema = z.object({
  fecha: fechaDiaSchema,
  cuentas: z
    .array(
      z.object({
        idEmpresa: z.string().min(1),
        // Solo hace falta cuando la cuenta tiene mas de una linea ese dia (se planearon dos
        // canales). Sin canal y con dos lineas, la accion RECHAZA la cuenta en vez de elegir
        // una: adivinar cual de las dos no se hizo es inventar el dato.
        canal: z.enum(CANALES_TOQUE).optional(),
        motivo: z.enum(MOTIVOS_APLAZO).optional(),
        nota: z.string().min(1).optional(),
      }),
    )
    .min(1),
  // Motivo y nota para las lineas que no traen los suyos. Es el caso real del cierre del dia:
  // "estas cuatro no las hice, el dia se atraveso". El de la linea gana sobre este.
  motivo: z.enum(MOTIVOS_APLAZO).optional(),
  nota: z.string().min(1).optional(),
});
export type MarcarNoEjecutadoInput = z.input<typeof marcarNoEjecutadoSchema>;
