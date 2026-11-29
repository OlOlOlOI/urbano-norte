'use strict';
const $ = (s) => document.querySelector(s);
const botoes = [...document.querySelectorAll('[role="tab"]')];
const PAINEIS = { login: $('#painel-login'), equipe: $('#painel-equipe'), senha: $('#painel-senha'), config: $('#painel-config') };
let conta = { logado: false, usuario: null };

/** As chamadas de conta voltam { ok, dados, erro }; devolve os dados ou lança o erro. */
async function chamar(p) {
  const r = await p;
  if (!r || !r.ok) throw new Error((r && r.erro) || 'Algo deu errado.');
  return r.dados;
}

// ---------- abas ----------
function marcar(aba) {
  for (const b of botoes) b.setAttribute('aria-selected', String(b.dataset.aba === aba));
}
for (const b of botoes) b.addEventListener('click', () => window.shell.trocar(b.dataset.aba));

// setas esquerda/direita andam entre as abas (padrão de acessibilidade para tablist)
document.querySelector('nav').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const i = botoes.indexOf(document.activeElement);
  if (i < 0) return;
  const prox = botoes[(i + (e.key === 'ArrowRight' ? 1 : botoes.length - 1)) % botoes.length];
  prox.focus();
});

window.shell.aoMudarAba(marcar);
window.shell.aoContador(({ atendimento }) => {
  const el = $('#contador-atendimento');
  el.textContent = atendimento > 99 ? '99+' : String(atendimento || '');
  el.classList.toggle('oculto', !atendimento);
  el.setAttribute('aria-label', atendimento ? `${atendimento} mensagens não lidas` : '');
});

// ---------- conta na barra ----------
function mostrarConta(e) {
  conta = e || { logado: false };
  const btn = $('#btn-conta');
  btn.classList.toggle('oculto', !conta.logado);
  if (conta.logado) {
    $('#conta-nome').textContent = conta.usuario.nome.split(' ')[0];
    $('#conta-inicial').textContent = (conta.usuario.nome.match(/[\p{L}\p{N}]/u) || ['?'])[0].toUpperCase();
    btn.setAttribute('aria-label', `Conta de ${conta.usuario.nome}: configurações, equipe, senha, sair`);
  }
}
$('#btn-conta').addEventListener('click', () => window.shell.conta.menu());
window.shell.aoConta(mostrarConta);

// ---------- painéis (login, equipe, senha) ----------
function mostrarPainel(nome) {
  for (const [k, el] of Object.entries(PAINEIS)) el.classList.toggle('oculto', k !== nome);
  document.body.classList.toggle('com-painel', Boolean(nome));
  document.body.classList.toggle('sem-barra', nome === 'login');
  if (nome === 'login') prepararLogin();
  if (nome === 'equipe') carregarEquipe();
  if (nome === 'config') prepararConfig();
  if (nome === 'senha') { $('#form-senha').reset(); $('#senha-erro').textContent = ''; $('#senha-atual').focus(); }
}
window.shell.aoPainel(mostrarPainel);
for (const b of document.querySelectorAll('.btn-voltar')) b.addEventListener('click', () => window.shell.conta.painel(null));

async function ocupado(botao, texto, fn) {
  const antes = botao.textContent;
  botao.disabled = true; botao.textContent = texto;
  try { return await fn(); } finally { botao.disabled = false; botao.textContent = antes; }
}

// ---------- login ----------
async function prepararLogin() {
  $('#entrar-erro').textContent = ''; $('#admin-erro').textContent = '';
  $('#login-sem-conexao').classList.add('oculto');
  let situacao;
  try { situacao = await chamar(window.shell.conta.situacao()); } catch (e) {
    $('#login-sem-conexao-texto').textContent = `${e.message} É preciso internet para entrar pela primeira vez.`;
    $('#login-sem-conexao').classList.remove('oculto');
    $('#form-entrar').classList.add('oculto'); $('#form-admin').classList.add('oculto');
    return;
  }
  const primeiro = !situacao.temContas;
  $('#form-entrar').classList.toggle('oculto', primeiro);
  $('#form-admin').classList.toggle('oculto', !primeiro);
  $('#login-titulo').textContent = primeiro ? 'Primeiro acesso' : 'Entrar';
  $('#login-apoio').classList.toggle('oculto', primeiro);
  (primeiro ? $('#admin-chave') : ($('#entrar-usuario').value ? $('#entrar-senha') : $('#entrar-usuario'))).focus();
}
$('#btn-tentar').addEventListener('click', prepararLogin);

