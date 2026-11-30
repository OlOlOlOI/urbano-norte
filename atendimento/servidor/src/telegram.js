// Avisos no celular pelo Telegram: quando um cliente escreve, o bot da empresa avisa quem ligou o Telegram.
//
// Segredo: TELEGRAM_TOKEN (o token que o @BotFather dá ao criar o bot). Sem ele, tudo aqui fica desligado.
// Ligação de cada pessoa: o app pede um código (/api/telegram/codigo) e abre t.me/<bot>?start=<código>; a pessoa
// toca em "Começar" e o Telegram manda "/start <código>" para /telegram, que liga aquele chat à conta dela.
// Modos: 'ninguem' (padrão: só quando ninguém da equipe está com o app aberto) ou 'sempre'.
// A mesma conversa avisa no máximo uma vez a cada 5 minutos (cliente que manda várias mensagens seguidas).
// Responder pelo Telegram: a pessoa usa "Responder" no aviso (tabela telegram_avisos diz de qual conversa ele é) e
// escreve, grava um áudio de voz ou manda foto; o servidor envia ao cliente como se fosse pelo app, com o nome dela.
// "/ultimas" respondendo a um aviso mostra as últimas mensagens da conversa.

const API = 'https://api.telegram.org';
const CODIGO_MS = 15 * 60 * 1000;
const APP_ABERTO_MS = 90 * 1000; // o app confere o servidor a cada 20 s
const INTERVALO_MS = 5 * 60 * 1000;
const IGNORAR = new Set(['reaction', 'button', 'system', 'unsupported', 'story_mention']);
const AVISOS_DIAS = 7; // por quanto tempo dá para responder a um aviso antigo
const FUSO_MS = -3 * 60 * 60 * 1000;
const RODAPE = '↩️ Responda esta mensagem para falar com o cliente.';
const agora = () => Date.now();

export const ligado = (env) => Boolean(env.TELEGRAM_TOKEN);

