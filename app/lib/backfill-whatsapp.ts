// Backfill de mensajes de WhatsApp desde el Postgres de Evolution (2026-12-21). Evolution
// guarda cada mensaje x3 a x5 (una fila por evento que lo toco), asi que la unidad es
// `instancia + key.id`, nunca la fila. El job es idempotente por mensaje_id (UNIQUE): correrlo
// dos veces no duplica nada, y una fila vieja (de antes de la captura total) solo se completa.
//
// La logica es PURA y recibe las filas ya leidas: leer Evolution es un `psql` documentado en
// docs/captura-whatsapp.md (este repo no tiene cliente de Postgres, y el Postgres de Evolution
// no se expone fuera del VPS). El script scripts/backfill-whatsapp.ts lee ese NDJSON.
//
// Reusa el MISMO parser del webhook: cada fila se reenvuelve como un payload 'messages.upsert'
// y pasa por parsearMensajeEntrante / parsearMensajeSaliente, para que el webhook y el backfill
// no puedan divergir en como leen un mensaje.
import type { MensajeEntrante } from '../core/llego-respuesta';
import { capturaPermitida } from '../core/captura-whatsapp';
import { resolverPorUltimos10, type ContactoMatch } from '../core/llego-respuesta';
import { parsearMensajeEntrante, parsearMensajeSaliente } from '../adapters/evolution';

export type FilaEvolution = {
  instance: string;
  key: Record<string, unknown>;
  pushName?: string | null;
  messageType?: string | null;
  message?: Record<string, unknown> | null;
  messageTimestamp?: number | null;
};

export type MensajeBackfill = { direccion: 'entrante' | 'saliente'; mensaje: MensajeEntrante };

export function filaAMensaje(f: FilaEvolution): MensajeBackfill | null {
  const payload = {
    event: 'messages.upsert',
    instance: f.instance,
    data: {
      key: f.key,
      pushName: f.pushName ?? null,
      message: f.message ?? null,
      messageType: f.messageType ?? null,
      messageTimestamp: f.messageTimestamp ?? null,
    },
  };
  const entrante = parsearMensajeEntrante(payload);
  if (entrante) return { direccion: 'entrante', mensaje: entrante };
  const saliente = parsearMensajeSaliente(payload);
  if (saliente) return { direccion: 'saliente', mensaje: saliente };
  return null;
}

// Une filas repetidas del mismo mensaje conservando la que trae remoteJidAlt (la que sabe el
// telefono de un @lid).
export function deduplicar(filas: FilaEvolution[]): FilaEvolution[] {
  const porId = new Map<string, FilaEvolution>();
  for (const f of filas) {
    const id = typeof f.key?.id === 'string' ? f.key.id : null;
    if (!id) continue;
    const clave = `${f.instance}|${id}`;
    const previa = porId.get(clave);
    if (!previa || (!previa.key.remoteJidAlt && f.key.remoteJidAlt)) porId.set(clave, f);
  }
  return [...porId.values()];
}

// lid -> telefono aprendido de TODAS las filas (cualquier mensaje de un lid que traiga el par
// sirve para resolver los demas). Primero gana el que ya estaba.
export function aprenderLids(filas: FilaEvolution[]): Map<string, string> {
  const lids = new Map<string, string>();
  for (const f of filas) {
    const jid = typeof f.key?.remoteJid === 'string' ? f.key.remoteJid : null;
    const alt = typeof f.key?.remoteJidAlt === 'string' ? f.key.remoteJidAlt : null;
    if (!jid?.endsWith('@lid') || !alt?.endsWith('@s.whatsapp.net')) continue;
    const tel = alt.split('@')[0].split(':')[0].replace(/\D/g, '');
    if (tel && !lids.has(jid)) lids.set(jid, tel);
  }
  return lids;
}

export type ResumenBackfill = {
  filasLeidas: number;
  mensajesUnicos: number;
  yaGuardados: number; // existian y estan completos (nada que hacer)
  aEnriquecer: number; // existian de antes de la captura total, les falta jid/tipo/texto
  aInsertar: number; // faltaban
  mensajesDespues: number; // yaGuardados + aEnriquecer + aInsertar  (lo que tendra la tabla)
  lidsTotal: number; // mensajes @lid entre los unicos
  lidsConTelefono: number; // de esos, los que quedan con telefono
  conContacto: number; // mensajes que matchean contacto de una cuenta
  grupos: number;
  noParseables: number;
  instanciaNoPermitida: number; // filas descartadas por venir de una linea fuera de la lista
  porTipo: Record<string, number>;
};

export type DepsBackfill = {
  // mensaje_id ya guardado -> { sinJid } (true si es una fila de antes de la captura total)
  guardados: Map<string, { sinJid: boolean }>;
  candidatos: (ContactoMatch & { telefono: string | null })[];
  // Modo aplicar: undefined en dry-run.
  insertar?: (b: MensajeBackfill, idContacto: number | null) => 'insertado' | 'duplicado' | 'no_permitido';
  enriquecer?: (m: MensajeEntrante, idContacto: number | null) => boolean;
  guardarLid?: (lid: string, telefono: string) => void;
};

export function ejecutarBackfill(filasCrudas: FilaEvolution[], deps: DepsBackfill): ResumenBackfill {
  // Falla cerrado: lo de una linea fuera de la lista no se cuenta, no se aprende y no se escribe.
  const permitidas = filasCrudas.filter((f) => capturaPermitida(f.instance));
  const filas = deduplicar(permitidas);
  const lids = aprenderLids(permitidas);
  const r: ResumenBackfill = {
    filasLeidas: filasCrudas.length,
    mensajesUnicos: filas.length,
    yaGuardados: 0,
    aEnriquecer: 0,
    aInsertar: 0,
    mensajesDespues: 0,
    lidsTotal: 0,
    lidsConTelefono: 0,
    conContacto: 0,
    grupos: 0,
    noParseables: 0,
    instanciaNoPermitida: filasCrudas.length - permitidas.length,
    porTipo: {},
  };

  // Los pares aprendidos se guardan ANTES de recorrer los mensajes, para que un lid resuelto
  // por una fila posterior alcance tambien a las anteriores del mismo hilo.
  if (deps.guardarLid) for (const [lid, tel] of lids) deps.guardarLid(lid, tel);

  for (const f of filas) {
    const b = filaAMensaje(f);
    if (!b) {
      r.noParseables++;
      continue;
    }
    const m = b.mensaje;
    if (m.lid && !m.telefono) {
      const t = lids.get(m.lid);
      if (t) {
        m.telefono = t;
        m.fuenteTelefono = 'backfill';
      }
    }
    if (m.lid) {
      r.lidsTotal++;
      if (m.telefono) r.lidsConTelefono++;
    }
    if (m.esGrupo) r.grupos++;
    const tipo = m.tipo ?? 'desconocido';
    r.porTipo[tipo] = (r.porTipo[tipo] ?? 0) + 1;

    const match = resolverPorUltimos10(deps.candidatos, m.telefono);
    const idContacto = match ? match.idContacto : null;
    if (idContacto !== null) r.conContacto++;

    const previo = deps.guardados.get(m.mensajeId);
    if (!previo) {
      r.aInsertar++;
      deps.insertar?.(b, idContacto);
    } else if (previo.sinJid) {
      r.aEnriquecer++;
      deps.enriquecer?.(m, idContacto);
    } else {
      r.yaGuardados++;
    }
  }
  r.mensajesDespues = r.yaGuardados + r.aEnriquecer + r.aInsertar;
  return r;
}