$('#form-entrar').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const erro = $('#entrar-erro');
  erro.textContent = '';
  try {
    await ocupado(ev.submitter || $('#form-entrar button[type=submit]'), 'Entrando…', () =>
      chamar(window.shell.conta.entrar({ usuario: $('#entrar-usuario').value, senha: $('#entrar-senha').value })));
    $('#entrar-senha').value = '';
  } catch (e) {
    erro.textContent = e.message;
    $('#entrar-senha').select();
  }
});

$('#form-admin').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const erro = $('#admin-erro');
  erro.textContent = '';
  if ($('#admin-senha').value !== $('#admin-senha2').value) { erro.textContent = 'As duas senhas não são iguais.'; $('#admin-senha2').focus(); return; }
  try {
    await ocupado(ev.submitter || $('#form-admin button[type=submit]'), 'Criando…', () => chamar(window.shell.conta.primeiroAdmin({
      chave: $('#admin-chave').value, nome: $('#admin-nome').value, usuario: $('#admin-usuario').value, senha: $('#admin-senha').value,
    })));
    $('#form-admin').reset();
  } catch (e) { erro.textContent = e.message; }
});

// ---------- trocar a própria senha ----------
$('#form-senha').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const erro = $('#senha-erro');
  erro.textContent = '';
  if ($('#senha-nova').value !== $('#senha-nova2').value) { erro.textContent = 'As duas senhas novas não são iguais.'; return; }
  try {
    await ocupado(ev.submitter || $('#form-senha button[type=submit]'), 'Trocando…', () =>
      chamar(window.shell.conta.senha({ atual: $('#senha-atual').value, nova: $('#senha-nova').value })));
    $('#form-senha').reset();
    await window.shell.conta.painel(null);
  } catch (e) { erro.textContent = e.message; }
});

// ---------- equipe ----------
const PAPEL = { admin: 'Administrador', atendente: 'Atendente' };
const dataHora = (t) => (t ? new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'Nunca entrou');
function el(tag, attrs = {}, ...filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === 'onclick') e.addEventListener('click', v); else if (v !== null && v !== undefined) e.setAttribute(k, v); }
  for (const f of filhos.flat()) if (f !== null && f !== undefined && f !== false) e.append(f);
  return e;
}
/** Senha provisória fácil de ditar: 3 sílabas + 4 números (ex.: bapeti-4821). */
function gerarSenha() {
  const c = 'bcdfghjlmnprstv', v = 'aeiou';
  const n = new Uint32Array(8); crypto.getRandomValues(n);
  let s = '';
  for (let i = 0; i < 3; i++) s += c[n[i] % c.length] + v[n[i + 3] % v.length];
  return `${s}-${String(n[6] % 10000).padStart(4, '0')}`;
}
function avisoEquipe(texto) {
  const a = $('#equipe-aviso');
  a.textContent = texto;
  a.classList.toggle('oculto', !texto);
}

