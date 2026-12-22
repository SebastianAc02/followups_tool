// Tarea 5/6: parseo del webhook entrante de Evolution. Fixtures modelados contra el
// payload REAL capturado en vivo (Fase 0, 2026-07-09, instancia 'prueba'). El caso
// entrante (fromMe:false) es el mismo shape real con el campo fromMe flipeado -- Fase 0
// confirmo que un mensaje recibido llega con fromMe:false (FASE0-ESTADO.md C2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { parsearMensajeEntrante } from './evolution.ts';

// Payload real 'messages.upsert' (conversation), con fromMe:false = respuesta entrante.
const entranteReal = {
  event: 'messages.upsert',
  instance: 'prueba',
  data: {
    key: {
      remoteJid: '573022482292@s.whatsapp.net',
      fromMe: false,
      id: '2ACFB663C575C932C4BE',
    },
    pushName: 'Cliente Prueba',
    status: 'SERVER_ACK',
    message: { conversation: 'Si me interesa, cuentame mas' },
    messageType: 'conversation',
    messageTimestamp: 1783648298,
    instanceId: '2d927fee-33c9-48e3-b81d-16ff768eb99b',
  },
  date_time: '2026-07-09T22:51:38.586Z',
  sender: '573105182997@s.whatsapp.net',
};

test('parsea una respuesta entrante real (messages.upsert, fromMe:false)', () => {
  const m = parsearMensajeEntrante(entranteReal);
  assert.ok(m, 'deberia parsear');
  assert.equal(m.referenciaProveedor, 'prueba');
  assert.equal(m.telefono, '573022482292'); // sin @s.whatsapp.net, solo digitos
  assert.equal(m.texto, 'Si me interesa, cuentame mas');
  assert.equal(m.mensajeId, '2ACFB663C575C932C4BE');
  assert.equal(m.fecha, new Date(1783648298 * 1000).toISOString());
});

test('descarta lo que mandamos nosotros (fromMe:true)', () => {
  const propio = { ...entranteReal, data: { ...entranteReal.data, key: { ...entranteReal.data.key, fromMe: true } } };
  assert.equal(parsearMensajeEntrante(propio), null);
});

test('descarta acuses de entrega (messages.update)', () => {
  const update = {
    event: 'messages.update',
    instance: 'prueba',
    data: { keyId: '2ACFB663C575C932C4BE', remoteJid: '100631654199312@lid', fromMe: true, status: 'DELIVERY_ACK' },
  };
  assert.equal(parsearMensajeEntrante(update), null);
});

test('descarta connection.update', () => {
  assert.equal(parsearMensajeEntrante({ event: 'connection.update', instance: 'prueba', data: { state: 'open' } }), null);
});

// Captura total (2026-12-21): un mensaje sin texto ya NO se descarta; se guarda con su tipo.
test('un mensaje sin texto (imagen) se parsea con tipo y texto null', () => {
  const imagen = {
    ...entranteReal,
    data: { ...entranteReal.data, message: { imageMessage: { url: 'x', mimetype: 'image/jpeg', caption: 'el recibo', fileLength: { low: 1234, high: 0 }, jpegThumbnail: 'AAAA' } }, messageType: 'imageMessage' },
  };
  const m = parsearMensajeEntrante(imagen);
  assert.ok(m);
  assert.equal(m.tipo, 'imageMessage');
  assert.equal(m.texto, 'el recibo', 'el caption es el texto del mensaje');
  assert.deepEqual(m.metadatos, { mimetype: 'image/jpeg', caption: 'el recibo', fileLength: 1234 }, 'sin url ni thumbnail');
  assert.equal(m.esContenido, true);
});

test('un audio entra con texto null y metadatos de duracion', () => {
  const audio = {
    ...entranteReal,
    data: { ...entranteReal.data, message: { audioMessage: { url: 'x', mimetype: 'audio/ogg; codecs=opus', seconds: 14, ptt: true } }, messageType: 'audioMessage' },
  };
  const m = parsearMensajeEntrante(audio);
  assert.equal(m?.texto, null);
  assert.deepEqual(m?.metadatos, { mimetype: 'audio/ogg; codecs=opus', seconds: 14, ptt: true });
});

test('una reaccion y un mensaje de protocolo se guardan pero no cuentan como contenido', () => {
  for (const tipo of ['reactionMessage', 'protocolMessage', 'senderKeyDistributionMessage']) {
    const p = { ...entranteReal, data: { ...entranteReal.data, message: { [tipo]: {} }, messageType: tipo } };
    assert.equal(parsearMensajeEntrante(p)?.esContenido, false, tipo);
  }
});

