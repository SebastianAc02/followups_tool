CREATE TABLE `lid_telefono` (
	`lid` text PRIMARY KEY NOT NULL,
	`telefono` text NOT NULL,
	`fuente` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `whatsapp_descarte` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`fecha` text NOT NULL,
	`referencia_proveedor` text,
	`evento` text,
	`mensaje_id` text,
	`motivo` text NOT NULL,
	`error` text
);
--> statement-breakpoint
ALTER TABLE `mensaje_whatsapp` ADD `remote_jid` text;--> statement-breakpoint
ALTER TABLE `mensaje_whatsapp` ADD `tipo` text;--> statement-breakpoint
ALTER TABLE `mensaje_whatsapp` ADD `es_grupo` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `mensaje_whatsapp` ADD `participante` text;--> statement-breakpoint
ALTER TABLE `mensaje_whatsapp` ADD `push_name` text;--> statement-breakpoint
ALTER TABLE `mensaje_whatsapp` ADD `metadatos` text;--> statement-breakpoint
ALTER TABLE `mensaje_whatsapp` ADD `texto_original` text;--> statement-breakpoint
ALTER TABLE `mensaje_whatsapp` ADD `editado_en` text;--> statement-breakpoint
ALTER TABLE `mensaje_whatsapp` ADD `eliminado_en` text;