async function carregarEquipe() {
  const corpo = $('#equipe-lista');
  let lista;
  try { lista = await chamar(window.shell.conta.equipe.listar()); } catch (e) {
    corpo.replaceChildren(el('tr', {}, el('td', { colspan: '6', class: 'erro-campo' }, e.message)));
    return;
  }
  corpo.replaceChildren(...lista.map((u) => {
    const eu = conta.usuario && u.id === conta.usuario.id;
    const alterar = async (botao, mudanca, ok) => {
      try {
        await ocupado(botao, '…', () => chamar(window.shell.conta.equipe.alterar({ id: u.id, ...mudanca })));
        avisoEquipe(ok); await carregarEquipe();
      } catch (e) { avisoEquipe(''); alert(e.message); } // eslint-disable-line no-alert
    };
    return el('tr', { class: u.ativo ? null : 'inativo' },
      el('td', {}, u.nome, eu ? el('span', { class: 'selo' }, 'você') : null),
      el('td', {}, u.usuario),
      el('td', {}, PAPEL[u.papel] || u.papel),
      el('td', {}, u.ativo ? 'Ativa' : 'Desativada'),
      el('td', {}, dataHora(u.ultimo_acesso)),
      el('td', { class: 'acoes-linha' },
        el('button', { type: 'button', class: 'btn mini', onclick: () => pedirSenha(u) }, 'Nova senha'),
        eu ? null : el('button', { type: 'button', class: 'btn mini', onclick: (ev) => alterar(ev.currentTarget, { papel: u.papel === 'admin' ? 'atendente' : 'admin' },
          `${u.nome} agora é ${u.papel === 'admin' ? 'atendente' : 'administrador'}.`) }, u.papel === 'admin' ? 'Tornar atendente' : 'Tornar admin'),
        eu ? null : el('button', { type: 'button', class: `btn mini ${u.ativo ? 'perigo' : ''}`, onclick: (ev) => {
          if (u.ativo && !confirm(`Desativar ${u.nome}? A pessoa sai na hora de todos os computadores.`)) return; // eslint-disable-line no-alert
          alterar(ev.currentTarget, { ativo: !u.ativo }, u.ativo ? `${u.nome} foi desativado(a).` : `${u.nome} pode entrar de novo.`);
        } }, u.ativo ? 'Desativar' : 'Reativar')));
  }));
}

$('#btn-gerar').addEventListener('click', () => { $('#novo-senha').value = gerarSenha(); });
$('#form-novo').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const erro = $('#novo-erro');
  erro.textContent = '';
  const dados = { nome: $('#novo-nome').value, usuario: $('#novo-usuario').value.trim().toLowerCase(), senha: $('#novo-senha').value, papel: $('#novo-papel').value };
  try {
    const u = await ocupado(ev.submitter || $('#form-novo button[type=submit]'), 'Adicionando…', () => chamar(window.shell.conta.equipe.criar(dados)));
    $('#form-novo').reset();
    avisoEquipe(`Conta criada. Passe para ${u.nome} (pessoalmente ou por mensagem privada): usuário "${u.usuario}" e senha "${dados.senha}". Depois ela pode trocar a senha no menu com o nome dela.`);
    await carregarEquipe();
  } catch (e) { erro.textContent = e.message; }
});

// nova senha para alguém (esqueceu ou ficou bloqueado)
let senhaDe = null;
function pedirSenha(u) {
  senhaDe = u;
  $('#dlg-senha-apoio').textContent = `Para ${u.nome} (${u.usuario}). A pessoa sai dos computadores em que estava e entra com esta senha.`;
  $('#dlg-senha-valor').value = gerarSenha();
  $('#dlg-senha-erro').textContent = '';
  $('#dlg-senha').showModal();
  $('#dlg-senha-valor').select();
}
$('#dlg-gerar').addEventListener('click', () => { $('#dlg-senha-valor').value = gerarSenha(); });
$('#dlg-cancelar').addEventListener('click', () => $('#dlg-senha').close());
$('#form-dlg-senha').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const senha = $('#dlg-senha-valor').value;
  try {
    await chamar(window.shell.conta.equipe.alterar({ id: senhaDe.id, senha }));
    $('#dlg-senha').close();
    avisoEquipe(`Senha de ${senhaDe.nome} trocada para "${senha}". Passe para a pessoa por um canal privado.`);
    await carregarEquipe();
  } catch (e) { $('#dlg-senha-erro').textContent = e.message; }
});