// El 94% del volumen de 30 dias llega como @lid, que no es un telefono (diagnostico
// 2026-12-21). Forma medida en la base de Evolution: key.remoteJid '<lid>@lid' + key.remoteJidAlt
// '<telefono>@s.whatsapp.net' + key.addressingMode 'lid'. Numeros anonimizados.
const entranteLid = {
  ...entranteReal,
  data: {
    ...entranteReal.data,
    key: {
      remoteJid: '100000000000001@lid',
      remoteJidAlt: '573000000001@s.whatsapp.net',
      fromMe: false,
      id: 'LID0000000000000001',
      addressingMode: 'lid',
    },
  },
};

test('resuelve un @lid a telefono con key.remoteJidAlt', () => {
  const m = parsearMensajeEntrante(entranteLid);
  assert.equal(m?.telefono, '573000000001');
  assert.equal(m?.lid, '100000000000001@lid');
  assert.equal(m?.remoteJid, '100000000000001@lid');
  assert.equal(m?.fuenteTelefono, 'remoteJidAlt');
});

test('resuelve un @lid con senderPn cuando no hay remoteJidAlt', () => {
  const p = { ...entranteLid, data: { ...entranteLid.data, key: { ...entranteLid.data.key, remoteJidAlt: undefined }, senderPn: '573000000002@s.whatsapp.net' } };
  const m = parsearMensajeEntrante(p);
  assert.equal(m?.telefono, '573000000002');
  assert.equal(m?.fuenteTelefono, 'senderPn');
});

test('un @lid sin traduccion queda con telefono null (nunca se inventa) y el lid identifica el hilo', () => {
  const p = { ...entranteLid, data: { ...entranteLid.data, key: { ...entranteLid.data.key, remoteJidAlt: undefined } } };
  const m = parsearMensajeEntrante(p);
  assert.equal(m?.telefono, null);
  assert.equal(m?.lid, '100000000000001@lid');
  assert.equal(m?.fuenteTelefono, null);
});

test('un grupo se parsea con es_grupo, sin telefono y con el participante', () => {
  const g = {
    ...entranteReal,
    data: { ...entranteReal.data, key: { remoteJid: '120363000000000001@g.us', participant: '573000000003@s.whatsapp.net', fromMe: false, id: 'GRP1' } },
  };
  const m = parsearMensajeEntrante(g);
  assert.equal(m?.esGrupo, true);
  assert.equal(m?.telefono, null);
  assert.equal(m?.participante, '573000000003');
});

test('send.message se parsea igual que un upsert saliente', () => {
  const s = { ...entranteReal, event: 'send.message', data: { ...entranteReal.data, key: { ...entranteReal.data.key, fromMe: true } } };
  assert.equal(parsearMensajeEntrante(s), null, 'es saliente');
});

test('soporta extendedTextMessage (reply citado / con link)', () => {
  const reply = {
    ...entranteReal,
    data: { ...entranteReal.data, message: { extendedTextMessage: { text: 'Dale, hablemos' } }, messageType: 'extendedTextMessage' },
  };
  const m = parsearMensajeEntrante(reply);
  assert.ok(m);
  assert.equal(m.texto, 'Dale, hablemos');
});

test('entrada basura no tira, devuelve null', () => {
  assert.equal(parsearMensajeEntrante(null), null);
  assert.equal(parsearMensajeEntrante('no soy json'), null);
  assert.equal(parsearMensajeEntrante({ event: 'messages.upsert' }), null); // sin data
});

// Formas de mensaje medidas en 30 dias reales de la instancia (2026-12-21), con texto anonimizado.
test('extrae el texto de plantillas, mensajes interactivos y botones', () => {
  const con = (message: Record<string, unknown>, messageType: string) =>
    parsearMensajeEntrante({ ...entranteReal, data: { ...entranteReal.data, message, messageType } })?.texto;
  assert.equal(
    con({ templateMessage: { hydratedTemplate: { hydratedTitleText: 'Titulo', hydratedContentText: 'Cuerpo de la plantilla' } } }, 'templateMessage'),
    'Titulo\nCuerpo de la plantilla',
  );
  assert.equal(con({ interactiveMessage: { body: { text: 'Elige una opcion' } } }, 'interactiveMessage'), 'Elige una opcion');
  assert.equal(con({ interactiveResponseMessage: { body: { text: 'Opcion A' } } }, 'interactiveResponseMessage'), 'Opcion A');
  assert.equal(con({ buttonsMessage: { contentText: 'Texto con botones' } }, 'buttonsMessage'), 'Texto con botones');
  assert.equal(con({ templateButtonReplyMessage: { selectedDisplayText: 'Si' } }, 'templateButtonReplyMessage'), 'Si');
});
