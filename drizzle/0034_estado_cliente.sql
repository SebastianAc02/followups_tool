-- 0034: la vista de customer success. Tres cosas que no existian (2026-12-11):
--
-- 1. empresa.estado_cliente: la relacion de la empresa con OnePay DESPUES de la venta. Cuatro
--    valores cerrados (ESTADOS_CLIENTE en app/db/validation.ts). NOT NULL con default
--    no_cliente: las ~2.000 filas nacen no_cliente, que es lo que son hasta que alguien marque
--    lo contrario con marcar_estado_cliente. Eje aparte de estado_notion: la etapa del embudo no
--    distingue un cliente que opera de uno que firmo y nunca opero, y la unica salida para uno
--    que se fue era marcar_perdida, que lo contaba como deal perdido.
--    Fecha, fuente, nota y quien son la procedencia del valor. Cada cambio deja ademas una fila
--    en empresa_estado_cliente_historial.
--
-- 2. empresa.sin_comunicaciones_masivas: la empresa no recibe nada masivo (campanas, cadencias,
--    envios programados). 0/1 con default 0, con motivo, fecha y quien.
--
-- 3. contacto.rol_cliente: el papel de la persona del lado del cliente. Es un CONJUNTO en orden
--    canonico (gerente, maneja_onepay, equipo) separado por coma, porque una persona puede tener
--    dos papeles. El CHECK enumera las siete combinaciones validas. NULL = nadie lo dijo.
--
-- 4. contacto.estado_email: si el correo sirve (valido, rebote_hard, rebote_soft), con fecha y
--    fuente. NULL = nadie lo verifico. rebote_hard saca al contacto de todo envio de correo.
--
-- Una columna nueva lleva su CHECK en el ADD COLUMN sin recrear `empresa` (mismo camino que la
-- 0032). El trigger de auditoria se recrea en la 0035, aparte, por la razon que da la 0024.
ALTER TABLE `empresa` ADD `estado_cliente` text DEFAULT 'no_cliente' NOT NULL CHECK (`estado_cliente` IN ('cliente_activo','cliente_sin_operar','churn','no_cliente'));--> statement-breakpoint
ALTER TABLE `empresa` ADD `estado_cliente_fecha` text;--> statement-breakpoint
ALTER TABLE `empresa` ADD `estado_cliente_fuente` text;--> statement-breakpoint
ALTER TABLE `empresa` ADD `estado_cliente_nota` text;--> statement-breakpoint
ALTER TABLE `empresa` ADD `estado_cliente_quien` text;--> statement-breakpoint
ALTER TABLE `empresa` ADD `sin_comunicaciones_masivas` integer DEFAULT 0 NOT NULL CHECK (`sin_comunicaciones_masivas` IN (0,1));--> statement-breakpoint
ALTER TABLE `empresa` ADD `sin_comunicaciones_motivo` text;--> statement-breakpoint
ALTER TABLE `empresa` ADD `sin_comunicaciones_fecha` text;--> statement-breakpoint
ALTER TABLE `empresa` ADD `sin_comunicaciones_quien` text;--> statement-breakpoint
ALTER TABLE `contacto` ADD `rol_cliente` text CHECK (`rol_cliente` IS NULL OR `rol_cliente` IN ('gerente','maneja_onepay','equipo','gerente,maneja_onepay','gerente,equipo','maneja_onepay,equipo','gerente,maneja_onepay,equipo'));--> statement-breakpoint
ALTER TABLE `contacto` ADD `estado_email` text CHECK (`estado_email` IS NULL OR `estado_email` IN ('valido','rebote_hard','rebote_soft'));--> statement-breakpoint
ALTER TABLE `contacto` ADD `estado_email_fecha` text;--> statement-breakpoint
ALTER TABLE `contacto` ADD `estado_email_fuente` text;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `empresa_estado_cliente_historial` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `id_empresa` text NOT NULL,
  `estado_anterior` text,
  `estado_nuevo` text NOT NULL CHECK (`estado_nuevo` IN ('cliente_activo','cliente_sin_operar','churn','no_cliente')),
  `fecha` text NOT NULL,
  `fuente` text NOT NULL,
  `nota` text,
  `quien` text NOT NULL,
  `registrado_en` text NOT NULL,
  `id_organizacion` integer NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_estado_cliente_historial_empresa` ON `empresa_estado_cliente_historial` (`id_empresa`,`registrado_en`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_empresa_estado_cliente` ON `empresa` (`estado_cliente`);