// ---------- som e teste de aviso ----------
let audio = null;
function tocarSom() {
  try {
    audio = audio || new AudioContext();
    if (audio.state === 'suspended') audio.resume();
    const t0 = audio.currentTime;
    // dois toques curtos e suaves (mi e lá), sem arquivo de som
    [[659.25, 0], [880, 0.16]].forEach(([freq, atraso]) => {
      const osc = audio.createOscillator(); const vol = audio.createGain();
      osc.type = 'sine'; osc.frequency.value = freq;
      vol.gain.setValueAtTime(0.0001, t0 + atraso);
      vol.gain.exponentialRampToValueAtTime(0.25, t0 + atraso + 0.02);
      vol.gain.exponentialRampToValueAtTime(0.0001, t0 + atraso + 0.35);
      osc.connect(vol).connect(audio.destination);
      osc.start(t0 + atraso); osc.stop(t0 + atraso + 0.4);
    });
  } catch { /* sem saída de som */ }
}
window.shell.aoSom(tocarSom);
$('#aviso-som').addEventListener('change', (e) => window.shell.avisos.salvar({ som: e.currentTarget.checked }));
$('#aviso-testar').addEventListener('click', async () => {
  const r = await window.shell.avisos.testar();
  const onde = r.sistema === 'darwin' ? 'Ajustes do Sistema → Notificações → Urbano Norte (ou "Electron", rodando pelo código)'
    : 'Configurações do Windows → Sistema → Notificações → Urbano Norte (confira também se o "Não incomodar"/"Assistente de foco" está desligado)';
  $('#aviso-resultado').textContent = r.mostrou
    ? `Mandamos um aviso de teste. Se ele não apareceu no canto da tela, libere em ${onde}.`
    : 'Este computador não aceita avisos do sistema.';
});

// ---------- avisos no celular (Telegram) ----------
let vigiaTelegram = null;
function mostrarTelegram(t) {
  $('#tg-desligado').classList.toggle('oculto', t.ligado);
  $('#tg-ligado').classList.toggle('oculto', !t.ligado);
  $('#tg-situacao').textContent = t.ligado ? `✅ Ligado desde ${new Date(t.ligadoEm).toLocaleDateString('pt-BR')}.` : 'Desligado neste momento.';
  for (const r of document.querySelectorAll('input[name="tg-modo"]')) r.checked = r.value === t.modo;
  if (t.ligado && vigiaTelegram) { clearInterval(vigiaTelegram); vigiaTelegram = null; $('#tg-link').textContent = ''; }
}
async function carregarTelegram() {
  $('#tg-situacao').textContent = 'Conferindo…';
  $('#tg-desligado').classList.add('oculto'); $('#tg-ligado').classList.add('oculto');
  try { mostrarTelegram(await chamar(window.shell.conta.telegram.eu())); } catch (e) { $('#tg-situacao').textContent = e.message; }
}
$('#tg-ligar').addEventListener('click', async (ev) => {
  try {
    const r = await ocupado(ev.currentTarget, 'Abrindo o Telegram…', () => chamar(window.shell.conta.telegram.ligar()));
    $('#tg-link').textContent = `Link (vale 15 minutos): ${r.link}`;
    $('#tg-situacao').textContent = `Esperando você tocar em "Começar" na conversa com @${r.bot}…`;
    clearInterval(vigiaTelegram);
    let vezes = 0;
    vigiaTelegram = setInterval(async () => {
      if (++vezes > 100) { clearInterval(vigiaTelegram); vigiaTelegram = null; return; } // 5 min
      try { const t = await chamar(window.shell.conta.telegram.eu()); if (t.ligado) mostrarTelegram(t); } catch { /* tenta de novo */ }
    }, 3000);
  } catch (e) { $('#tg-situacao').textContent = e.message; }
});
for (const r of document.querySelectorAll('input[name="tg-modo"]')) {
  r.addEventListener('change', async () => { try { mostrarTelegram(await chamar(window.shell.conta.telegram.modo(r.value))); } catch (e) { $('#tg-situacao').textContent = e.message; } });
}
$('#tg-testar').addEventListener('click', async (ev) => {
  try { await ocupado(ev.currentTarget, 'Mandando…', () => chamar(window.shell.conta.telegram.testar())); $('#tg-situacao').textContent = '✅ Teste enviado. Confira o Telegram.'; } catch (e) { $('#tg-situacao').textContent = e.message; }
});
$('#tg-desligar').addEventListener('click', async (ev) => {
  try { mostrarTelegram(await ocupado(ev.currentTarget, 'Desligando…', () => chamar(window.shell.conta.telegram.desligar()))); } catch (e) { $('#tg-situacao').textContent = e.message; }
});

