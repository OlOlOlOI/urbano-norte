'use strict';
// Converte o áudio gravado no app (WebM com Opus, o que o Chromium grava) para OGG com Opus, o único formato que o
// WhatsApp mostra como "áudio de voz" (com a bolinha de play e a onda). O som não é recodificado: os pacotes Opus
// são só trocados de embalagem (WebM → Ogg), então não perde qualidade e é instantâneo.

// ---------- leitura do WebM (EBML) ----------
const ID = {
  EBML: 0x1a45dfa3, SEGMENT: 0x18538067, CLUSTER: 0x1f43b675, TRACKS: 0x1654ae6b, TRACK_ENTRY: 0xae,
  BLOCK_GROUP: 0xa0, BLOCK: 0xa1, SIMPLE_BLOCK: 0xa3, TRACK_NUMBER: 0xd7, CODEC_ID: 0x86, CODEC_PRIVATE: 0x63a2,
  CODEC_DELAY: 0x56aa, AUDIO: 0xe1, CHANNELS: 0x9f,
};
// elementos "caixa": entramos neles em vez de pular (funciona mesmo com tamanho desconhecido, como grava o Chromium)
const CAIXAS = new Set([ID.SEGMENT, ID.CLUSTER, ID.TRACKS, ID.TRACK_ENTRY, ID.BLOCK_GROUP, ID.AUDIO]);

function vint(b, p, manterMarca) {
  const primeiro = b[p];
  if (primeiro === undefined) return null;
  let tam = 1;
  while (tam <= 8 && !(primeiro & (0x80 >> (tam - 1)))) tam++;
  if (tam > 8 || p + tam > b.length) return null;
  let v = manterMarca ? primeiro : primeiro & (0xff >> tam);
  let tudoUm = v === (0xff >> tam);
  for (let i = 1; i < tam; i++) { v = v * 256 + b[p + i]; if (b[p + i] !== 0xff) tudoUm = false; }
  return { v, tam, desconhecido: !manterMarca && tudoUm };
}
const uint = (b, ini, fim) => { let v = 0; for (let i = ini; i < fim; i++) v = v * 256 + b[i]; return v; };

/** Tira do WebM a trilha Opus: { cabecalho (OpusHead ou null), canais, atraso (ns), pacotes: [Uint8Array] }. */
function lerWebm(b) {
  const trilhas = [];
  let trilha = null;
  const blocos = [];
  let p = 0;
  while (p < b.length) {
    const id = vint(b, p, true); if (!id) break;
    const tam = vint(b, p + id.tam, false); if (!tam) break;
    const ini = p + id.tam + tam.tam;
    if (id.v === ID.EBML && p !== 0) break;
    if (CAIXAS.has(id.v)) {
      if (id.v === ID.TRACK_ENTRY) { trilha = { numero: 0, codec: '', privado: null, atraso: 0, canais: 1 }; trilhas.push(trilha); }
      p = ini; continue;
    }
    if (tam.desconhecido) break; // só caixas podem ter tamanho desconhecido
    const fim = Math.min(ini + tam.v, b.length);
    if (id.v === ID.SIMPLE_BLOCK || id.v === ID.BLOCK) blocos.push([ini, fim]);
    else if (trilha) {
      if (id.v === ID.TRACK_NUMBER) trilha.numero = uint(b, ini, fim);
      else if (id.v === ID.CODEC_ID) trilha.codec = Buffer.from(b.subarray(ini, fim)).toString('latin1');
      else if (id.v === ID.CODEC_PRIVATE) trilha.privado = b.slice(ini, fim);
      else if (id.v === ID.CODEC_DELAY) trilha.atraso = uint(b, ini, fim);
      else if (id.v === ID.CHANNELS) trilha.canais = uint(b, ini, fim);
    }
    p = fim;
  }
  const opus = trilhas.find((t) => t.codec === 'A_OPUS');
  if (!opus) throw new Error('A gravação não veio em Opus.');
  const pacotes = [];
  for (const [ini, fim] of blocos) {
    const num = vint(b, ini, false); if (!num || num.v !== opus.numero) continue;
    const flags = b[ini + num.tam + 2];
    if (flags & 0x06) throw new Error('Gravação em formato inesperado (lacing).');
    const dados = b.slice(ini + num.tam + 3, fim);
    if (dados.length) pacotes.push(dados);
  }
  return { cabecalho: opus.privado, canais: opus.canais || 1, atraso: opus.atraso, pacotes };
}

