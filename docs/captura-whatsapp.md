# Captura total de WhatsApp (2026-12-21)

El operador pidio que isps.db guarde TODOS los mensajes de sus lineas, sin filtro de privacidad.
Esto revierte la regla del 2026-07-26 (entrante sin contacto = fila sin texto ni telefono;
saliente sin contacto = descartado). Solo codigo y migracion local: nada de esto esta desplegado.

## Medido antes de tocar nada (Postgres de Evolution, solo lectura, 30 dias)

- 2.986 mensajes distintos (DISTINCT instancia + key.id; Evolution guarda cada uno x3 a x5).
  isps.db tenia 267 (~9%). Una sola instancia: `wa-573105182997`.
- 2.862 de 2.986 (96%) son `@lid`, 67 grupos `@g.us`, 194 `@s.whatsapp.net`.
- `key.remoteJidAlt` (el telefono de un @lid) llega solo en parte: 54 de 179 lids distintos lo
  traen en algun mensaje, pero esos son los de mas volumen (68,5% de los mensajes @lid quedan
  con telefono tras aprender los pares). `senderPn` NO esta en la tabla Message de Evolution (solo
  guarda `key`), asi que no se pudo confirmar contra datos guardados: el parser lo lee de `key` o
  de `data` si el webhook en vivo lo trae, y si no, cae a lid_telefono.
- La tabla `Contact` de Evolution NO sirve de respaldo: el unico enlace lid <-> telefono posible es
  por `pushName` (49 de 179 lids con un homonimo unico, 4 ambiguos) y asignar un numero por
  homonimia pondria la conversacion de alguien en la cuenta de otro. `IsOnWhatsapp.lid` guarda la
  palabra literal 'lid', no un numero. Descartado, y documentado en el parser.
- Lo que queda sin telefono (31,5% de los @lid en 30 dias) se guarda igual, identificado por
  `remote_jid`, y se reconcilia solo cuando un mensaje futuro de ese lid traiga el par.

## Cambios de esquema (para experto-vps)

Migracion: `drizzle/0036_whatsapp_captura_total.sql` (la corre el deploy con `npm run migrate`,
nunca a mano). Solo aditiva: 2 tablas nuevas y 9 columnas con NULL o DEFAULT, sin recrear tablas.

- `mensaje_whatsapp`: remote_jid, tipo, es_grupo (DEFAULT 0), participante, push_name, metadatos
  (JSON), texto_original, editado_en, eliminado_en.
- `lid_telefono` (lid PK, telefono, fuente, created_at).
- `whatsapp_descarte` (id, fecha, referencia_proveedor, evento, mensaje_id, motivo, error). Nunca
  guarda texto ni telefono.

## Alcance y permisos (2026-12-22)

- **Lista permitida.** La captura ampliada (webhook y backfill) solo aplica a `wa-573105182997`.
  `WHATSAPP_CAPTURA_INSTANCIAS` (separada por comas) reemplaza el default; definida y vacia = ninguna.
  Las demas lineas, incluida `wa-12368895214` (personal), siguen como antes: solo texto, sin contenido
  si no hay contacto, saliente sin contacto descartado, mismo corte de cadencias. Codigo en
  `app/core/captura-whatsapp.ts`.
- **`chat_whatsapp` es solo del operador.** Hay que definir `CHAT_WHATSAPP_USUARIO` (id o email de su
  usuario en la herramienta) en `.env.production`. Sin eso nadie puede leer, ni admin ni CRO. El server
  MCP standalone por token no tiene sesion y siempre niega.

## Pasos de despliegue (en este orden)

1. Deploy normal (migracion + web). El webhook ya guarda todo desde ese momento.
2. Suscribir la instancia existente a los eventos nuevos (el cambio en `webhookDeCreacion` solo
   aplica a instancias creadas despues). Ver RUNBOOK de whatsapp-osserver:
   `POST /webhook/set/wa-573105182997` con `events`:
   `MESSAGES_UPSERT, MESSAGES_UPDATE, MESSAGES_EDITED, MESSAGES_DELETE, SEND_MESSAGE`
   (conservar url con `?token=` y `webhookByEvents:false`). Verificar con `/webhook/find`.
3. Capturar un payload real de `messages.edited` y `messages.delete` (ver "No confirmado") y, si la
   forma difiere, ajustar `parsearEventoMensaje` antes de confiar en ellos.
