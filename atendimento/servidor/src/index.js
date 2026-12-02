// Atendimento Urbano Norte — servidor na nuvem (Cloudflare Worker + banco D1).
//
// Fica no ar o tempo todo para:
//   1. receber da Meta (webhook) as mensagens dos clientes e os avisos de entregue/lido/falhou;
//   2. guardar tudo no banco;
//   3. servir o app do escritório (aba Atendimento): listar conversas, mensagens, responder, abrir mídia.
//
// Segredos (configurados com `npx wrangler secret put NOME`, nunca no código):
//   APP_SECRET      chave secreta do app da Meta — confere a assinatura de cada webhook
//   VERIFY_TOKEN    palavra combinada com a Meta na hora de cadastrar o webhook
//   WHATSAPP_TOKEN  token de acesso permanente (usuário do sistema) para responder pela API
//   CHAVE_APP       chave de instalação: só serve para criar a PRIMEIRA conta (administrador). Depois, cada pessoa
//                   entra com o próprio usuário e senha (src/contas.js)
// Variável comum (wrangler.toml): PHONE_NUMBER_ID
//
// Instagram (opcional — só mensagens diretas):
//   IG_TOKEN        token com instagram_manage_messages. Apps novos da Meta usam o "login unificado":
//                   token de usuário do sistema (não vence) e chamadas em graph.facebook.com
//   IG_ID           (wrangler.toml) ID da conta do Instagram da empresa — com ele, usa graph.facebook.com/{IG_ID}
//                   sem ele, usa a API antiga graph.instagram.com/me (login do Instagram)
//   IG_APP_SECRET   chave secreta do app do Instagram, se for diferente da APP_SECRET (confere a assinatura)

import * as contas from './contas.js';
import * as automaticas from './automaticas.js';
import * as telegram from './telegram.js';

const GRAPH = 'https://graph.facebook.com/v27.0';
const GRAPH_IG = 'https://graph.instagram.com/v27.0';
const ehInstagram = (contato) => String(contato).startsWith('ig_');
const JANELA_MS = 24 * 60 * 60 * 1000;
// Os arquivos da Meta (lookaside.fbsbx.com) exigem um navegador conhecido; sem isso devolvem uma página de erro.
const NAVEGADOR = 'Mozilla/5.0 (compatible; AtendimentoUrbanoNorte/1.0)';
// Conversas resolvidas somem da lista depois deste tempo sem novidade (continuam no banco: a busca acha, e se o cliente escrever de novo ela volta)
const ESCONDER_RESOLVIDAS_MS = 3 * 24 * 60 * 60 * 1000;

// ---------- utilidades ----------
const json = (dados, status = 200) => new Response(JSON.stringify(dados), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
const erro = (status, mensagem) => json({ ok: false, erro: mensagem }, status);
const agora = () => Date.now();

function igualSeguro(a, b) {
  const x = new TextEncoder().encode(String(a ?? ''));
  const y = new TextEncoder().encode(String(b ?? ''));
  let dif = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) dif |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return dif === 0;
}

