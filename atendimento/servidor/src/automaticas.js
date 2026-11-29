// Respostas automáticas do Atendimento: boas-vindas e ausência (fora do horário).
//
// - Boas-vindas: quando o cliente escreve pela primeira vez, ou volta depois de `diasSemFalar` dias sem escrever.
// - Ausência: quando o cliente escreve fora do horário de atendimento. Vai no máximo uma vez a cada 12 h por
//   contato, e não vai se a equipe respondeu nas últimas 2 h (conversa ainda em andamento).
// - Fora do horário, a ausência substitui as boas-vindas (o cliente recebe uma mensagem só).
// Nascem DESLIGADAS: o administrador liga e edita em Configurações (app) → Respostas automáticas.
// Responder dentro das 24 h depois da mensagem do cliente é gratuito na Meta (conversa de atendimento).

export const CHAVE = 'respostas_automaticas';
const DIA = 24 * 60 * 60 * 1000;
const FUSO_MS = -3 * 60 * 60 * 1000; // Rio Verde-GO: UTC-3 o ano todo (o Brasil não tem mais horário de verão)

export const PADRAO = Object.freeze({
  boasVindas: { ligada: false, texto: 'Olá, {nome}! 👋 Aqui é a Urbano Norte. Recebemos a sua mensagem e já vamos te responder.' },
  ausencia: { ligada: false, texto: 'Olá, {nome}! Recebemos a sua mensagem 💚 Vamos te responder assim que possível. Nosso horário de atendimento no escritório é de segunda a sexta, das 9h às 11h e das 14h às 17h.' },
  canais: { whatsapp: true, instagram: true },
  horario: { dias: [1, 2, 3, 4, 5], faixas: [['09:00', '11:00'], ['14:00', '17:00']] }, // 0 = domingo
  diasSemFalar: 14,
});

const copia = (o) => JSON.parse(JSON.stringify(o));
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutos = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

export async function ler(db) {
  const linha = await db.prepare('SELECT valor FROM ajustes WHERE chave = ?').bind(CHAVE).first();
  if (!linha) return copia(PADRAO);
  try { return { ...copia(PADRAO), ...JSON.parse(linha.valor) }; } catch { return copia(PADRAO); }
}

/** Confere o que veio do app; devolve { ok, cfg } ou { ok: false, erro }. */
export function validar(entrada) {
  const e = entrada && typeof entrada === 'object' ? entrada : {};
  const cfg = copia(PADRAO);
  for (const tipo of ['boasVindas', 'ausencia']) {
    const t = e[tipo] || {};
    cfg[tipo].ligada = Boolean(t.ligada);
    cfg[tipo].texto = String(t.texto ?? '').trim();
    const nome = tipo === 'boasVindas' ? 'boas-vindas' : 'ausência';
    if (cfg[tipo].ligada && !cfg[tipo].texto) return { ok: false, erro: `Escreva a mensagem de ${nome} ou desligue-a.` };
    if (cfg[tipo].texto.length > 1000) return { ok: false, erro: `A mensagem de ${nome} passa de 1000 caracteres.` };
  }
  cfg.canais = { whatsapp: Boolean(e.canais?.whatsapp), instagram: Boolean(e.canais?.instagram) };
  const dias = [...new Set((e.horario?.dias || []).map(Number))].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort();
  const faixas = (e.horario?.faixas || []).map((f) => [String(f?.[0] || ''), String(f?.[1] || '')]);
  if (faixas.length > 4) return { ok: false, erro: 'Use no máximo 4 faixas de horário.' };
  for (const [ini, fim] of faixas) {
    if (!HORA.test(ini) || !HORA.test(fim)) return { ok: false, erro: 'Horário inválido: use o formato 09:00.' };
    if (minutos(fim) <= minutos(ini)) return { ok: false, erro: `No horário ${ini}–${fim}, o fim precisa ser depois do começo.` };
  }
  if (cfg.ausencia.ligada && (!dias.length || !faixas.length)) return { ok: false, erro: 'Para a mensagem de ausência, marque os dias e o horário de atendimento.' };
  cfg.horario = { dias, faixas };
  const d = Number(e.diasSemFalar);
  cfg.diasSemFalar = Number.isInteger(d) && d >= 1 && d <= 90 ? d : PADRAO.diasSemFalar;
  return { ok: true, cfg };
}

export async function salvar(db, cfg, quem) {
  await db.prepare(`INSERT INTO ajustes (chave, valor, atualizado_em, atualizado_por) VALUES (?, ?, ?, ?)
                    ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor, atualizado_em = excluded.atualizado_em, atualizado_por = excluded.atualizado_por`)
    .bind(CHAVE, JSON.stringify(cfg), Date.now(), quem || null).run();
}

/** Está dentro do horário de atendimento (hora de Rio Verde)? */
export function dentroDoHorario(horario, quando = Date.now()) {
  const local = new Date(quando + FUSO_MS);
  if (!horario.dias.includes(local.getUTCDay())) return false;
  const m = local.getUTCHours() * 60 + local.getUTCMinutes();
  return horario.faixas.some(([ini, fim]) => m >= minutos(ini) && m < minutos(fim));
}

// Tipos que não pedem resposta automática: reação, clique em botão de campanha, avisos do sistema.
const IGNORAR = new Set(['reaction', 'button', 'system', 'unsupported', 'story_mention']);

/**
 * Qual resposta automática mandar (ou null).
 * antes: { existia, ultimaEntradaEm, autoEm, ultimaSaidaHumanaEm } — a conversa ANTES desta mensagem.
 */
export function decidir(cfg, { canal, tipo, antes, quando = Date.now() }) {
  if (!cfg.canais[canal] || IGNORAR.has(tipo)) return null;
  const nova = !antes.existia || !antes.ultimaEntradaEm || quando - antes.ultimaEntradaEm > cfg.diasSemFalar * DIA;
  const dentro = dentroDoHorario(cfg.horario, quando);
  if (!dentro && cfg.ausencia.ligada) {
    const recente = antes.autoEm && quando - antes.autoEm < 12 * 60 * 60 * 1000;
    const equipeFalando = antes.ultimaSaidaHumanaEm && quando - antes.ultimaSaidaHumanaEm < 2 * 60 * 60 * 1000;
    return recente || equipeFalando ? null : 'ausencia';
  }
  return nova && cfg.boasVindas.ligada ? 'boasVindas' : null;
}

/** Troca {nome} pelo primeiro nome do cliente; sem nome, tira o {nome} e a vírgula antes dele. */
export function preencher(texto, nome) {
  const primeiro = limparNome(nome).split(/\s+/)[0] || '';
  return primeiro ? texto.replaceAll('{nome}', primeiro) : texto.replace(/,?\s*\{nome\}/g, '').replace(/^\s*[,!]\s*/, '');
}

/**
 * Nome "com fonte diferente" (𝓟𝓮́𝓻𝓸𝓵𝓪, 𝐉𝐨𝐧𝐲𝐬𝐨𝐧, Ｊｏãｏ): são símbolos do Unicode que só parecem letras.
 * A normalização NFKC troca pelas letras normais (Pérola, Jonyson, João), para a lista, a busca e o {nome}.
 */
export function limparNome(nome) {
  return String(nome || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
}
