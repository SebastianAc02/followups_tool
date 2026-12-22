// Descartes del webhook de WhatsApp (2026-12-21, item 6 de la captura total). El endpoint
// responde SIEMPRE 200 (Evolution reintenta ante un 5xx y un error de logica no se arregla
// reintentando), y por eso antes un mensaje que no se pudo guardar solo dejaba un console.error
// que nadie leia. Ahora cada descarte deja una fila en whatsapp_descarte (el contador) y, sin
// spamear, avisa al admin por WhatsApp.
//
// Politica de aviso: el primer descarte de una ventana de una hora avisa, y despues uno de cada
// diez. Una racha de fallos se ve sin llenar el telefono del admin de un aviso por mensaje.
// Ni la fila ni el aviso llevan texto ni telefono del mensaje.
import {
  contarDescartesWhatsapp,
  registrarDescarteWhatsapp,
  type MotivoDescarteWhatsapp,
} from '../db/repository';
import { avisarAdminPorWhatsapp } from './alerta-admin';

export type DepsDescarte = {
  registrar: typeof registrarDescarteWhatsapp;
  contar: typeof contarDescartesWhatsapp;
  avisar: (mensaje: string) => Promise<void>;
  ahora: () => Date;
};

const depsReales: DepsDescarte = {
  registrar: registrarDescarteWhatsapp,
  contar: contarDescartesWhatsapp,
  avisar: (m) => avisarAdminPorWhatsapp(m),
  ahora: () => new Date(),
};

export function debeAvisar(descartesEnLaUltimaHora: number): boolean {
  return descartesEnLaUltimaHora === 1 || descartesEnLaUltimaHora % 10 === 0;
}

// Nunca tira: es el ultimo recurso de un camino que ya fallo.
export function registrarDescarte(
  d: { referenciaProveedor: string | null; evento: string | null; mensajeId: string | null; motivo: MotivoDescarteWhatsapp; error?: string | null },
  deps: DepsDescarte = depsReales,
): void {
  try {
    deps.registrar(d);
    const { total, porMotivo } = deps.contar(new Date(deps.ahora().getTime() - 3_600_000).toISOString());
    console.error(
      `[webhook/whatsapp] DESCARTE ${d.motivo} evento=${d.evento ?? '?'} mensaje=${d.mensajeId ?? '?'} ultima_hora=${total}`,
    );
    if (debeAvisar(total)) {
      const detalle = Object.entries(porMotivo).map(([m, n]) => `${m}: ${n}`).join(', ');
      void deps
        .avisar(`Webhook de WhatsApp: ${total} mensaje(s) sin guardar en la ultima hora (${detalle}). Revisar whatsapp_descarte.`)
        .catch(() => {});
    }
  } catch (e) {
    console.error('[webhook/whatsapp] no se pudo registrar el descarte:', e);
  }
}