async function hmacHex(segredo, corpo) {
  const chave = await crypto.subtle.importKey('raw', new TextEncoder().encode(segredo), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const assinatura = await crypto.subtle.sign('HMAC', chave, corpo);
  return [...new Uint8Array(assinatura)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Confere o cabeçalho X-Hub-Signature-256 da Meta. */
export async function assinaturaValida(segredo, corpoBytes, cabecalho) {
  if (!segredo || !cabecalho || !cabecalho.startsWith('sha256=')) return false;
  return igualSeguro(await hmacHex(segredo, corpoBytes), cabecalho.slice(7));
}

const STATUS = { sent: 'enviada', delivered: 'entregue', read: 'lida', failed: 'falhou' };
const ORDEM = { recebida: 0, enviada: 1, entregue: 2, lida: 3, falhou: 4 };

const ERROS_META = {
  131047: 'Passaram mais de 24 h desde a última mensagem do cliente. Agora só dá para enviar um modelo aprovado.',
  130497: 'A Meta bloqueia envio de número estrangeiro para celulares do Brasil.',
  131026: 'A mensagem não pôde ser entregue (o número pode não ter WhatsApp).',
  131030: 'Este número não está na lista de destinatários do número de teste.',
  131049: 'A Meta segurou a mensagem para não cansar o cliente com muitas mensagens de empresas.',
  190: 'O token do WhatsApp no servidor venceu ou é inválido.',
};
const explicar = (e) => (e && (ERROS_META[e.code] || `${e.title || e.message || 'Erro da Meta'} [código ${e.code}]`)) || 'Erro desconhecido';

/** Texto curto que representa a mensagem na lista de conversas. */
function resumoDe(tipo, texto) {
  if (texto) return texto.slice(0, 120);
  return { image: '📷 Foto', audio: '🎤 Áudio', video: '🎬 Vídeo', document: '📄 Documento', sticker: 'Figurinha', location: '📍 Localização', contacts: '👤 Contato', story_mention: '📣 Mencionou vocês no Story', share: '🔗 Compartilhou uma publicação' }[tipo] || 'Mensagem';
}

/** Converte uma mensagem do webhook da Meta para a nossa tabela. */
export function lerMensagemMeta(m) {
  const tipo = m.type || 'desconhecido';
  let texto = null; let midia = null;
  switch (tipo) {
    case 'text': texto = (m.text && m.text.body) ?? null; break;
    case 'image': case 'video': case 'audio': case 'document': case 'sticker': {
      const d = m[tipo] || {};
      midia = { id: d.id, mime: d.mime_type, nome: d.filename || null };
      texto = d.caption || null;
      break;
    }
    case 'location': {
      const l = m.location || {};
      texto = [l.name, l.address, `https://maps.google.com/?q=${l.latitude},${l.longitude}`].filter(Boolean).join(' — ');
      break;
    }
    case 'contacts': texto = (m.contacts || []).map((c) => [c.name && c.name.formatted_name, ...(c.phones || []).map((p) => p.phone)].filter(Boolean).join(' ')).join('\n'); break;
    case 'button': texto = (m.button && m.button.text) ?? null; break; // botão de resposta rápida de um modelo (ex.: "Não quero receber")
    case 'interactive': {
      const i = m.interactive || {};
      texto = (i.button_reply && i.button_reply.title) || (i.list_reply && i.list_reply.title) || null;
      break;
    }
    case 'reaction': texto = m.reaction && m.reaction.emoji ? `Reagiu com ${m.reaction.emoji}` : null; break;
    default: texto = null;
  }
  const botao = tipo === 'button' && m.button ? m.button.payload || null : null;
  return { id: m.id, waId: m.from, tipo, texto, midia, botao, quando: Number(m.timestamp) * 1000 || agora() };
}

// Botão "Não quero receber" das campanhas do Disparo (disparo/src/core/modelo-meta.js: PAYLOAD_SAIR).
const PAYLOAD_SAIR = 'SAIR_UN';
const RESPOSTA_SAIR = 'Pronto! Você não vai mais receber as nossas mensagens de campanha. Se precisar falar com a Urbano Norte, é só escrever aqui. 💚';
export const pediuParaSair = (msg) => msg.tipo === 'button' && (msg.botao === PAYLOAD_SAIR || /^\s*n[ãa]o quero receber\s*$/i.test(msg.texto || ''));

// ---------- banco ----------
async function salvarEntrada(db, msg, nomePerfil, { canal = 'whatsapp', usuario = null } = {}) {
  const t = agora();
  const nome = automaticas.limparNome(nomePerfil); // letras "de fonte diferente" viram letras normais
  const ja = await db.prepare('SELECT id FROM mensagens WHERE id = ?').bind(msg.id).first();
  if (ja) return false; // a Meta pode reenviar o mesmo webhook
  await db.batch([
    db.prepare(`INSERT INTO mensagens (id, wa_id, direcao, tipo, texto, midia_id, midia_mime, midia_nome, midia_url, status, criada_em, atualizada_em)
                VALUES (?, ?, 'entrada', ?, ?, ?, ?, ?, ?, 'recebida', ?, ?)`)
      .bind(msg.id, msg.waId, msg.tipo, msg.texto ?? null, msg.midia?.id ?? null, msg.midia?.mime ?? null, msg.midia?.nome ?? null, msg.midia?.url ?? null, msg.quando, t),
    db.prepare(`INSERT INTO conversas (wa_id, canal, nome, usuario, previa, ultima_msg_em, ultima_entrada_em, nao_lidas, estado, atualizada_em)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'aberta', ?)
                ON CONFLICT(wa_id) DO UPDATE SET
                  nome = COALESCE(excluded.nome, conversas.nome),
                  usuario = COALESCE(excluded.usuario, conversas.usuario),
                  previa = excluded.previa,
                  ultima_msg_em = MAX(conversas.ultima_msg_em, excluded.ultima_msg_em),
                  ultima_entrada_em = MAX(COALESCE(conversas.ultima_entrada_em, 0), excluded.ultima_entrada_em),
                  nao_lidas = conversas.nao_lidas + 1,
                  estado = 'aberta',
                  atualizada_em = excluded.atualizada_em`)
      .bind(msg.waId, canal, nome || null, usuario || null, resumoDe(msg.tipo, msg.texto), msg.quando, msg.quando, t),
  ]);
  return true;
}

// ---------- respostas automáticas (src/automaticas.js) ----------
/** Como estava a conversa antes desta mensagem (para decidir boas-vindas/ausência). */
async function estadoAntes(db, waId) {
  const c = await db.prepare('SELECT ultima_entrada_em, auto_em, nome, apelido FROM conversas WHERE wa_id = ?').bind(waId).first();
  if (!c) return { existia: false };
  const s = await db.prepare("SELECT MAX(criada_em) em FROM mensagens WHERE wa_id = ? AND direcao = 'saida' AND COALESCE(operador, '') NOT IN ('Resposta automática', 'Automático')").bind(waId).first();
  return { existia: true, ultimaEntradaEm: c.ultima_entrada_em, autoEm: c.auto_em, ultimaSaidaHumanaEm: s && s.em };
}

/** Aviso no celular (Telegram) de quem pediu. Falha aqui nunca atrapalha o recebimento. */
async function avisarCelular(db, env, msg, canal) {
  try {
    if (!telegram.ligado(env)) return;
    const c = await db.prepare('SELECT COALESCE(apelido, nome, usuario) AS quem FROM conversas WHERE wa_id = ?').bind(msg.waId).first();
    const quem = (c && c.quem) || (ehInstagram(msg.waId) ? 'Cliente do Instagram' : '+' + msg.waId);
    await telegram.avisarMensagem(db, env, { waId: msg.waId, tipo: msg.tipo, texto: msg.texto, canal, nome: quem });
  } catch (e) { console.error('[telegram] aviso', e); }
}

async function responderAutomatico(db, env, msg, canal, antes) {
  try {
    const cfg = await automaticas.ler(db);
    const qual = automaticas.decidir(cfg, { canal, tipo: msg.tipo, antes, quando: agora() });
    if (!qual) return;
    const c = await db.prepare('SELECT nome FROM conversas WHERE wa_id = ?').bind(msg.waId).first();
    const texto = automaticas.preencher(cfg[qual].texto, c && c.nome);
    const r = await enviarTexto(env, db, msg.waId, texto, 'Resposta automática');
    if (r.status === 200) await db.prepare('UPDATE conversas SET auto_em = ? WHERE wa_id = ?').bind(agora(), msg.waId).run();
    else console.error('[resposta automática]', r.status, await r.text());
  } catch (e) { console.error('[resposta automática]', e); }
}

// ---------- Instagram (mensagens diretas) ----------
const TIPO_IG = { image: 'image', audio: 'audio', video: 'video', file: 'document', story_mention: 'story_mention', share: 'share', ig_reel: 'share', reel: 'share', ig_post: 'share', animated_image: 'image' };

/** Converte um evento "messaging" do webhook do Instagram para a nossa tabela. */
export function lerMensagemInstagram(ev, contato) {
  const m = ev.message || {};
  const anexo = (m.attachments || [])[0];
  const tipo = anexo ? (TIPO_IG[anexo.type] || 'document') : 'text';
  let texto = m.text ?? null;
  let midia = null;
  if (anexo) {
    const url = anexo.payload && anexo.payload.url;
    if (tipo === 'story_mention') {
      texto = texto || 'Mencionou vocês no Story';
      if (url) midia = { id: `${m.mid}_0`.replace(/[^\w-]/g, '').slice(-120), url, mime: null, nome: null };
    }
    else if (tipo === 'share') texto = [texto, url].filter(Boolean).join(' ') || null;
    else if (url) midia = { id: `${m.mid}_0`.replace(/[^\w-]/g, '').slice(-120), url, mime: { image: 'image/jpeg', audio: 'audio/mp4', video: 'video/mp4' }[tipo] || null, nome: null };
    // foto/vídeo de visualização única (sem "manter na conversa"): o Instagram não manda o arquivo para sistemas de fora
    else texto = texto || '📷 Foto ou vídeo temporário (visualização única): o Instagram só mostra no próprio app do Instagram.';
  }
  if (m.reply_to && m.reply_to.story) texto = `↩ Respondeu ao seu Story${texto ? ': ' + texto : ''}`;
  const ts = Number(ev.timestamp) || 0;
  return { id: m.mid, waId: contato, tipo, texto, midia, quando: ts ? (ts < 1e12 ? ts * 1000 : ts) : agora() };
}

async function perfilInstagram(env, igsid) {
  if (!env || !env.IG_TOKEN) return {};
  try {
    const pagina = await paginaDoInstagram(env);
    const base = pagina || (await idDoInstagram(env)) ? GRAPH : GRAPH_IG;
    const r = await fetch(`${base}/${igsid}?fields=name,username`, { headers: { Authorization: `Bearer ${pagina ? pagina.token : env.IG_TOKEN}` } });
    const d = await r.json();
    return r.ok ? { nome: d.name || null, usuario: d.username || null } : {};
  } catch { return {}; }
}

const JANELA_ECO_MS = 2 * 60 * 1000;
async function mandadaPeloAtendimento(db, contato, msg) {
  if (msg.texto == null) return false;
  return !!(await db.prepare(`SELECT id FROM mensagens WHERE wa_id = ? AND direcao = 'saida' AND texto = ?
                              AND COALESCE(operador, '') <> 'pelo app do Instagram' AND criada_em >= ? LIMIT 1`)
    .bind(contato, msg.texto, agora() - JANELA_ECO_MS).first());
}

async function processarInstagram(db, corpo, env) {
  let novas = 0;
  for (const entrada of corpo.entry || []) {
    const contaEmpresa = String(entrada.id || '');
    // A Meta manda as DMs em dois formatos: entry[].messaging[] e entry[].changes[] {field: 'messages', value: {...}}
    const eventos = [...(entrada.messaging || []), ...(entrada.changes || []).filter((c) => /^(messages|messaging_seen|message_reactions)$/.test(c.field)).map((c) => c.value || {})];
    for (const ev of eventos) {
      const eco = Boolean(ev.message && ev.message.is_echo) || String(ev.sender && ev.sender.id) === contaEmpresa;
      const cliente = String(eco ? ev.recipient && ev.recipient.id : ev.sender && ev.sender.id);
      if (!cliente || cliente === 'undefined') continue;
      const contato = `ig_${cliente}`;
      if (ev.read) {
        await db.prepare("UPDATE mensagens SET status = 'lida', atualizada_em = ? WHERE wa_id = ? AND direcao = 'saida' AND status IN ('enviada', 'entregue')").bind(agora(), contato).run();
        continue;
      }
      if (ev.reaction) {
        if (ev.reaction.action === 'react' && !eco) {
          const msg = { id: `${ev.reaction.mid}_reacao_${ev.timestamp}`, waId: contato, tipo: 'reaction', texto: `Reagiu com ${ev.reaction.emoji || '❤️'}`, midia: null, quando: Number(ev.timestamp) || agora() };
          // a conversa pode começar por uma reação (a uma mensagem mandada pelo app do Instagram): busca o nome também
          const temNome = await db.prepare('SELECT nome FROM conversas WHERE wa_id = ?').bind(contato).first();
          const perfil = temNome && temNome.nome ? {} : await perfilInstagram(env, cliente);
          if (await salvarEntrada(db, msg, perfil.nome, { canal: 'instagram', usuario: perfil.usuario })) novas++;
        }
        continue;
      }
      if (!ev.message || !ev.message.mid || ev.message.is_deleted) continue;
      const msg = lerMensagemInstagram(ev, contato);
      // menções em Stories não entram no Atendimento (decisão da empresa: só mensagens de verdade)
      if (msg.tipo === 'story_mention') continue;
      if (eco) {
        // mensagem mandada pelo app do Instagram no celular (as do Atendimento já estão gravadas)
        const ja = await db.prepare('SELECT id FROM mensagens WHERE id = ?').bind(msg.id).first();
        if (ja) continue;
        // O eco do que o próprio Atendimento mandou chega com outro código (a Meta usa um formato no envio e outro no
        // eco): mesma conversa, mesmo texto, há menos de 2 minutos = a mesma mensagem, não grava de novo.
        if (await mandadaPeloAtendimento(db, contato, msg)) continue;
        const t = agora();
        await db.batch([
          db.prepare(`INSERT INTO mensagens (id, wa_id, direcao, tipo, texto, midia_id, midia_mime, midia_url, status, operador, criada_em, atualizada_em)
                      VALUES (?, ?, 'saida', ?, ?, ?, ?, ?, 'enviada', 'pelo app do Instagram', ?, ?)`)
            .bind(msg.id, contato, msg.tipo, msg.texto ?? null, msg.midia?.id ?? null, msg.midia?.mime ?? null, msg.midia?.url ?? null, msg.quando, t),
          db.prepare(`UPDATE conversas SET previa = ?, ultima_msg_em = MAX(ultima_msg_em, ?), atualizada_em = ? WHERE wa_id = ?`).bind(resumoDe(msg.tipo, msg.texto), msg.quando, t, contato),
        ]);
        continue;
      }
      const existe = await db.prepare('SELECT nome FROM conversas WHERE wa_id = ?').bind(contato).first();
      const perfil = existe && existe.nome ? {} : await perfilInstagram(env, cliente);
      const antes = await estadoAntes(db, contato);
      if (await salvarEntrada(db, msg, perfil.nome, { canal: 'instagram', usuario: perfil.usuario })) {
        novas++;
        await avisarCelular(db, env, msg, 'instagram');
        await responderAutomatico(db, env, msg, 'instagram', antes);
      }
    }
  }
  return novas;
}

// Descobre sozinho o ID da conta do Instagram quando o token é do Facebook (começa com "EAA") e o IG_ID não foi
// configurado: procura a conta do Instagram ligada às Páginas que o token enxerga. Fica guardado enquanto o servidor roda.
let igIdDescoberto = null;
let paginaIg = null; // { id, token } da Página do Facebook ligada ao Instagram (token da Página: exigido para perfil e envio)

/** Com token do Facebook (EAA…), as chamadas de mensagens do Instagram usam o token da Página ligada à conta. */
async function paginaDoInstagram(env) {
  if (!String(env.IG_TOKEN || '').startsWith('EAA')) return null;
  if (paginaIg && paginaIg.de === env.IG_TOKEN) return paginaIg;
  paginaIg = null;
  const igId = await idDoInstagram(env);
  try {
    const r = await fetch(`${GRAPH}/me/accounts?fields=id,access_token,instagram_business_account&limit=100`, { headers: { Authorization: `Bearer ${env.IG_TOKEN}` } });
    const d = await r.json();
    const p = (d.data || []).find((x) => x.instagram_business_account && (!igId || x.instagram_business_account.id === igId));
    if (p) paginaIg = { id: p.id, token: p.access_token, de: env.IG_TOKEN };
  } catch { /* sem rede: tenta na próxima */ }
  return paginaIg;
}
async function idDoInstagram(env) {
  // token do Instagram (IG...): usa graph.instagram.com/me, sem ID; token do Facebook (EAA...): graph.facebook.com/{ID}
  if (String(env.IG_TOKEN || '').startsWith('IG')) return null;
  if (env.IG_ID) return env.IG_ID;
  if (!String(env.IG_TOKEN || '').startsWith('EAA')) return null;
  if (igIdDescoberto && igIdDescoberto.de === env.IG_TOKEN) return igIdDescoberto.id;
  igIdDescoberto = null;
  try {
    const r = await fetch(`${GRAPH}/me/accounts?fields=instagram_business_account{id,username}&limit=50`, { headers: { Authorization: `Bearer ${env.IG_TOKEN}` } });
    const d = await r.json();
    const conta = (d.data || []).map((p) => p.instagram_business_account).find(Boolean);
    if (conta) igIdDescoberto = { id: conta.id, de: env.IG_TOKEN };
  } catch { /* sem rede: tenta na próxima */ }
  return igIdDescoberto && igIdDescoberto.id;
}

async function instagram(env, caminho, opcoes = {}) {
  // login unificado (apps novos): graph.facebook.com/{IG_ID}/...; login do Instagram (antigo): graph.instagram.com/me/...
  const igId = await idDoInstagram(env);
  const base = igId ? GRAPH : GRAPH_IG;
  // mensagens (enviar / visto) com token do Facebook vão pela Página, com o token da Página
  const pagina = /^me\/messages/.test(caminho) ? await paginaDoInstagram(env) : null;
  const alvo = pagina ? caminho.replace(/^me/, pagina.id) : igId ? caminho.replace(/^me(?=[/?]|$)/, igId) : caminho;
  let r;
  try {
    r = await fetch(`${base}/${alvo}`, { ...opcoes, headers: { Authorization: `Bearer ${pagina ? pagina.token : env.IG_TOKEN}`, ...(opcoes.body ? { 'Content-Type': 'application/json' } : {}) } });
  } catch { return { ok: false, erro: 'Sem conexão com o Instagram.' }; }
  let dados = null;
  try { dados = await r.json(); } catch { /* sem JSON */ }
  if (!r.ok || (dados && dados.error)) {
    const e = (dados && dados.error) || {};
    const fora = e.error_subcode === 2534022 || /outside of allowed window/i.test(e.message || '');
    const erro = fora ? 'Passaram mais de 24 h desde a última mensagem do cliente no Instagram.'
      : e.code === 190 ? 'O token do Instagram no servidor venceu ou é inválido. Gere outro na Meta (API do Instagram > Gerar token da urbanorioverde) e grave com o configurar-instagram.sh.'
      : explicar(e);
    return { ok: false, erro, codigo: e.code };
  }
  return { ok: true, dados };
}

async function atualizarStatus(db, s) {
  const novo = STATUS[s.status];
  if (!novo) return;
  const atual = await db.prepare('SELECT status FROM mensagens WHERE id = ?').bind(s.id).first();
  if (!atual) return; // mensagem que não saiu pelo Atendimento (ex.: campanha do Disparo)
  if (ORDEM[novo] < ORDEM[atual.status]) return; // os avisos podem chegar fora de ordem
  const err = novo === 'falhou' ? explicar((s.errors || [])[0]) : null;
  await db.prepare('UPDATE mensagens SET status = ?, erro = ?, atualizada_em = ? WHERE id = ?').bind(novo, err, agora(), s.id).run();
}

/** Processa o corpo de um webhook da Meta já conferido. Devolve quantas mensagens novas entraram. */
export async function processarWebhook(db, corpo, env) {
  if (corpo.object === 'instagram') return processarInstagram(db, corpo, env);
  let novas = 0;
  for (const entrada of corpo.entry || []) {
    for (const mudanca of entrada.changes || []) {
      const v = mudanca.value || {};
      const nomes = new Map((v.contacts || []).map((c) => [c.wa_id, c.profile && c.profile.name]));
      for (const m of v.messages || []) {
        const msg = lerMensagemMeta(m);
        if (!msg.id || !msg.waId) continue;
        const antes = await estadoAntes(db, msg.waId);
        if (await salvarEntrada(db, msg, nomes.get(msg.waId))) {
          novas++;
          if (pediuParaSair(msg)) await descadastrar(db, env, msg.waId);
          else {
            await avisarCelular(db, env, msg, 'whatsapp');
            await responderAutomatico(db, env, msg, 'whatsapp', antes);
          }
        }
      }
      for (const s of v.statuses || []) await atualizarStatus(db, s);
    }
  }
  return novas;
}

/** Guarda o descadastro (o Disparo busca antes de cada campanha) e confirma para a pessoa. */
async function descadastrar(db, env, waId) {
  await db.prepare('INSERT INTO descadastros (wa_id, criado_em, origem) VALUES (?, ?, ?) ON CONFLICT(wa_id) DO NOTHING').bind(waId, agora(), 'botao').run();
  try { await enviarTexto(env, db, waId, RESPOSTA_SAIR, 'Automático'); } catch (e) { console.error('[descadastro] resposta', e); }
}

// ---------- Meta (Graph API) ----------
async function graph(env, caminho, opcoes = {}) {
  const r = await fetch(`${GRAPH}/${caminho}`, {
    ...opcoes,
    headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, ...(opcoes.body ? { 'Content-Type': 'application/json' } : {}), ...(opcoes.headers || {}) },  });
  let dados = null;
  try { dados = await r.json(); } catch { /* sem JSON */ }
  if (!r.ok || (dados && dados.error)) return { ok: false, erro: explicar(dados && dados.error), codigo: dados && dados.error && dados.error.code };
  return { ok: true, dados };
}

async function enviarTexto(env, db, waId, texto, operador) {
  const conversa = await db.prepare('SELECT ultima_entrada_em FROM conversas WHERE wa_id = ?').bind(waId).first();
  if (!conversa) return erro(404, 'Conversa não encontrada.');
  if (!conversa.ultima_entrada_em || agora() - conversa.ultima_entrada_em > JANELA_MS) {
    return erro(409, ERROS_META[131047]);
  }
  let id;
  if (ehInstagram(waId)) {
    if (!env.IG_TOKEN) return erro(503, 'O Instagram ainda não foi ligado ao servidor (falta o IG_TOKEN).');
    const r = await instagram(env, 'me/messages', { method: 'POST', body: JSON.stringify({ recipient: { id: waId.slice(3) }, message: { text: texto } }) });
    if (!r.ok) return erro(502, r.erro);
    id = r.dados.message_id;
  } else {
    const r = await graph(env, `${env.PHONE_NUMBER_ID}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: waId, type: 'text', text: { preview_url: false, body: texto } }),
    });
    if (!r.ok) return erro(502, r.erro);
    id = r.dados.messages && r.dados.messages[0] && r.dados.messages[0].id;
  }
  if (!id) return erro(502, 'A Meta não devolveu o código da mensagem.');
  const t = agora();
  if (ehInstagram(waId)) {
    // às vezes o eco do Instagram chega antes desta resposta e já foi gravado como "pelo app do Instagram": troca por esta
    await db.prepare(`DELETE FROM mensagens WHERE wa_id = ? AND direcao = 'saida' AND operador = 'pelo app do Instagram'
                      AND texto = ? AND criada_em >= ?`).bind(waId, texto, t - JANELA_ECO_MS).run();
  }
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO mensagens (id, wa_id, direcao, tipo, texto, status, operador, criada_em, atualizada_em)
                VALUES (?, ?, 'saida', 'text', ?, 'enviada', ?, ?, ?)`).bind(id, waId, texto, operador || null, t, t),
    db.prepare('UPDATE conversas SET previa = ?, ultima_msg_em = ?, atualizada_em = ? WHERE wa_id = ?').bind(resumoDe('text', texto), t, t, waId),
  ]);
  return json({ ok: true, mensagem: await db.prepare('SELECT * FROM mensagens WHERE id = ?').bind(id).first() });
}

// Foto, PDF e áudio de voz que a equipe manda pelo Atendimento (só WhatsApp por enquanto).
// Áudio: OGG com Opus (o app converte a gravação), o formato que o WhatsApp mostra como áudio de voz.
export const ARQUIVOS_ACEITOS = {
  'image/jpeg': { tipo: 'image', max: 5 * 1024 * 1024 },
  'image/png': { tipo: 'image', max: 5 * 1024 * 1024 },
  'application/pdf': { tipo: 'document', max: 16 * 1024 * 1024 },
  'audio/ogg': { tipo: 'audio', max: 16 * 1024 * 1024 },
};

async function enviarArquivo(env, db, waId, { nome, tipo, base64, legenda }, operador) {
  const regra = ARQUIVOS_ACEITOS[tipo];
  if (!regra) return erro(400, 'Dá para mandar foto (JPG ou PNG), PDF ou áudio gravado no app.');
  if (ehInstagram(waId)) return erro(400, `Mandar ${regra.tipo === 'audio' ? 'áudio' : 'foto'} pelo Instagram ainda não está disponível. Pelo WhatsApp funciona.`);
  let bytes;
  try { bytes = Uint8Array.from(atob(String(base64 || '')), (c) => c.charCodeAt(0)); } catch { return erro(400, 'Arquivo inválido.'); }
  if (!bytes.length) return erro(400, 'O arquivo está vazio.');
  if (bytes.length > regra.max) return erro(400, `O arquivo passa de ${regra.max / 1024 / 1024} MB.`);
  const conversa = await db.prepare('SELECT ultima_entrada_em FROM conversas WHERE wa_id = ?').bind(waId).first();
  if (!conversa) return erro(404, 'Conversa não encontrada.');
  if (!conversa.ultima_entrada_em || agora() - conversa.ultima_entrada_em > JANELA_MS) return erro(409, ERROS_META[131047]);
  const nomeArq = String(nome || ({ image: 'foto.jpg', audio: 'audio.ogg' }[regra.tipo] || 'documento.pdf')).replace(/[\r\n"]/g, '').slice(0, 120);
  const texto = regra.tipo === 'audio' ? null : String(legenda || '').trim().slice(0, 1024) || null; // áudio não tem legenda

  // 1) sobe o arquivo para a Meta (vale 30 dias)
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', tipo);
  form.append('file', new Blob([bytes], { type: tipo }), nomeArq);
  const up = await fetch(`${GRAPH}/${env.PHONE_NUMBER_ID}/media`, { method: 'POST', headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}` }, body: form });
  let dadosUp = null;
  try { dadosUp = await up.json(); } catch { /* sem JSON */ }
  if (!up.ok || !dadosUp || !dadosUp.id) return erro(502, `A Meta não aceitou o arquivo: ${explicar(dadosUp && dadosUp.error)}`);
  const midiaId = String(dadosUp.id);

  // 2) manda a mensagem com o arquivo
  const conteudo = regra.tipo === 'image'
    ? { type: 'image', image: { id: midiaId, ...(texto ? { caption: texto } : {}) } }
    : regra.tipo === 'audio' ? { type: 'audio', audio: { id: midiaId } }
    : { type: 'document', document: { id: midiaId, filename: nomeArq, ...(texto ? { caption: texto } : {}) } };
  const r = await graph(env, `${env.PHONE_NUMBER_ID}/messages`, { method: 'POST', body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: waId, ...conteudo }) });
  if (!r.ok) return erro(502, r.erro);
  const id = r.dados.messages && r.dados.messages[0] && r.dados.messages[0].id;
  if (!id) return erro(502, 'A Meta não devolveu o código da mensagem.');
  const t = agora();
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO mensagens (id, wa_id, direcao, tipo, texto, midia_id, midia_mime, midia_nome, status, operador, criada_em, atualizada_em)
                VALUES (?, ?, 'saida', ?, ?, ?, ?, ?, 'enviada', ?, ?, ?)`).bind(id, waId, regra.tipo, texto, midiaId, tipo, nomeArq, operador || null, t, t),
    db.prepare('UPDATE conversas SET previa = ?, ultima_msg_em = ?, atualizada_em = ? WHERE wa_id = ?').bind(resumoDe(regra.tipo, texto), t, t, waId),
  ]);
  return json({ ok: true, mensagem: await db.prepare('SELECT * FROM mensagens WHERE id = ?').bind(id).first() });
}

// ---------- rotas ----------
async function rotaWebhook(request, env, ctx) {
  const url = new URL(request.url);
  if (request.method === 'GET') {
    // A Meta confere o endereço uma vez, quando o webhook é cadastrado.
    if (url.searchParams.get('hub.mode') === 'subscribe' && env.VERIFY_TOKEN && igualSeguro(url.searchParams.get('hub.verify_token'), env.VERIFY_TOKEN)) {
      return new Response(url.searchParams.get('hub.challenge') || '', { status: 200 });
    }
    return new Response('Proibido', { status: 403 });
  }
  if (request.method !== 'POST') return new Response('Método não permitido', { status: 405 });
  const bruto = await request.arrayBuffer();
  const assinatura = request.headers.get('X-Hub-Signature-256');
  const valida = (await assinaturaValida(env.APP_SECRET, bruto, assinatura)) || (await assinaturaValida(env.IG_APP_SECRET, bruto, assinatura));
  if (!valida) {
    return new Response('Assinatura inválida', { status: 401 });
  }
  let corpo;
  try { corpo = JSON.parse(new TextDecoder().decode(bruto)); } catch { return new Response('JSON inválido', { status: 400 }); }
  const tarefa = processarWebhook(env.DB, corpo, env);
  // responde rápido para a Meta; o banco termina de gravar em seguida
  if (ctx && ctx.waitUntil) ctx.waitUntil(tarefa); else await tarefa;
  return new Response('ok', { status: 200 });
}

// Mensagens que as pessoas mandam para o bot do Telegram (ligar/desligar os avisos e responder clientes).
async function rotaTelegram(request, env, ctx) {
  if (request.method !== 'POST' || !telegram.ligado(env)) return new Response('Não encontrado', { status: 404 });
  if (!igualSeguro(request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '', await telegram.segredoWebhook(env))) return new Response('Proibido', { status: 403 });
  let corpo;
  try { corpo = await request.json(); } catch { return new Response('ok'); }
  // responder pelo Telegram usa o mesmo envio do app (24 h, nome de quem respondeu, aparece no Atendimento)
  const acoes = {
    enviarTexto: async (waId, texto, operador) => (await enviarTexto(env, env.DB, waId, texto, operador)).json(),
    enviarArquivo: async (waId, arquivo, operador) => (await enviarArquivo(env, env.DB, waId, arquivo, operador)).json(),
  };
  const tarefa = telegram.receber(env.DB, env, corpo, acoes).catch((e) => console.error('[telegram] receber', e));
  if (ctx && ctx.waitUntil) ctx.waitUntil(tarefa); else await tarefa;
  return new Response('ok');
}

const lerCorpo = async (request) => { try { const c = await request.json(); return c && typeof c === 'object' ? c : {}; } catch { return {}; } };
const resposta = (r, montar = (d) => d) => (r.status === 200 ? json({ ok: true, ...montar(r.dados) }) : erro(r.status, r.erro));

/** Login e equipe: /api/conta/... e /api/equipe/... (src/contas.js). Devolve null se o caminho não é daqui. */
async function rotaContas(request, env, caminho, conta) {
  const db = env.DB;
  const m = request.method;
  if (m === 'GET' && caminho === '/api/conta/eu') return json({ ok: true, usuario: conta });
  if (m === 'POST' && caminho === '/api/conta/sair') { await contas.sair(db, conta); return json({ ok: true }); }
  if (m === 'POST' && caminho === '/api/conta/senha') return resposta(await contas.trocarMinhaSenha(db, conta, await lerCorpo(request)), () => ({}));
  if (!caminho.startsWith('/api/equipe')) return null;
  if (conta.papel !== 'admin') return erro(403, 'Só o administrador mexe na equipe.');
  if (m === 'GET' && caminho === '/api/equipe') return json({ ok: true, equipe: await contas.listarEquipe(db) });
  if (m === 'POST' && caminho === '/api/equipe') return resposta(await contas.criarConta(db, await lerCorpo(request)), (u) => ({ usuario: u }));
  const id = /^\/api\/equipe\/(\d+)$/.exec(caminho);
  if (m === 'POST' && id) return resposta(await contas.alterarConta(db, conta, id[1], await lerCorpo(request)), (u) => ({ usuario: u }));
  return erro(404, 'Rota não encontrada.');
}

async function rotaApi(request, env, caminho) {
  const db = env.DB;
  try {
    // sem sessão: saber se já existe conta, criar o primeiro administrador, entrar
    if (request.method === 'GET' && caminho === '/api/conta/estado') return json({ ok: true, ...(await contas.estado(db)) });
    if (request.method === 'POST' && caminho === '/api/conta/primeiro-admin') return resposta(await contas.primeiroAdmin(db, env, await lerCorpo(request), igualSeguro));
    if (request.method === 'POST' && caminho === '/api/conta/entrar') return resposta(await contas.entrar(db, await lerCorpo(request)));

    const conta = await contas.contaDaSessao(db, request);
    if (!conta) return erro(401, 'Sua sessão terminou. Entre de novo com o seu usuário e senha.');
    return (await rotaContas(request, env, caminho, conta)) || (await rotaAtendimento(request, env, caminho, conta));
  } catch (e) {
    if (e instanceof contas.Erro400) return erro(400, e.message);
    throw e;
  }
}

async function rotaAtendimento(request, env, caminho, conta) {
  const db = env.DB;
  const url = new URL(request.url);
  const partes = caminho.split('/').filter(Boolean); // ['api', 'conversas', waId, acao]

  // Avisos no celular (Telegram): cada pessoa liga o próprio.
  if (caminho.startsWith('/api/telegram/')) {
    if (!telegram.ligado(env)) return erro(503, 'O bot do Telegram ainda não foi ligado ao servidor (falta o TELEGRAM_TOKEN).');
    try {
      if (request.method === 'GET' && caminho === '/api/telegram/eu') return json({ ok: true, ...(await telegram.situacao(db, env, conta)) });
      if (request.method === 'POST' && caminho === '/api/telegram/eu') { await telegram.mudar(db, conta, await lerCorpo(request)); return json({ ok: true, ...(await telegram.situacao(db, env, conta)) }); }
      if (request.method === 'POST' && caminho === '/api/telegram/codigo') return json({ ok: true, ...(await telegram.gerarCodigo(db, env, conta, url.origin)) });
      if (request.method === 'POST' && caminho === '/api/telegram/testar') { await telegram.testar(db, env, conta); return json({ ok: true }); }
    } catch (e) { return erro(400, String((e && e.message) || e)); }
    return erro(404, 'Rota não encontrada.');
  }

  // Respostas automáticas: todos leem (o app mostra); só o administrador muda.
  if (caminho === '/api/ajustes/respostas') {
    if (request.method === 'GET') return json({ ok: true, respostas: await automaticas.ler(db), padrao: automaticas.PADRAO });
    if (request.method === 'POST') {
      if (conta.papel !== 'admin') return erro(403, 'Só o administrador muda as respostas automáticas.');
      const v = automaticas.validar(await lerCorpo(request));
      if (!v.ok) return erro(400, v.erro);
      await automaticas.salvar(db, v.cfg, conta.nome);
      return json({ ok: true, respostas: v.cfg });
    }
  }

  if (request.method === 'GET' && caminho === '/api/status') {
    return json({ ok: true, numero: env.PHONE_NUMBER_ID || null, versao: 1 });
  }

  // Confere a ligação com a Meta e corrige o que dá: token válido? a conta do WhatsApp (WABA) assina este app?
  // Sem essa assinatura a Meta não manda as mensagens dos clientes, mesmo com o webhook cadastrado.
  if (request.method === 'POST' && caminho === '/api/diagnostico') {
    if (conta.papel !== 'admin') return erro(403, 'Só o administrador confere a ligação com o WhatsApp.');
    const passos = [];
    const numero = await graph(env, `${env.PHONE_NUMBER_ID}?fields=display_phone_number,verified_name`);
    passos.push({ item: 'Token do WhatsApp e número', ok: numero.ok, detalhe: numero.ok ? `${numero.dados.display_phone_number} (${numero.dados.verified_name || 'sem nome'})` : numero.erro });
    if (!env.WABA_ID) {
      passos.push({ item: 'Conta do WhatsApp (WABA)', ok: false, detalhe: 'WABA_ID não configurado no wrangler.toml.' });
    } else if (numero.ok) {
      const lista = await graph(env, `${env.WABA_ID}/subscribed_apps`);
      const assinado = lista.ok && (lista.dados.data || []).length > 0;
      if (assinado) {
        passos.push({ item: 'Conta do WhatsApp manda mensagens para este app', ok: true, detalhe: 'já estava ligada' });
      } else {
        const r = await graph(env, `${env.WABA_ID}/subscribed_apps`, { method: 'POST' });
        passos.push({ item: 'Conta do WhatsApp manda mensagens para este app', ok: r.ok, detalhe: r.ok ? 'ligada agora' : (lista.ok ? r.erro : lista.erro) });
      }
    }
    if (env.APP_ID && env.APP_SECRET) {
      // Para onde a Meta manda os avisos deste app (token do próprio app: APP_ID|APP_SECRET)
      const r = await fetch(`${GRAPH}/${env.APP_ID}/subscriptions?access_token=${encodeURIComponent(`${env.APP_ID}|${env.APP_SECRET}`)}`).then((x) => x.json()).catch(() => null);
      const wa = r && r.data && r.data.find((x) => x.object === 'whatsapp_business_account');
      const nosso = new URL(request.url).origin + '/webhook';
      const campos = wa ? (wa.fields || []).map((f) => f.name || f) : [];
      passos.push({
        item: 'Webhook do app aponta para este servidor',
        ok: Boolean(wa && wa.active && wa.callback_url === nosso && campos.includes('messages')),
        detalhe: !r ? 'não consegui consultar' : r.error ? explicar(r.error) + ' (confira a chave secreta do app: APP_SECRET)' : !wa ? 'nenhum webhook de WhatsApp cadastrado' : `${wa.active ? 'ativo' : 'INATIVO'} → ${wa.callback_url} · campos: ${campos.join(', ') || 'nenhum'}`,
      });
    }
    if (env.IG_TOKEN) {
      const igId = await idDoInstagram(env);
      const eu = await instagram(env, igId ? 'me?fields=username' : 'me?fields=user_id,username');
      // tipo do token pelas primeiras letras (não é segredo): IGAA… = login do Instagram; EAA… = Facebook/usuário do sistema
      const tok = String(env.IG_TOKEN);
      const tipo = tok.startsWith('IG') ? 'token do Instagram (IG…)' : tok.startsWith('EAA') ? 'token do Facebook (EAA…)' : `formato desconhecido (começa com "${tok.slice(0, 3)}…", ${tok.length} caracteres)`;
      passos.push({ item: 'Instagram conectado', ok: eu.ok, detalhe: (eu.ok ? `@${eu.dados.username}${igId ? ` (conta ${igId})` : ''}` : eu.erro) + ` · ${tipo}` });
      if (eu.ok && igId) {
        // Token do Facebook (login unificado): as DMs do Instagram chegam pela Página do Facebook ligada à conta,
        // e é a Página que precisa assinar o app (com o token da própria Página).
        let paginas = null;
        try {
          const r = await fetch(`${GRAPH}/me/accounts?fields=id,name,access_token,instagram_business_account&limit=100`, { headers: { Authorization: `Bearer ${env.IG_TOKEN}` } });
          paginas = await r.json();
        } catch { /* sem rede */ }
        const lista = (paginas && paginas.data) || [];
        const pagina = lista.find((p) => p.instagram_business_account && p.instagram_business_account.id === igId) || null;
        if (!paginas || paginas.error) {
          passos.push({ item: 'Página do Facebook ligada ao Instagram', ok: false, detalhe: paginas && paginas.error ? explicar(paginas.error) + ' — o token precisa das permissões pages_show_list e pages_manage_metadata.' : 'não consegui consultar' });
        } else if (!pagina) {
          passos.push({ item: 'Página do Facebook ligada ao Instagram', ok: false, detalhe: lista.length ? `o token enxerga ${lista.length} página(s), mas nenhuma está ligada a esta conta do Instagram` : 'o token não enxerga nenhuma Página do Facebook (falta a permissão pages_show_list ou a Página não foi incluída ao gerar o token)' });
        } else {
          const r = await fetch(`${GRAPH}/${pagina.id}/subscribed_apps?subscribed_fields=messages,message_reactions,message_reads`, { method: 'POST', headers: { Authorization: `Bearer ${pagina.access_token}` } }).then((x) => x.json()).catch(() => null);
          const ok = Boolean(r && r.success);
          passos.push({ item: 'Página do Facebook manda as DMs do Instagram para este app', ok, detalhe: ok ? `ligada: ${pagina.name}` : (r && r.error ? explicar(r.error) + (/permission/i.test(r.error.message || '') ? ' — gere o token do usuário do sistema de novo marcando a permissão citada.' : '') : 'não consegui ligar') });
        }
      }
      if (eu.ok && !igId) {
        // a conta do Instagram precisa pedir os avisos de mensagens para este app
        const r = await instagram(env, 'me/subscribed_apps?subscribed_fields=messages,message_reactions,messaging_seen', { method: 'POST' });
        passos.push({ item: 'Instagram manda as mensagens diretas para este app', ok: r.ok, detalhe: r.ok ? 'ligado' : r.erro });
      }
    }
    if (env.IG_TOKEN) {
      const { results: semNome } = await db.prepare("SELECT wa_id FROM conversas WHERE canal = 'instagram' AND (nome IS NULL OR usuario IS NULL) LIMIT 50").all();
      let preenchidos = 0;
      for (const c of semNome) {
        const perfil = await perfilInstagram(env, c.wa_id.slice(3));
        if (perfil.nome || perfil.usuario) {
          await db.prepare('UPDATE conversas SET nome = COALESCE(?, nome), usuario = COALESCE(?, usuario), atualizada_em = ? WHERE wa_id = ?').bind(perfil.nome || null, perfil.usuario || null, agora(), c.wa_id).run();
          preenchidos++;
        }
      }
      if (semNome.length) passos.push({ item: 'Nomes dos perfis do Instagram', ok: preenchidos === semNome.length, detalhe: `${preenchidos} de ${semNome.length} conversa(s) com nome e @ preenchidos` });
    }
    // ok: o diagnóstico rodou; tudoCerto: todos os itens passaram (o app mostra cada item com ✓ ou ✗)
    return json({ ok: true, tudoCerto: passos.every((p) => p.ok), passos });
  }

  // quem pediu para não receber campanhas (botão "Não quero receber"): o Disparo junta à lista dele
  if (request.method === 'GET' && caminho === '/api/descadastros') {
    const { results } = await db.prepare('SELECT wa_id, criado_em, origem FROM descadastros ORDER BY criado_em').all();
    return json({ ok: true, descadastros: results });
  }

  if (request.method === 'GET' && caminho === '/api/conversas') {
    // app aberto E a pessoa mexeu no computador há pouco: o Telegram só avisa quem pediu "sempre"
    if (url.searchParams.get('presente') === '1') await telegram.marcarVisto(db, conta);
    const estado = url.searchParams.get('estado');
    const busca = (url.searchParams.get('busca') || '').trim();
    let sql = 'SELECT * FROM conversas';
    const cond = []; const args = [];
    if (estado === 'aberta' || estado === 'resolvida') { cond.push('estado = ?'); args.push(estado); }
    const canal = url.searchParams.get('canal');
    if (canal === 'whatsapp' || canal === 'instagram') { cond.push('canal = ?'); args.push(canal); }
    if (busca) { cond.push('(apelido LIKE ? OR nome LIKE ? OR usuario LIKE ? OR wa_id LIKE ?)'); args.push(`%${busca}%`, `%${busca}%`, `%${busca.replace(/^@/, '')}%`, `%${busca.replace(/\D/g, '') || busca}%`); }
    else { cond.push("(estado = 'aberta' OR atualizada_em > ?)"); args.push(agora() - ESCONDER_RESOLVIDAS_MS); }
    if (cond.length) sql += ' WHERE ' + cond.join(' AND ');
    sql += ' ORDER BY ultima_msg_em DESC LIMIT 300';
    const { results } = await db.prepare(sql).bind(...args).all();
    const naoLidas = await db.prepare("SELECT COALESCE(SUM(nao_lidas), 0) AS n FROM conversas WHERE estado = 'aberta'").first();
    return json({ ok: true, conversas: results, naoLidas: naoLidas ? naoLidas.n : 0, agora: agora() });
  }

  if (partes[0] === 'api' && partes[1] === 'conversas' && partes[2]) {
    const waId = partes[2].startsWith('ig_') ? 'ig_' + partes[2].slice(3).replace(/\D/g, '') : partes[2].replace(/\D/g, '');
    const acao = partes[3];
    if (request.method === 'GET' && acao === 'mensagens') {
      const desde = Number(url.searchParams.get('desde')) || 0;
      const { results } = desde
        ? await db.prepare('SELECT *, rowid AS seq FROM mensagens WHERE wa_id = ? AND atualizada_em > ? ORDER BY criada_em, rowid').bind(waId, desde).all()
        : await db.prepare('SELECT * FROM (SELECT *, rowid AS seq FROM mensagens WHERE wa_id = ? ORDER BY criada_em DESC, rowid DESC LIMIT 500) ORDER BY criada_em, seq').bind(waId).all();
      const conversa = await db.prepare('SELECT * FROM conversas WHERE wa_id = ?').bind(waId).first();
      return json({ ok: true, conversa, mensagens: results, agora: agora() });
    }
    if (request.method === 'POST' && acao === 'enviar-arquivo') {
      let corpo = {};
      try { corpo = await request.json(); } catch { /* vazio */ }
      return enviarArquivo(env, db, waId, corpo, conta.nome);
    }
    if (request.method === 'POST' && acao === 'enviar') {
      let corpo = {};
      try { corpo = await request.json(); } catch { /* vazio */ }
      const texto = String(corpo.texto || '').trim();
      if (!texto) return erro(400, 'Escreva a mensagem.');
      if (texto.length > 4096) return erro(400, 'A mensagem passou de 4096 caracteres.');
      return enviarTexto(env, db, waId, texto, conta.nome); // quem respondeu vem da conta, não do app
    }
    if (request.method === 'POST' && acao === 'lida') {
      await db.prepare('UPDATE conversas SET nao_lidas = 0, atualizada_em = ? WHERE wa_id = ?').bind(agora(), waId).run();
      // dois tiques azuis no celular do cliente (não atrapalha se falhar)
      const ultima = await db.prepare("SELECT id FROM mensagens WHERE wa_id = ? AND direcao = 'entrada' ORDER BY criada_em DESC, rowid DESC LIMIT 1").bind(waId).first();
      if (ehInstagram(waId)) {
        if (env.IG_TOKEN) await instagram(env, 'me/messages', { method: 'POST', body: JSON.stringify({ recipient: { id: waId.slice(3) }, sender_action: 'mark_seen' }) }).catch(() => {});
      } else if (ultima && env.WHATSAPP_TOKEN) {
        await graph(env, `${env.PHONE_NUMBER_ID}/messages`, { method: 'POST', body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: ultima.id }) }).catch(() => {});
      }
      return json({ ok: true });
    }
    if (request.method === 'POST' && acao === 'apelido') {
      let corpo = {};
      try { corpo = await request.json(); } catch { /* vazio */ }
      const apelido = String(corpo.apelido ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || null;
      const r = await db.prepare('UPDATE conversas SET apelido = ?, atualizada_em = ? WHERE wa_id = ?').bind(apelido, agora(), waId).run();
      if (!r.meta || !r.meta.changes) return erro(404, 'Conversa não encontrada.');
      return json({ ok: true, apelido });
    }
    if (request.method === 'POST' && (acao === 'resolver' || acao === 'reabrir')) {
      await db.prepare('UPDATE conversas SET estado = ?, nao_lidas = CASE WHEN ? = \'resolvida\' THEN 0 ELSE nao_lidas END, atualizada_em = ? WHERE wa_id = ?')
        .bind(acao === 'resolver' ? 'resolvida' : 'aberta', acao === 'resolver' ? 'resolvida' : 'aberta', agora(), waId).run();
      return json({ ok: true });
    }
  }

  if (request.method === 'GET' && partes[0] === 'api' && partes[1] === 'midia' && partes[2]) {
    const midiaId = partes[2].replace(/[^\w-]/g, '');
    const existe = await db.prepare('SELECT midia_mime, midia_url FROM mensagens WHERE midia_id = ?').bind(midiaId).first();
    if (!existe) return erro(404, 'Mídia não encontrada.');
    if (existe.midia_url) {
      // sem User-Agent, o CDN da Meta redireciona para facebook.com/unsupportedbrowser (uma página, não o arquivo)
      const arq = await fetch(existe.midia_url, { headers: { 'User-Agent': NAVEGADOR } });
      if (!arq.ok || /^text\/html/i.test(arq.headers.get('Content-Type') || '')) return erro(502, 'O Instagram não entregou o arquivo (ele pode ter expirado).');
      // o CDN do Instagram às vezes manda áudio/foto como "octet-stream" ou texto: vale mais o tipo que a mensagem informou
      const doCdn = String(arq.headers.get('Content-Type') || '');
      const generico = !doCdn || /octet-stream|^text\/|^binary\//i.test(doCdn);
      return new Response(arq.body, { headers: { 'Content-Type': (generico ? existe.midia_mime : doCdn) || doCdn || 'application/octet-stream', 'Cache-Control': 'no-store' } });
    }
    const info = await graph(env, midiaId);
    if (!info.ok) return erro(502, info.erro);
    const arquivo = await fetch(info.dados.url, { headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, 'User-Agent': NAVEGADOR } });
    if (!arquivo.ok || /^text\/html/i.test(arquivo.headers.get('Content-Type') || '')) return erro(502, 'A Meta não entregou o arquivo (ele pode ter expirado).');
    return new Response(arquivo.body, { headers: { 'Content-Type': info.dados.mime_type || existe.midia_mime || 'application/octet-stream', 'Cache-Control': 'no-store' } });
  }

  return erro(404, 'Rota não encontrada.');
}