// ---------- escrita do Ogg ----------
const TABELA_CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();
function crc(b) {
  let c = 0;
  for (let i = 0; i < b.length; i++) c = ((c << 8) ^ TABELA_CRC[((c >>> 24) ^ b[i]) & 0xff]) >>> 0;
  return c;
}

/** Quantas amostras (48 kHz) tem um pacote Opus, pelo byte TOC (RFC 6716, seção 3.1). */
function amostras(pacote) {
  const toc = pacote[0];
  const config = toc >> 3;
  let ms;
  if (config < 12) ms = [10, 20, 40, 60][config % 4];
  else if (config < 16) ms = [10, 20][config % 2];
  else ms = [2.5, 5, 10, 20][config % 4];
  const c = toc & 3;
  const quadros = c === 0 ? 1 : c < 3 ? 2 : (pacote[1] || 0) & 0x3f;
  return Math.round(quadros * ms * 48);
}

function pagina({ tipo, granulo, serie, seq, pacotes }) {
  const segs = [];
  for (const pk of pacotes) {
    let n = pk.length;
    while (n >= 255) { segs.push(255); n -= 255; }
    segs.push(n);
  }
  const corpo = pacotes.reduce((s, pk) => s + pk.length, 0);
  const b = Buffer.alloc(27 + segs.length + corpo);
  b.write('OggS', 0, 'latin1');
  b[4] = 0; b[5] = tipo;
  b.writeBigInt64LE(BigInt(granulo), 6);
  b.writeUInt32LE(serie, 14);
  b.writeUInt32LE(seq, 18);
  b[26] = segs.length;
  segs.forEach((s, i) => { b[27 + i] = s; });
  let p = 27 + segs.length;
  for (const pk of pacotes) { Buffer.from(pk.buffer, pk.byteOffset, pk.length).copy(b, p); p += pk.length; }
  b.writeUInt32LE(crc(b), 22);
  return b;
}

function opusHead(canais, preSkip) {
  const b = Buffer.alloc(19);
  b.write('OpusHead', 0, 'latin1');
  b[8] = 1; b[9] = canais;
  b.writeUInt16LE(preSkip, 10);
  b.writeUInt32LE(48000, 12);
  b.writeInt16LE(0, 16);
  b[18] = 0;
  return b;
}

/**
 * WebM (Opus) → OGG (Opus).
 * @param {Uint8Array} webm
 * @returns {{ bytes: Buffer, duracaoMs: number }}
 */
function webmParaOgg(webm) {
  const w = lerWebm(webm instanceof Uint8Array ? webm : new Uint8Array(webm));
  if (!w.pacotes.length) throw new Error('A gravação ficou vazia.');
  let head = w.cabecalho && w.cabecalho.length >= 19 && Buffer.from(w.cabecalho.subarray(0, 8)).toString('latin1') === 'OpusHead'
    ? Buffer.from(w.cabecalho) : opusHead(w.canais, Math.round((w.atraso || 0) * 48000 / 1e9));
  if (head[18] !== 0 && head.length < 21) head = opusHead(head[9] || 1, head.readUInt16LE(10));
  const preSkip = head.readUInt16LE(10);
  const vendor = Buffer.from('Urbano Norte', 'latin1');
  const tags = Buffer.alloc(8 + 4 + vendor.length + 4);
  tags.write('OpusTags', 0, 'latin1');
  tags.writeUInt32LE(vendor.length, 8);
  vendor.copy(tags, 12);
  tags.writeUInt32LE(0, 12 + vendor.length);

  const serie = (Math.random() * 0xffffffff) >>> 0;
  const paginas = [
    pagina({ tipo: 0x02, granulo: 0, serie, seq: 0, pacotes: [head] }),
    pagina({ tipo: 0x00, granulo: 0, serie, seq: 1, pacotes: [tags] }),
  ];
  let seq = 2;
  let granulo = 0;
  let lote = [];
  let segs = 0;
  const fechar = (ultima) => {
    paginas.push(pagina({ tipo: ultima ? 0x04 : 0x00, granulo, serie, seq: seq++, pacotes: lote }));
    lote = []; segs = 0;
  };
  w.pacotes.forEach((pk, i) => {
    const s = Math.floor(pk.length / 255) + 1;
    if (s > 255) throw new Error('Pacote de áudio grande demais.');
    if (segs + s > 255 || lote.length >= 50) fechar(false); // ~1 s por página
    lote.push(pk); segs += s;
    granulo += amostras(pk);
    if (i === w.pacotes.length - 1) fechar(true);
  });
  return { bytes: Buffer.concat(paginas), duracaoMs: Math.max(0, Math.round((granulo - preSkip) / 48)) };
}

module.exports = { webmParaOgg, amostras, crc };