4. Backfill (abajo). Primero dry-run, despues `--aplicar`, con backup previo de isps.db.
5. Dejar `ADMIN_ALERTA_WHATSAPP_NUMERO` configurada: es el canal de la alerta de descartes.

## Backfill

Idempotente por (instancia, key.id). Nunca pisa un dato existente, nunca marca `es_apertura`,
nunca corta cadencias. Completa las 267 filas viejas (jid, tipo, y los huecos de texto/telefono/
contacto que dejo la regla de privacidad).

```bash
# 1. Export de solo lectura (en el VPS), una linea JSON por mensaje distinto, ultimos 30 dias
docker exec evolution_postgres psql -U evolution -d evolution -At -c "SELECT row_to_json(t) FROM (SELECT DISTINCT ON (m.\"instanceId\", m.\"key\"->>'id') i.name AS instance, m.\"key\", m.\"pushName\", m.\"messageType\", m.\"message\", m.\"messageTimestamp\" FROM \"Message\" m JOIN \"Instance\" i ON i.id=m.\"instanceId\" WHERE i.name = 'wa-573105182997' AND m.\"messageTimestamp\" > extract(epoch from now()-interval '30 days') ORDER BY m.\"instanceId\", m.\"key\"->>'id', (m.\"key\"->>'remoteJidAlt' IS NULL)) t" > evo.ndjson

# 2. Dry-run contra la base real (solo lee)
ISPS_DB_PATH=/data/isps.db node --experimental-strip-types --experimental-loader ./scripts/resolve-ts-ext.mjs scripts/backfill-whatsapp.ts --input evo.ndjson

# 3. Aplicar (backup antes)
ISPS_DB_PATH=/data/isps.db node ... scripts/backfill-whatsapp.ts --input evo.ndjson --aplicar
```

Para historia mas larga, quitar o ampliar el `interval '30 days'` del export. El export contiene
el texto de los mensajes: borrarlo apenas termine el job.

### Resultado del dry-run (2026-12-21, 30 dias, contra los ids y contactos de produccion)

```
mensajes unicos 2986 (filas leidas 2986 tras DISTINCT)   mensaje_whatsapp: 267 antes -> 2986 despues
a insertar 2719 · a enriquecer 267 (filas viejas) · ya completos 0 · no parseables 0
@lid 2834 (1942 con telefono, 68,5%) · grupos 67 · con contacto de una cuenta 617
tipos: conversation 2467, sticker 140, audio 136, image 88, template 55, video 4, documento 16,
       reaccion 8, protocolo 17, contacto 13, ubicacion 2, otros 40
```

## Comportamiento nuevo del webhook

- Guarda todo: entrante y saliente, con o sin contacto (id_contacto NULL si no hay match), grupos,
  y cualquier tipo (audio, imagen, documento, sticker, plantilla...). El archivo NO se guarda,
  solo tipo y metadatos (mimetype, segundos, nombre y tamano del archivo, caption).
- Un entrante de contacto conocido que no es texto (audio, imagen) ahora SI corta la cadencia y
  deja toque `[audioMessage]`. Reacciones, protocolo y claves de cifrado se guardan pero no
  cuentan como respuesta (`esContenido=false`).
- Cambio de efecto colateral, a favor: antes un entrante `@lid` de un ISP nunca matcheaba contacto
  (94% del volumen), asi que no cortaba cadencia. Ahora, resuelto el telefono, si.
- Grupos y @lid sin telefono nunca matchean contacto ni cortan cadencias.
- Editar un mensaje conserva `texto_original` y pone `editado_en`; borrar pone `eliminado_en` y NO
  borra el contenido.
- Todo error de guardado o payload de mensaje irreconocible queda en `whatsapp_descarte` y avisa al
  admin por WhatsApp (el primero de la hora y uno de cada diez), sin texto ni telefono.
- Sigue respondiendo 200 siempre (Evolution reintenta ante 5xx).

## No confirmado (no hay payload real todavia)

- Forma exacta de `messages.edited` y `messages.delete`: la instancia no estaba suscrita. Se
  modelo con la forma documentada y el parser es tolerante; si no calza, el evento queda ignorado
  sin ruido, asi que conviene mirar el primero real (paso 3).
