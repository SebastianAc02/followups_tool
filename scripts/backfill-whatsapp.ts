// Backfill de mensajes de WhatsApp desde el Postgres de Evolution hacia isps.db (2026-12-21).
//
//   node ... scripts/backfill-whatsapp.ts --input mensajes.ndjson            (DRY-RUN, por defecto)
//   node ... scripts/backfill-whatsapp.ts --input mensajes.ndjson --aplicar  (escribe)
//
// Idempotente: se puede correr N veces. Un mensaje se identifica por (instancia, key.id).
// Nunca pisa un dato que ya esta, nunca marca es_apertura, nunca dispara efectos de cadencia.
//
// El NDJSON sale de un psql de SOLO LECTURA contra evolution_postgres (docs/captura-whatsapp.md).
// ISPS_DB_PATH apunta a la base destino; el dry-run solo la LEE.
import fs from 'node:fs';
import readline from 'node:readline';
import { ejecutarBackfill, type FilaEvolution } from '../app/lib/backfill-whatsapp.ts';

const args = process.argv.slice(2);
const input = args[args.indexOf('--input') + 1];
const aplicar = args.includes('--aplicar');
const idsArchivo = args.includes('--ids') ? args[args.indexOf('--ids') + 1] : null;
const candidatosArchivo = args.includes('--candidatos') ? args[args.indexOf('--candidatos') + 1] : null;
if (!input || input.startsWith('--')) {
  console.error('Uso: backfill-whatsapp.ts --input <ndjson> [--ids <mensaje_id ya guardados en prod>] [--candidatos <json de contactos de prod>] [--aplicar]');
  process.exit(2);
}

const filas: FilaEvolution[] = [];
const rl = readline.createInterface({ input: fs.createReadStream(input) });
for await (const linea of rl) {
  if (linea.trim()) filas.push(JSON.parse(linea));
}

const repo = await import('../app/db/repository.ts');

// Dry-run contra una base que no es la de produccion: --ids y --candidatos traen (de prod, solo lectura) los mensaje_id que SI estan
// en produccion (una linea por id; los que llevan `*` al final son filas sin remote_jid).
let guardados: Map<string, { sinJid: boolean }>;
if (!idsArchivo) {
  guardados = repo.idsMensajesWhatsapp();
} else {
  guardados = new Map();
  for (const l of fs.readFileSync(idsArchivo, 'utf8').split('\n')) {
    const t = l.trim();
    if (t) guardados.set(t.replace(/\*$/, ''), { sinJid: t.endsWith('*') });
  }
}

const resumen = ejecutarBackfill(filas, {
  guardados,
  candidatos: candidatosArchivo ? JSON.parse(fs.readFileSync(candidatosArchivo, 'utf8')) : repo.candidatosContactoConTelefono(),
  ...(aplicar
    ? {
        insertar: (b, idContacto) => repo.guardarMensajeBackfill(b.direccion, b.mensaje, idContacto),
        enriquecer: (m, idContacto) => repo.enriquecerMensajeWhatsapp(m, idContacto),
        guardarLid: (lid, tel) => void repo.guardarLidTelefono(lid, tel, 'backfill'),
      }
    : {}),
});

console.log(aplicar ? 'APLICADO' : 'DRY-RUN (no se escribio nada)');
console.log(JSON.stringify(resumen, null, 2));
console.log(`mensaje_whatsapp: ${guardados.size} antes -> ${guardados.size + resumen.aInsertar} despues`);