async function bot(env, metodo, corpo) {
  const r = await fetch(`${API}/bot${env.TELEGRAM_TOKEN}/${metodo}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo || {}),
  });
  let d = null;
  try { d = await r.json(); } catch { /* sem JSON */ }
  return d && d.ok ? { ok: true, dados: d.result } : { ok: false, codigo: d && d.error_code, erro: (d && d.description) || `Telegram respondeu ${r.status}` };
}

/** Senha que o Telegram manda em cada aviso para /telegram (derivada do token: não precisa de outro segredo). */
export async function segredoWebhook(env) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`webhook:${env.TELEGRAM_TOKEN}`));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 48);
}

export const enviar = (env, chatId, texto, responderA) => bot(env, 'sendMessage', {
  chat_id: chatId, text: texto, disable_web_page_preview: true,
  ...(responderA ? { reply_parameters: { message_id: responderA, allow_sending_without_reply: true } } : {}),
});

/** Guarda que esta mensagem do bot é da conversa waId (para a pessoa responder a ela). */
async function ligarAviso(db, chatId, r, waId) {
  if (!r.ok || !r.dados || !r.dados.message_id) return;
  await db.batch([
    db.prepare('INSERT OR REPLACE INTO telegram_avisos (chat_id, msg_id, wa_id, criado_em) VALUES (?, ?, ?, ?)').bind(String(chatId), r.dados.message_id, waId, agora()),
    db.prepare('DELETE FROM telegram_avisos WHERE criado_em < ?').bind(agora() - AVISOS_DIAS * 24 * 60 * 60 * 1000),
  ]);
}

/** Baixa um arquivo que a pessoa mandou ao bot (áudio, foto) e devolve em base64. */
async function baixarDoTelegram(env, fileId) {
  const f = await bot(env, 'getFile', { file_id: fileId });
  if (!f.ok || !f.dados.file_path) throw new Error('Não deu para pegar o arquivo no Telegram.');
  const r = await fetch(`${API}/file/bot${env.TELEGRAM_TOKEN}/${f.dados.file_path}`);
  if (!r.ok) throw new Error('Não deu para baixar o arquivo do Telegram.');
  const bytes = new Uint8Array(await r.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const horaLocal = (ms) => { const d = new Date(ms + FUSO_MS); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; };
const RESUMO = { image: '📷 Foto', audio: '🎤 Áudio', video: '🎬 Vídeo', document: '📄 Documento', sticker: 'Figurinha', location: '📍 Localização', contacts: '👤 Contato', share: '🔗 Publicação' };

async function ultimas(db, waId, quem) {
  const { results } = await db.prepare('SELECT direcao, tipo, texto, operador, criada_em FROM mensagens WHERE wa_id = ? ORDER BY criada_em DESC, rowid DESC LIMIT 8').bind(waId).all();
  if (!results || !results.length) return `Conversa com ${quem}: ainda sem mensagens.`;
  const linhas = results.reverse().map((m) => {
    const quemFalou = m.direcao === 'entrada' ? quem.split(' ')[0] : (m.operador || 'Equipe').split(' ')[0];
    let t = String(m.texto || '').replace(/\s+/g, ' ').trim();
    if (t.length > 160) t = t.slice(0, 159) + '…';
    const midia = RESUMO[m.tipo];
    return `${horaLocal(m.criada_em)} ${m.direcao === 'entrada' ? '👤' : '💚'} ${quemFalou}: ${[midia, t].filter(Boolean).join(' ') || '(mensagem)'}`;
  });
  return `Últimas mensagens com ${quem}:\n\n${linhas.join('\n')}\n\n${RODAPE}`;
}

/** Garante que o Telegram manda as mensagens do bot para este servidor e devolve o @ do bot. */
async function prepararBot(env, origem) {
  const eu = await bot(env, 'getMe');
  if (!eu.ok) throw new Error(eu.codigo === 401 ? 'O token do Telegram não vale (confira o TELEGRAM_TOKEN).' : eu.erro);
  const w = await bot(env, 'setWebhook', { url: `${origem}/telegram`, secret_token: await segredoWebhook(env), allowed_updates: ['message'] });
  if (!w.ok) throw new Error(`Não deu para ligar o bot ao servidor: ${w.erro}`);
  return eu.dados.username;
}

/** Código de uso único para ligar o Telegram desta pessoa. */
export async function gerarCodigo(db, env, conta, origem) {
  const usuario = await prepararBot(env, origem);
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const codigo = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  await db.batch([
    db.prepare('DELETE FROM telegram_codigos WHERE usuario_id = ? OR expira_em < ?').bind(conta.id, agora()),
    db.prepare('INSERT INTO telegram_codigos (codigo, usuario_id, expira_em) VALUES (?, ?, ?)').bind(codigo, conta.id, agora() + CODIGO_MS),
  ]);
  return { bot: usuario, link: `https://t.me/${usuario}?start=${codigo}` };
}

export async function situacao(db, env, conta) {
  const t = await db.prepare('SELECT modo, ligado_em FROM telegram WHERE usuario_id = ?').bind(conta.id).first();
  return { disponivel: ligado(env), ligado: Boolean(t), modo: t ? t.modo : 'ninguem', ligadoEm: t ? t.ligado_em : null };
}

export async function mudar(db, conta, { modo, desligar } = {}) {
  if (desligar) { await db.prepare('DELETE FROM telegram WHERE usuario_id = ?').bind(conta.id).run(); return; }
  if (!['ninguem', 'sempre'].includes(modo)) throw new Error('Escolha quando avisar.');
  await db.prepare('UPDATE telegram SET modo = ? WHERE usuario_id = ?').bind(modo, conta.id).run();
}

export async function testar(db, env, conta) {
  const t = await db.prepare('SELECT chat_id FROM telegram WHERE usuario_id = ?').bind(conta.id).first();
  if (!t) throw new Error('Ligue o seu Telegram primeiro.');
  const r = await enviar(env, t.chat_id, `🔔 Teste: é assim que chegam os avisos do Atendimento da Urbano Norte, ${conta.nome.split(' ')[0]}.`);
  if (!r.ok) throw new Error(r.erro);
}

/** Mensagem que o Telegram entrega ao bot (POST /telegram). */
export async function receber(db, env, update, acoes = {}) {
  const m = update && update.message;
  if (!m || !m.chat || m.chat.type !== 'private') return;
  const chat = String(m.chat.id);
  const texto = String(m.text || '').trim();
  const inicio = /^\/start(?:\s+([a-f0-9]{24}))?$/i.exec(texto);
  if (inicio && inicio[1]) {
    const c = await db.prepare(`SELECT c.usuario_id, u.nome FROM telegram_codigos c JOIN usuarios u ON u.id = c.usuario_id
                                WHERE c.codigo = ? AND c.expira_em > ? AND u.ativo = 1`).bind(inicio[1].toLowerCase(), agora()).first();
    if (!c) { await enviar(env, chat, 'Esse link venceu ou já foi usado. No app da Urbano Norte, abra Configurações → Avisos no celular e toque em "Ligar meu Telegram" de novo.'); return; }
    await db.batch([
      db.prepare('DELETE FROM telegram WHERE chat_id = ?').bind(chat), // um celular = uma pessoa
      db.prepare(`INSERT INTO telegram (usuario_id, chat_id, modo, ligado_em) VALUES (?, ?, 'ninguem', ?)
                  ON CONFLICT(usuario_id) DO UPDATE SET chat_id = excluded.chat_id, ligado_em = excluded.ligado_em`).bind(c.usuario_id, chat, agora()),
      db.prepare('DELETE FROM telegram_codigos WHERE codigo = ?').bind(inicio[1].toLowerCase()),
    ]);
    await enviar(env, chat, `Pronto, ${c.nome.split(' ')[0]}! ✅ Você vai receber aqui os avisos de mensagens novas do Atendimento da Urbano Norte.\n\nPara parar, mande /parar.`);
    return;
  }
  if (/^\/parar$/i.test(texto)) {
    const r = await db.prepare('DELETE FROM telegram WHERE chat_id = ?').bind(chat).run();
    await enviar(env, chat, r.meta && r.meta.changes ? 'Pronto, os avisos foram desligados. Para ligar de novo, use o app.' : 'Este Telegram não estava recebendo avisos.');
    return;
  }
  const pessoa = await db.prepare('SELECT u.nome FROM telegram t JOIN usuarios u ON u.id = t.usuario_id WHERE t.chat_id = ? AND u.ativo = 1').bind(chat).first();
  if (!pessoa) { await enviar(env, chat, 'Este bot só avisa a equipe da Urbano Norte sobre mensagens novas no Atendimento.'); return; }
  const alvo = m.reply_to_message
    ? await db.prepare('SELECT a.wa_id, COALESCE(c.apelido, c.nome, c.usuario) AS quem FROM telegram_avisos a LEFT JOIN conversas c ON c.wa_id = a.wa_id WHERE a.chat_id = ? AND a.msg_id = ?').bind(chat, m.reply_to_message.message_id).first()
    : null;
  if (!alvo) {
    await enviar(env, chat, m.reply_to_message
      ? 'Essa mensagem não é de nenhuma conversa (ou é de mais de 7 dias atrás). Responda um aviso 💬 de cliente.'
      : 'Para falar com um cliente, toque e segure o aviso 💬 dele (ou deslize para o lado) e escolha "Responder". Dá para mandar texto, áudio de voz ou foto.\n\nRespondendo um aviso com /ultimas, você vê as últimas mensagens da conversa.');
    return;
  }
  const waId = alvo.wa_id;
  const quem = alvo.quem || (waId.startsWith('ig_') ? 'Cliente do Instagram' : '+' + waId);
  if (/^\/ultimas$/i.test(texto)) { await ligarAviso(db, chat, await enviar(env, chat, await ultimas(db, waId, quem), m.message_id), waId); return; }

  let r;
  try {
    if (m.voice) {
      if (m.voice.file_size > 16 * 1024 * 1024) throw new Error('O áudio passa de 16 MB.');
      r = await acoes.enviarArquivo(waId, { nome: 'audio.ogg', tipo: 'audio/ogg', base64: await baixarDoTelegram(env, m.voice.file_id) }, pessoa.nome);
    } else if (m.photo && m.photo.length) {
      const foto = [...m.photo].filter((p) => !p.file_size || p.file_size <= 5 * 1024 * 1024).pop();
      if (!foto) throw new Error('A foto passa de 5 MB.');
      r = await acoes.enviarArquivo(waId, { nome: 'foto.jpg', tipo: 'image/jpeg', base64: await baixarDoTelegram(env, foto.file_id), legenda: m.caption || '' }, pessoa.nome);
    } else if (texto) {
      if (texto.length > 4096) throw new Error('A mensagem passou de 4096 caracteres.');
      r = await acoes.enviarTexto(waId, texto, pessoa.nome);
    } else {
      throw new Error('Por aqui dá para responder com texto, áudio de voz (o microfone do Telegram) ou foto.');
    }
  } catch (e) { r = { ok: false, erro: String((e && e.message) || e) }; }
  if (!r || !r.ok) { await enviar(env, chat, `⚠️ Não foi enviado para ${quem}: ${(r && r.erro) || 'erro desconhecido.'}`, m.message_id); return; }
  // respondeu: a próxima mensagem do cliente já avisa (sem esperar os 5 minutos) e a conversa fica lida
  await db.prepare('UPDATE conversas SET tg_em = NULL, nao_lidas = 0 WHERE wa_id = ?').bind(waId).run();
  await ligarAviso(db, chat, await enviar(env, chat, `✅ Enviado para ${quem}.`, m.message_id), waId);
}

/** Cliente escreveu: avisa no Telegram quem quer saber (chamado pelo webhook da Meta). */
export async function avisarMensagem(db, env, { waId, tipo, texto, canal, nome }) {
  if (!ligado(env) || IGNORAR.has(tipo)) return 0;
  const t = agora();
  const conv = await db.prepare('SELECT tg_em FROM conversas WHERE wa_id = ?').bind(waId).first();
  if (conv && conv.tg_em && t - conv.tg_em < INTERVALO_MS) return 0;
  const aberto = await db.prepare('SELECT COUNT(*) AS n FROM usuarios WHERE ativo = 1 AND visto_em > ?').bind(t - APP_ABERTO_MS).first();
  const alguemNoApp = Number(aberto && aberto.n) > 0;
  const { results } = await db.prepare(`SELECT t.usuario_id, t.chat_id, t.modo FROM telegram t JOIN usuarios u ON u.id = t.usuario_id WHERE u.ativo = 1`).all();
  const para = (results || []).filter((p) => p.modo === 'sempre' || !alguemNoApp);
  if (!para.length) return 0;
  const previa = String(texto || '').replace(/\s+/g, ' ').trim();
  const msg = `💬 ${nome || 'Cliente'} (${canal === 'instagram' ? 'Instagram' : 'WhatsApp'})\n${previa ? (previa.length > 200 ? previa.slice(0, 199) + '…' : previa) : '(foto, áudio ou arquivo)'}\n\n${RODAPE}`;
  let enviados = 0;
  for (const p of para) {
    const r = await enviar(env, p.chat_id, msg);
    if (r.ok) { enviados++; await ligarAviso(db, p.chat_id, r, waId); }
    else if (r.codigo === 403) await db.prepare('DELETE FROM telegram WHERE usuario_id = ?').bind(p.usuario_id).run(); // bloqueou o bot
  }
  await db.prepare('UPDATE conversas SET tg_em = ? WHERE wa_id = ?').bind(t, waId).run();
  return enviados;
}

/** O app aberto confere o servidor a cada 20 s: guarda quando cada pessoa foi vista (no máximo 1 gravação a cada 30 s). */
export async function marcarVisto(db, conta) {
  await db.prepare('UPDATE usuarios SET visto_em = ? WHERE id = ? AND (visto_em IS NULL OR visto_em < ?)').bind(agora(), conta.id, agora() - 30 * 1000).run();
}