- `senderPn` en el payload en vivo del webhook.
- `send.message` duplica a `messages.upsert` de lo que sale por la API: el `mensaje_id` UNIQUE lo
  absorbe, pero conviene confirmar que llegan con el mismo key.id.

## Fuera de alcance (anotado)

- Guardar el archivo de medios: Evolution no tiene S3/almacenamiento (tabla Media con 0 filas). Hoy
  solo se guarda tipo y metadatos. Si se quiere releer una nota de voz, hay que habilitar
  almacenamiento en Evolution primero (decision de infraestructura de experto-vps).
- Despliegue al VPS y re-suscripcion de la instancia.
- Reconciliar lids viejos que Evolution nunca traduzco: no hay fuente; se resuelven solos cuando
  el contacto vuelva a escribir con el par en el payload.
- Pantalla web para leer hilos sin cuenta. La accion del MCP `chat_whatsapp` ya existe (abajo).

## Leer un hilo sin cuenta: accion `chat_whatsapp` (MCP, solo lectura)

Para el brain: se llama con una de tres claves, no exige empresa y no escribe nada. Solo el usuario del operador
(`CHAT_WHATSAPP_USUARIO`). Instancia por defecto `wa-573105182997`.

```
chat_whatsapp { telefono: "51958951259" }                          # por numero, con o sin indicativo
chat_whatsapp { remoteJid: "120363423640393520@g.us" }             # grupo "Mikrowisp <> Onepay"
chat_whatsapp { remoteJid: "123456@lid" }                          # lid; se une a su telefono si esta en lid_telefono
chat_whatsapp { nombre: "Jorge Mikrowisp" }                        # pushName; si hay 2+ chats devuelve candidatos
chat_whatsapp { telefono: "51958951259", desde: "2026-12-01", hasta: "2026-12-21", limite: 100, pagina: 2 }
chat_whatsapp { buscar: "50.000" }                                 # solo la palabra: chats donde aparece + fragmentos
chat_whatsapp { telefono: "51958951259", buscar: "pagos" }         # palabra + clave: filtra ese hilo
```

- Respuesta de hilo: `mensajes` en orden cronologico con `direccion`, `fechaBogota` (hora de
  Colombia) y `fechaUtc`, `tipo`, `texto` (o caption con `esCaption`), `participante` (grupos),
  `editado`/`textoOriginal`/`editadoEn` y `eliminado`/`eliminadoEn`. Un borrado no borra el contenido.
- Paginacion: `limite` (default 100, max 500), `pagina`, `orden` (`asc` por defecto: pagina 1 es lo mas
  viejo; `desc`: pagina 1 es lo mas reciente, y dentro de la pagina siempre sale cronologico). `total`,
  `paginas` y `siguientePagina` dicen si falta algo. `desde`/`hasta` son dias de Bogota, incluidos.
- Un telefono y su `@lid` se leen como un solo chat si el par esta en `lid_telefono`. Un `@lid` sin par
  se lee solo por `remote_jid` y la respuesta trae una advertencia explicita (`lidsSinTelefonoResuelto`)
  en vez de un vacio mudo.
- Nombre: busca en `push_name`. Si coincide con mas de un chat devuelve `candidatos` y ningun mensaje
  (`ambiguo: true`): se repite con telefono o `remoteJid`. El nombre de un grupo no se guarda; el
  `push_name` de un mensaje de grupo es el de quien escribio. Los grupos se leen por `remoteJid`.
- Busqueda: solo `buscar` devuelve `chats` (hasta 20) con `coincidencias`, `ultimaCoincidencia` y hasta
  3 `fragmentos`. Mira `texto`, `texto_original` y `metadatos` (caption).
- Solo ve lo que el webhook y el backfill capturaron: nada anterior al despliegue de la captura total
  mas los 30 dias del backfill.

Codigo: `chatWhatsappTool` en `app/mcp/tools.ts`, consultas en `app/db/repository.ts`
(`chatWhatsappLeer`, `chatWhatsappBuscar`), tests en `app/mcp/tools.chatWhatsapp.test.ts` (fixtures
anonimos). Verificado con tests, no contra la copia del backfill: el dry-run no dejo copia de datos
local. Falta desplegar (experto-vps); el MCP la lista apenas corra el deploy.
