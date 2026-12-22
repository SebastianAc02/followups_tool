// Lista permitida de la captura ampliada de WhatsApp. Solo las lineas de esta lista guardan todo
// (contacto o no, cualquier tipo, @lid, grupos, ediciones, backfill). Cualquier otra instancia,
// incluidas las lineas personales, conserva el comportamiento anterior: solo texto, sin contenido
// ni telefono cuando no hay contacto, y el saliente sin contacto no se guarda.
//
// Falla cerrado: instancia vacia o desconocida = no permitida. La variable de entorno
// WHATSAPP_CAPTURA_INSTANCIAS (separada por comas) reemplaza el default; definida y vacia = ninguna.
export const INSTANCIA_OPERADOR = 'wa-573105182997';
export const CAPTURA_INSTANCIAS_ENV = 'WHATSAPP_CAPTURA_INSTANCIAS';

export function instanciasCaptura(): string[] {
  const crudo = process.env[CAPTURA_INSTANCIAS_ENV];
  if (crudo === undefined) return [INSTANCIA_OPERADOR];
  return crudo.split(',').map((s) => s.trim()).filter(Boolean);
}

export function capturaPermitida(instancia: string | null | undefined): boolean {
  return !!instancia && instanciasCaptura().includes(instancia);
}