// ---------- página pública de privacidade (a Meta exige para publicar o app) ----------
const PRIVACIDADE = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Política de Privacidade — Atendimento Urbano Norte</title>
<style>body{font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;color:#2b2a2c;max-width:760px;margin:0 auto;padding:32px 20px;background:#f1f4f1}
h1{color:#007a43;font-size:28px;margin:0 0 4px}h2{color:#007a43;font-size:19px;margin-top:28px}.data{color:#5d6360;margin:0 0 20px}</style></head><body>
<h1>Política de Privacidade</h1>
<p class="data">Atendimento Urbano Norte (WhatsApp e Instagram) — Urbano Norte, transporte por aplicativo, Rio Verde-GO. Atualizada em 25/11/2026.</p>
<p>Esta política explica como a Urbano Norte trata os dados de quem conversa com a empresa pelo WhatsApp ou pelas mensagens diretas do Instagram, em conformidade com a Lei Geral de Proteção de Dados (Lei 13.709/2018).</p>
<h2>Quais dados usamos</h2>
<p>Quando você manda mensagem para o WhatsApp ou para o direct do Instagram da Urbano Norte, recebemos pelas plataformas oficiais da Meta: seu número de telefone (WhatsApp) ou seu nome de usuário e identificador (Instagram), o nome do seu perfil, o conteúdo das mensagens (texto, fotos, áudios, documentos e localização que você enviar) e a data e hora de cada mensagem.</p>
<h2>Para que usamos</h2>
<p>Somente para responder ao seu atendimento (dúvidas, objetos esquecidos, reclamações, informações sobre corridas) e, quando você autorizar, para enviar comunicados da Urbano Norte. Não vendemos nem compartilhamos seus dados com terceiros para fins de publicidade.</p>
<h2>Onde ficam e por quanto tempo</h2>
<p>As conversas ficam guardadas em servidor seguro, acessado apenas pela equipe de atendimento da Urbano Norte com chave de acesso. Mantemos o histórico enquanto for necessário para o atendimento e para obrigações legais. Arquivos de mídia ficam com a Meta e expiram conforme as regras do WhatsApp e do Instagram.</p>
<h2 id="exclusao">Seus direitos e como apagar seus dados</h2>
<p>Você pode pedir a qualquer momento: acesso, correção ou exclusão dos seus dados, ou deixar de receber comunicados. Basta enviar uma mensagem para o WhatsApp ou para o direct do Instagram da Urbano Norte dizendo, por exemplo, "quero apagar meus dados" ou "não quero receber mensagens". Atendemos em até 15 dias.</p>
<h2>Contato</h2>
<p>Dúvidas sobre esta política: fale com a Urbano Norte pelo WhatsApp oficial ou pelos canais oficiais da empresa.</p>
</body></html>`;

export default {
  async fetch(request, env, ctx) {
    const caminho = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
    try {
      if (caminho === '/webhook') return await rotaWebhook(request, env, ctx);
      if (caminho === '/telegram') return await rotaTelegram(request, env, ctx);
      if (caminho.startsWith('/api/')) return await rotaApi(request, env, caminho);
      if (caminho === '/') return new Response('Atendimento Urbano Norte: no ar.', { status: 200 });
      if (caminho === '/privacidade') return new Response(PRIVACIDADE, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      return new Response('Não encontrado', { status: 404 });
    } catch (e) {
      console.error(e);
      return erro(500, 'Erro interno no servidor.');
    }
  },
};