// ---------- configurações gerais ----------
let ultimaAtualizacao = null;
function textoAtualizacao(a) {
  if (!a) return '';
  const v = `Você está na versão ${$('#versao').textContent.replace(/^v/, '')}.`;
  return {
    desligada: `${v} ${a.motivo ? a.motivo.charAt(0).toUpperCase() + a.motivo.slice(1) + '.' : 'Atualização automática desligada.'}`,
    procurando: `${v} Procurando versão nova…`,
    'em-dia': `${v} É a mais nova.`,
    baixando: `${v} Baixando a versão ${a.versao}… ${a.progresso}%`,
    pronta: `${v} A versão ${a.versao} está pronta para instalar.`,
    erro: `${v} Não deu para procurar atualização: ${a.erro}`,
  }[a.fase] || v;
}
function mostrarAtualizacaoConfig(a) {
  if (!a) return;
  ultimaAtualizacao = a;
  $('#cfg-atualizacao-texto').textContent = textoAtualizacao(a);
  $('#cfg-btn-procurar').classList.toggle('oculto', a.fase === 'desligada' || a.fase === 'pronta');
  $('#cfg-btn-procurar').disabled = a.fase === 'procurando' || a.fase === 'baixando';
  $('#cfg-btn-instalar').classList.toggle('oculto', a.fase !== 'pronta');
}
function prepararConfig() {
  const u = conta.usuario || {};
  $('#cfg-conta-quem').textContent = u.nome ? `${u.nome} · usuário "${u.usuario}" · ${PAPEL[u.papel] || u.papel}` : '';
  const admin = u.papel === 'admin';
  $('#cfg-btn-equipe').classList.toggle('oculto', !admin);
  $('#cfg-ligacao').classList.toggle('oculto', !admin);
  $('#cfg-respostas').classList.toggle('oculto', !admin);
  if (admin) carregarRespostas();
  $('#cfg-ligacao-passos').classList.add('oculto');
  mostrarAtualizacaoConfig(ultimaAtualizacao);
  window.shell.avisos.ler().then((a) => { $('#aviso-som').checked = a.som; });
  $('#aviso-resultado').textContent = '';
  carregarTelegram();
  $('#config-titulo').focus();
}
// respostas automáticas (boas-vindas e ausência) — guardadas no servidor do Atendimento
const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
function linhaFaixa(ini = '09:00', fim = '11:00') {
  const linha = el('div', { class: 'faixa' },
    el('input', { type: 'time', value: ini, 'aria-label': 'Começa às', required: '' }), ' até ',
    el('input', { type: 'time', value: fim, 'aria-label': 'Termina às', required: '' }),
    el('button', { type: 'button', class: 'btn mini', 'aria-label': 'Tirar este horário', onclick: () => linha.remove() }, 'Tirar'));
  return linha;
}
function mostrarRespostas(r) {
  $('#auto-wa').checked = r.canais.whatsapp; $('#auto-ig').checked = r.canais.instagram;
  $('#auto-bv-ligada').checked = r.boasVindas.ligada; $('#auto-bv-texto').value = r.boasVindas.texto;
  $('#auto-au-ligada').checked = r.ausencia.ligada; $('#auto-au-texto').value = r.ausencia.texto;
  $('#auto-dias').value = r.diasSemFalar;
  $('#auto-dias-semana').replaceChildren(...DIAS.map((d, i) => el('label', { class: 'marcar dia' },
    el('input', { type: 'checkbox', value: String(i), ...(r.horario.dias.includes(i) ? { checked: '' } : {}) }), d)));
  $('#auto-faixas').replaceChildren(...r.horario.faixas.map(([a, b]) => linhaFaixa(a, b)));
}
async function carregarRespostas() {
  $('#auto-erro').textContent = ''; $('#auto-ok').textContent = '';
  try { mostrarRespostas((await chamar(window.shell.conta.respostas.ler())).respostas); } catch (e) { $('#auto-erro').textContent = e.message; }
}
$('#auto-mais-faixa').addEventListener('click', () => { if ($('#auto-faixas').children.length < 4) $('#auto-faixas').append(linhaFaixa('14:00', '17:00')); });
$('#form-respostas').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('#auto-erro').textContent = ''; $('#auto-ok').textContent = '';
  const dados = {
    canais: { whatsapp: $('#auto-wa').checked, instagram: $('#auto-ig').checked },
    boasVindas: { ligada: $('#auto-bv-ligada').checked, texto: $('#auto-bv-texto').value },
    ausencia: { ligada: $('#auto-au-ligada').checked, texto: $('#auto-au-texto').value },
    diasSemFalar: Number($('#auto-dias').value),
    horario: {
      dias: [...document.querySelectorAll('#auto-dias-semana input:checked')].map((i) => Number(i.value)),
      faixas: [...document.querySelectorAll('#auto-faixas .faixa')].map((f) => [...f.querySelectorAll('input')].map((i) => i.value)),
    },
  };
  try {
    const r = await ocupado(ev.submitter || $('#form-respostas button[type=submit]'), 'Salvando…', () => chamar(window.shell.conta.respostas.salvar(dados)));
    mostrarRespostas(r.respostas);
    const ligadas = [r.respostas.boasVindas.ligada && 'boas-vindas', r.respostas.ausencia.ligada && 'ausência'].filter(Boolean);
    $('#auto-ok').textContent = ligadas.length ? `Salvo. Ligadas: ${ligadas.join(' e ')}.` : 'Salvo. As respostas automáticas estão desligadas.';
  } catch (e) { $('#auto-erro').textContent = e.message; }
});

$('#cfg-btn-senha').addEventListener('click', () => window.shell.conta.painel('senha'));
$('#cfg-btn-equipe').addEventListener('click', () => window.shell.conta.painel('equipe'));
$('#cfg-btn-disparo').addEventListener('click', () => window.shell.configDisparo());
$('#cfg-btn-procurar').addEventListener('click', () => window.shell.procurarAtualizacao());
$('#cfg-btn-instalar').addEventListener('click', () => window.shell.instalarAtualizacao());
$('#cfg-btn-ligacao').addEventListener('click', async (ev) => {
  const lista = $('#cfg-ligacao-passos');
  let passos;
  try { passos = (await ocupado(ev.currentTarget, 'Testando com a Meta…', () => chamar(window.shell.conta.diagnostico()))).passos || []; } catch (e) {
    passos = [{ item: 'Servidor do Atendimento', ok: false, detalhe: e.message }];
  }
  lista.replaceChildren(...passos.map((p) => el('li', { class: p.ok ? 'ok' : 'falha' }, el('strong', {}, (p.ok ? '✓ ' : '✗ ') + p.item), el('div', {}, p.detalhe || ''))));
  lista.classList.remove('oculto');
});

// ---------- atualização (só no Windows instalado) ----------
function mostrarAtualizacao(a) {
  const b = $('#btn-atualizacao');
  if (!a) return;
  const texto = a.fase === 'baixando' ? `Baixando versão ${a.versao}… ${a.progresso}%`
    : a.fase === 'pronta' ? `Versão ${a.versao} pronta · reiniciar`
      : a.fase === 'erro' ? 'Atualização com erro' : '';
  b.textContent = texto;
  b.title = a.fase === 'erro' ? `${a.erro}\nO app tenta de novo a cada hora (ou: menu com o seu nome → Procurar atualização agora).` : a.fase === 'pronta' ? 'Clique para reiniciar e instalar agora.' : '';
  b.disabled = a.fase !== 'pronta';
  b.className = `atualizacao ${a.fase}${texto ? '' : ' oculto'}`;
}
$('#btn-atualizacao').addEventListener('click', () => window.shell.instalarAtualizacao());
window.shell.aoAtualizacao((a) => { mostrarAtualizacao(a); mostrarAtualizacaoConfig(a); });

// ---------- início ----------
window.shell.info().then(({ aba, versao, conta: c, painel, atualizacao }) => {
  marcar(aba);
  $('#versao').textContent = 'v' + versao;
  $('#login-versao').textContent = `Versão ${versao}`;
  mostrarConta(c);
  mostrarPainel(painel);
  mostrarAtualizacao(atualizacao);
  mostrarAtualizacaoConfig(atualizacao);
});
