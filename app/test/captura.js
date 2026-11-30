'use strict';
// Teste visual: `npx electron test/captura.js <pasta-de-saida>`.
// Abre o app com dados temporários, confere que cada aba tem o seu window.api, troca de aba,
// entra e sai do modo vertical e salva capturas de tela. Não toca nos dados reais.
const { app } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const saida = path.resolve(process.argv.find((a, i) => i > 1 && !a.startsWith('-') && !a.endsWith('.js')) || path.join(os.tmpdir(), 'un-captura'));
fs.mkdirSync(saida, { recursive: true });
// dados e "apps antigos" temporários: o teste nunca lê nem migra os dados reais deste computador
app.setPath('appData', fs.mkdtempSync(path.join(os.tmpdir(), 'un-apps-')));
process.env.URBANO_PASTA_DADOS = fs.mkdtempSync(path.join(os.tmpdir(), 'un-dados-'));

// servidor do Atendimento local (mesmo código da nuvem), com clientes simulados e Meta falsa
const { spawn } = require('child_process');
const PORTA_AT = 8797;
const servidorAt = spawn('node', [path.join(__dirname, '..', '..', 'atendimento', 'servidor', 'dev.mjs'), '--porta', String(PORTA_AT), '--meta-falsa', '--chave', 'teste'], { stdio: 'ignore' });
process.on('exit', () => servidorAt.kill());
process.env.URBANO_SERVIDOR = `http://127.0.0.1:${PORTA_AT}`; // login e Atendimento usam o servidor local
const simular = (dados) => fetch(`http://127.0.0.1:${PORTA_AT}/dev/simular`, { method: 'POST', body: JSON.stringify(dados) }).then((r) => r.json());

// microfone de mentira (tom de teste) e permissão automática, para testar a gravação de áudio
app.commandLine.appendSwitch('use-fake-device-for-media-stream');
app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
const principal = require('../main.js');
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
const relatorio = [];
const conferir = (nome, ok, extra = '') => { relatorio.push(`${ok ? 'OK  ' : 'FALHOU'} ${nome}${extra ? ' — ' + extra : ''}`); };

async function capturar(nome) {
  const win = principal.janela();
  const img = await win.webContents.capturePage();
  const telas = principal.telas();
  // compõe a barra + a tela visível numa imagem só
  const visivel = [principal.aba(), telas[principal.aba()]];
  fs.writeFileSync(path.join(saida, `${nome}-barra.png`), img.toPNG());
  if (principal.painel()) return; // login/equipe: o painel é a própria janela, as abas estão escondidas
  try {
    fs.writeFileSync(path.join(saida, `${nome}-tela.png`), (await visivel[1].webContents.capturePage()).toPNG());
  } catch (e) {
    // tela do computador bloqueada/desligada: sem captura, mas as conferências continuam
    if (!/display surface/i.test(String(e && e.message))) throw e;
    if (!capturar.avisou) { capturar.avisou = true; relatorio.push('AVISO tela bloqueada: capturas das abas puladas'); }
  }
}

const shellJs = (js) => principal.janela().webContents.executeJavaScript(js);
const visivelNoShell = (sel) => shellJs(`!document.querySelector(${JSON.stringify(sel)}).classList.contains('oculto')`);
async function preencherEnviar(form, campos) {
  return shellJs(`(() => { ${Object.entries(campos).map(([id, v]) => `document.getElementById(${JSON.stringify(id)}).value = ${JSON.stringify(v)};`).join(' ')}
    document.getElementById(${JSON.stringify(form)}).requestSubmit(); return true; })()`);
}

app.whenReady().then(async () => {
  try {
    await espera(3000);
    const t = principal.telas();

    // ---------- login ----------
    conferir('login: sem conta, abre no primeiro acesso e esconde as abas', await visivelNoShell('#form-admin') && !(await visivelNoShell('#form-entrar'))
      && principal.painel() !== null);
    await capturar('0-login-primeiro-acesso');
    await preencherEnviar('form-admin', { 'admin-chave': 'errada', 'admin-nome': 'Rayan Luiz', 'admin-usuario': 'rayan', 'admin-senha': 'senha-do-rayan', 'admin-senha2': 'senha-do-rayan' });
    await espera(800);
    const erroChave = await shellJs("document.getElementById('admin-erro').textContent");
    conferir('login: chave de instalação errada é recusada', /inválida/.test(erroChave), erroChave);
    await preencherEnviar('form-admin', { 'admin-chave': 'teste', 'admin-nome': 'Rayan Luiz', 'admin-usuario': 'rayan', 'admin-senha': 'senha-do-rayan', 'admin-senha2': 'senha-do-rayan' });
    await espera(1500);
    conferir('login: criou o administrador e mostrou as abas', !(await visivelNoShell('#painel-login')) && principal.painel() === null
      && (await shellJs("document.getElementById('conta-nome').textContent")) === 'Rayan');

    const apiSorteio = await t.sorteio.webContents.executeJavaScript('Object.keys(window.api).sort().join(",")');
    const apiDisparo = await t.disparo.webContents.executeJavaScript('Object.keys(window.api).sort().join(",")');
    conferir('sorteio tem o seu window.api', apiSorteio.includes('janelaVertical') && !apiSorteio.includes('envio'), apiSorteio.slice(0, 60) + '...');
    conferir('disparo tem o seu window.api', apiDisparo.includes('envio') && !apiDisparo.includes('janelaVertical'), apiDisparo);
    const hist = await t.sorteio.webContents.executeJavaScript('window.api.historicoObter()');
    conferir('IPC do sorteio responde (histórico)', Array.isArray(hist.itens), JSON.stringify(hist).slice(0, 80));
    const aj = await t.disparo.webContents.executeJavaScript('window.api.ajustes.ler()');
    conferir('IPC do disparo responde (ajustes)', aj.ok === true, JSON.stringify(aj).slice(0, 120));
    const tituloS = await t.sorteio.webContents.executeJavaScript('document.title');
    const tituloD = await t.disparo.webContents.executeJavaScript('document.title');
    conferir('páginas carregadas', /Sorteio/.test(tituloS) && /Disparo/.test(tituloD), `${tituloS} | ${tituloD}`);

    await capturar('1-sorteio');
    principal.mostrarAba('disparo');
    await espera(600);
    conferir('trocou para o disparo', principal.aba() === 'disparo');
    await capturar('2-disparo');
    await t.disparo.webContents.executeJavaScript("ir('config').then(() => { const h = [...document.querySelectorAll('h2')].find((e) => /WhatsApp/.test(e.textContent)); h.scrollIntoView(); return !!h; })");
    await espera(500);
    const temWhats = await t.disparo.webContents.executeJavaScript("typeof window.api.whatsapp.salvar === 'function' && !!document.querySelector('input[type=password]')");
    conferir('disparo: seção WhatsApp nas Configurações', temWhats);
    await capturar('2b-disparo-whatsapp');
    // editor de mensagem: formatação, citação, rodapé, botões e prévia igual ao WhatsApp
    t.disparo.webContents.executeJavaScript(`editarMensagem({ id: 'x', nome: 'Comércio local', rodape: 'Urbano Norte · Feito na nossa cidade',
      botoes: { site: { texto: 'Baixar o app', url: 'https://urbanonorte.com.br' }, sair: true },
      corpo: '*A crise apertou. A solução é local.*\\n\\n> A crise apertou, o comércio sentiu, muita porta fechou.\\n\\n> Mas a solução não vem de fora. Vem daqui.\\n\\nOlá, {{nome|passageiro}}! Com a Urbano Norte:\\n- o dinheiro fica na cidade\\n- gera emprego aqui\\n\\n_Impulsione o comércio local._' })`);
    await espera(900);
    const previaEd = await t.disparo.webContents.executeJavaScript(`(() => { const b = document.querySelector('#dialogo .previa-whats');
      return { citacoes: b.querySelectorAll('blockquote').length, negrito: (b.querySelector('strong') || {}).textContent, lista: b.querySelectorAll('ul li').length,
        italico: (b.querySelector('em') || {}).textContent, rodape: (b.querySelector('.balao-rodape') || {}).textContent, botoes: [...b.querySelectorAll('.balao-botoes span')].map((x) => x.textContent),
        nome: b.textContent.includes('Olá, Maria!'), barra: document.querySelectorAll('#dialogo .ferramenta').length }; })()`);
    conferir('disparo: prévia formata negrito, itálico, citação e lista', previaEd.citacoes === 2 && previaEd.negrito === 'A crise apertou. A solução é local.' && previaEd.lista === 2 && previaEd.italico === 'Impulsione o comércio local.' && previaEd.nome, JSON.stringify(previaEd));
    conferir('disparo: prévia mostra rodapé e botões', previaEd.rodape === 'Urbano Norte · Feito na nossa cidade' && previaEd.botoes.join('|') === '↗ Baixar o app|↩ Não quero receber' && previaEd.barra === 7, JSON.stringify(previaEd.botoes));
    // botão Citação: transforma as linhas selecionadas
    const citou = await t.disparo.webContents.executeJavaScript(`(() => { const ta = document.querySelector('#dialogo textarea'); ta.value = 'linha um\\nlinha dois'; ta.setSelectionRange(0, ta.value.length);
      [...document.querySelectorAll('#dialogo .ferramenta')].find((b) => /Citação/.test(b.textContent)).click(); return ta.value; })()`);
    conferir('disparo: botão Citação põe "> " em cada linha', citou === '> linha um\n> linha dois', JSON.stringify(citou));
    await t.disparo.webContents.executeJavaScript(`(() => { const ta = document.querySelector('#dialogo textarea'); ta.value = '*A crise apertou. A solução é local.*\\n\\n> A crise apertou, o comércio sentiu, muita porta fechou.\\n\\n> Mas a solução não vem de fora. Vem daqui.\\n\\nOlá, {{nome|passageiro}}! Com a Urbano Norte:\\n- o dinheiro fica na cidade\\n- gera emprego aqui\\n\\n_Impulsione o comércio local._'; ta.dispatchEvent(new Event('input')); })()`);
    await espera(500);
    await capturar('2c-disparo-editor');
    await t.disparo.webContents.executeJavaScript("document.getElementById('dialogo').close()");
    principal.mostrarAba('sorteio');
    await espera(400);

    // ---------- Atendimento ----------
    await simular({ de: '556492937604', nome: 'Ana Paula', texto: 'Boa tarde! Esqueci minha bolsa no carro ontem à noite 😥', minutosAtras: 12 });
    await simular({ de: '556492937604', nome: 'Ana Paula', tipo: 'image', texto: 'Foto da bolsa', minutosAtras: 11 });
    await simular({ de: '556299990000', nome: 'João Victor', texto: 'Qual o valor da corrida até o aeroporto?', minutosAtras: 3 });
    await simular({ de: '556481110000', nome: 'Carla', texto: 'Obrigada pelo atendimento!', minutosAtras: 60 * 30 });
    await simular({ canal: 'instagram', de: '9001', nome: 'Bia Souza', usuario: 'bia.souza', tipo: 'image', texto: '', minutosAtras: 1.2 });
    await simular({ canal: 'instagram', de: '9001', nome: 'Bia Souza', usuario: 'bia.souza', tipo: 'audio', texto: '', minutosAtras: 1.1 });
    await simular({ canal: 'instagram', de: '9001', nome: 'Bia Souza', usuario: 'bia.souza', texto: 'Oi! Vocês fazem corrida pra Montividiu?', minutosAtras: 1 });
    await simular({ de: '556299990000', nome: 'João Victor', tipo: 'audio', minutosAtras: 2 });
    const ta = t.atendimento.webContents;
    const cfgConta = await ta.executeJavaScript('window.api.config.ler()');
    conferir('atendimento: usa a conta logada', cfgConta.ok && cfgConta.dados.porConta && cfgConta.dados.configurado && cfgConta.dados.operador === 'Rayan Luiz', JSON.stringify(cfgConta));
    await ta.executeJavaScript('iniciar()');
    principal.mostrarAba('atendimento');
    // o contador da aba vem da vigia, que confere o servidor a cada 20 s
    let contador = '';
    for (let i = 0; i < 25 && contador !== '8'; i++) { await espera(1000); contador = await shellJs("document.getElementById('contador-atendimento').textContent"); }
    conferir('atendimento: contador de não lidas na aba', contador === '8', `contador=${contador}`);
    const nomes = await ta.executeJavaScript("[...document.querySelectorAll('.item-nome')].map(e => e.textContent)");
    conferir('atendimento: lista WhatsApp e Instagram juntos, mais recente primeiro', JSON.stringify(nomes) === JSON.stringify(['Bia Souza', 'João Victor', 'Ana Paula', 'Carla']), JSON.stringify(nomes));
    const selos = await ta.executeJavaScript("[...document.querySelectorAll('.lista .canal')].map(e => e.textContent).join(',')");
    conferir('atendimento: selo do canal em cada conversa', selos === 'IG,WA,WA,WA', selos);
    await ta.executeJavaScript("[...document.querySelectorAll('.filtros.canais button')].find(b => b.classList.contains('canal-instagram')).click()");
    await espera(1200);
    const soIg = await ta.executeJavaScript("[...document.querySelectorAll('.item-nome')].map(e => e.textContent).join(',')");
    conferir('atendimento: filtro só Instagram', soIg === 'Bia Souza', soIg);
    await ta.executeJavaScript("document.querySelector('.lista li button').click()");
    await espera(1200);
    const ident = await ta.executeJavaScript("document.querySelector('.conversa-topo .numero').textContent");
    conferir('atendimento: conversa do Instagram mostra o @', ident === 'Instagram · @bia.souza', ident);
    await ta.executeJavaScript("(() => { const t = document.getElementById('texto'); t.value = 'Fazemos sim, Bia! Chama pelo app Urbano Norte 🚗'; document.getElementById('btn-enviar').click(); })()");
    await espera(1500);
    const respIg = await ta.executeJavaScript("(() => { const b = [...document.querySelectorAll('.bolha.saida')].pop(); return b ? b.textContent : ''; })()");
    conferir('atendimento: responde no Instagram', /Fazemos sim, Bia/.test(respIg), respIg.slice(0, 60));
    // o CDN do Instagram manda foto e áudio como "octet-stream": o app reconhece pelo arquivo e mostra na conversa
    await ta.executeJavaScript("[...document.querySelectorAll('.midia .btn')].find(b => b.textContent.includes('Ver foto')).click()");
    await espera(1500);
    await ta.executeJavaScript("[...document.querySelectorAll('.midia .btn')].find(b => b.textContent.includes('Ouvir')).click()");
    await espera(1500);
    const igMidia = await ta.executeJavaScript("({ foto: !!document.querySelector('.midia img[src^=\"data:image/png\"]'), audio: !!document.querySelector('.midia audio[src^=\"data:audio/wav\"]') })");
    conferir('atendimento: foto e áudio do Instagram aparecem na conversa (sem abrir arquivo de texto)', igMidia.foto && igMidia.audio, JSON.stringify(igMidia));
    const anexoIg = await ta.executeJavaScript("document.getElementById('btn-anexo').disabled");
    conferir('atendimento: no Instagram o botão de anexo fica desligado', anexoIg === true);
    conferir('atendimento: no Instagram o botão de áudio fica desligado', await ta.executeJavaScript("document.getElementById('btn-microfone').disabled") === true);
    await capturar('4b-atendimento-instagram');
    await ta.executeJavaScript("[...document.querySelectorAll('.filtros.canais button')].find(b => b.textContent === 'Todos').click()");
    await espera(1200);
    await ta.executeJavaScript("[...document.querySelectorAll('.lista li button')].find(b => b.textContent.includes('João')).click()");
    await espera(1200);
    await ta.executeJavaScript("[...document.querySelectorAll('.midia .btn')].find(b => b.textContent.includes('Ouvir')).click()");
    await espera(1500);
    const player = await ta.executeJavaScript("!!document.querySelector('.midia audio[src^=\"data:audio\"]')");
    conferir('atendimento: áudio toca dentro da conversa', player);
    await capturar('4c-atendimento-audio');
    await capturar('4-atendimento-lista');
    await ta.executeJavaScript("[...document.querySelectorAll('.lista li button')].find(b => b.textContent.includes('Ana Paula')).click()");
    await espera(1200);
    await ta.executeJavaScript("document.querySelector('.midia .btn').click()");
    await espera(1200);
    const temFoto = await ta.executeJavaScript("!!document.querySelector('.midia img')");
    conferir('atendimento: foto do cliente aparece na conversa', temFoto);
    // salvar a foto no computador: troca a caixa "Salvar como" por um caminho temporário
    {
      const { dialog, shell } = require('electron');
      const destino = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'un-salvar-')), 'foto.jpg');
      const [orig, origMostrar] = [dialog.showSaveDialog, shell.showItemInFolder];
      let sugerido = '';
      dialog.showSaveDialog = async (_w, o) => { sugerido = (o || _w).defaultPath; return { canceled: false, filePath: destino }; };
      shell.showItemInFolder = () => {};
      const naBolha = await ta.executeJavaScript("!!document.querySelector('.midia:has(img) button')");
      await ta.executeJavaScript("document.querySelector('.midia img').click()");
      await espera(400);
      await capturar('5d-atendimento-foto-ampliada');
      await ta.executeJavaScript("[...document.querySelectorAll('#dialogo .btn')].find(b => b.textContent.includes('Salvar')).click()");
      await espera(1500);
      await ta.executeJavaScript("document.getElementById('dialogo').close()");
      conferir('atendimento: foto na conversa sem botão; o Salvar fica na foto ampliada', !naBolha);
      dialog.showSaveDialog = orig; shell.showItemInFolder = origMostrar;
      const tam = fs.existsSync(destino) ? fs.statSync(destino).size : 0;
      conferir('atendimento: botão Salvar grava a foto do cliente no computador', tam > 0 && /Downloads/i.test(sugerido), `bytes=${tam} sugerido=${sugerido}`);
    }
    await ta.executeJavaScript("(() => { const t = document.getElementById('texto'); t.value = 'Oi Ana! Já falamos com o motorista, ele guardou sua bolsa. Pode buscar hoje às 18h.'; document.getElementById('btn-enviar').click(); })()");
    await espera(1500);
    const ultima = await ta.executeJavaScript("(() => { const b = [...document.querySelectorAll('.bolha.saida')].pop(); return b ? b.textContent : ''; })()");
    // mandar foto: confirmação com legenda e a foto aparece na conversa
    const PNG1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    await ta.executeJavaScript(`(() => { const b = Uint8Array.from(atob('${PNG1}'), (c) => c.charCodeAt(0));
      prepararArquivo({ nome: 'comprovante.png', tipo: 'image/png', tamanho: b.length, dataUrl: 'data:image/png;base64,${PNG1}', bytes: b }); })()`);
    await espera(500);
    await capturar('5c-atendimento-mandar-foto');
    await ta.executeJavaScript("(() => { document.querySelector('#dialogo .legenda').value = 'Comprovante da corrida'; [...document.querySelectorAll('#dialogo .btn.principal')].pop().click(); })()");
    await espera(2000);
    const fotoEnviada = await ta.executeJavaScript("(() => { const b = [...document.querySelectorAll('.bolha.saida')].pop(); return b ? { img: !!b.querySelector('img'), texto: b.textContent } : null; })()");
    conferir('atendimento: manda foto com legenda e ela aparece na conversa', fotoEnviada && fotoEnviada.img && /Comprovante da corrida/.test(fotoEnviada.texto), JSON.stringify(fotoEnviada));
    // gravar e mandar áudio de voz (microfone de mentira do Chromium)
    await ta.executeJavaScript("document.getElementById('btn-microfone').click()");
    await espera(2600);
    const gravando = await ta.executeJavaScript("(() => { const g = document.getElementById('gravando'); return g ? { tempo: document.getElementById('grav-tempo').textContent, barraOculta: getComputedStyle(document.querySelector('.escrever:not(.gravando)')).display === 'none' } : null; })()");
    conferir('atendimento: botão 🎤 grava com contador de tempo', gravando && /^0:0[1-3]$/.test(gravando.tempo) && gravando.barraOculta, JSON.stringify(gravando));
    await capturar('5e-atendimento-gravando-audio');
    // pausa: o tempo para e o trecho pausado não entra no áudio
    await ta.executeJavaScript("document.getElementById('btn-pausar').click()");
    const t1 = await ta.executeJavaScript("document.getElementById('grav-tempo').textContent");
    await espera(2500);
    const pausa = await ta.executeJavaScript("({ tempo: document.getElementById('grav-tempo').textContent, dica: document.getElementById('grav-dica').textContent, botao: document.getElementById('btn-pausar').textContent })");
    conferir('atendimento: Pausar congela o tempo da gravação', pausa.tempo === t1 && pausa.dica === 'Pausado' && /Continuar/.test(pausa.botao), JSON.stringify({ t1, ...pausa }));
    await ta.executeJavaScript("document.getElementById('btn-pausar').click()");
    await espera(1000);
    await ta.executeJavaScript("document.getElementById('btn-enviar-audio').click()");
    let audioEnviado = null;
    for (let i = 0; i < 20 && !(audioEnviado && audioEnviado.ogg); i++) {
      await espera(400);
      audioEnviado = await ta.executeJavaScript("(() => { const b = [...document.querySelectorAll('.bolha.saida')].pop(); const a = b && b.querySelector('audio'); return { ogg: !!(a && a.src.startsWith('data:audio/ogg')), barraVolta: !document.querySelector('.escrever').hidden && !document.getElementById('gravando') }; })()");
    }
    const duracaoOgg = await ta.executeJavaScript("new Promise((ok) => { const a = [...document.querySelectorAll('.bolha.saida audio')].pop(); if (!a) return ok(0); if (a.readyState >= 1) return ok(a.duration); a.onloadedmetadata = () => ok(a.duration); a.onerror = () => ok(-1); setTimeout(() => ok(-2), 3000); })");
    conferir('atendimento: áudio gravado vai como OGG e aparece tocável na conversa', audioEnviado && audioEnviado.ogg && audioEnviado.barraVolta && duracaoOgg > 2.8 && duracaoOgg < 4.6, /* sem a pausa de 2,5 s */ JSON.stringify({ ...audioEnviado, duracaoOgg }));
    await capturar('5f-atendimento-audio-enviado');
    await ta.executeJavaScript("document.getElementById('btn-microfone').click()");
    await espera(1200);
    await ta.executeJavaScript("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
    await espera(600);
    const cancelou = await ta.executeJavaScript("!document.getElementById('gravando') && !document.querySelector('.escrever').hidden");
    conferir('atendimento: Esc cancela a gravação sem enviar', cancelou);
    conferir('atendimento: resposta enviada aparece com o nome de quem respondeu', /Rayan/.test(ultima) && /guardou sua bolsa/.test(ultima), ultima.slice(0, 80));
    // conta os "toca o som" que o app manda para a barra (a vigia confere o servidor a cada 20 s)
    let sons = 0;
    const wcShell = principal.janela().webContents;
    const enviarOriginal = wcShell.send.bind(wcShell);
    wcShell.send = (canal, ...a) => { if (canal === 'shell:som') sons++; return enviarOriginal(canal, ...a); };
    await simular({ de: '556492937604', nome: 'Ana Paula', texto: 'Muito obrigada!! 🙏' });
    let chegou = false; // a tela confere o servidor a cada 4 s: espera até 10 s
    for (let i = 0; i < 20 && !chegou; i++) { await espera(500); chegou = await ta.executeJavaScript("[...document.querySelectorAll('.bolha.entrada')].some(b => b.textContent.includes('Muito obrigada'))"); }
    const visibilidade = await ta.executeJavaScript('document.visibilityState');
    // com a tela do computador bloqueada/coberta a aba fica "hidden" e para de se atualizar sozinha (de propósito)
    if (!chegou && visibilidade === 'hidden') relatorio.push('AVISO tela bloqueada/coberta: "mensagem aparece sozinha" não pôde ser conferida');
    else conferir('atendimento: mensagem nova do cliente aparece sozinha na conversa aberta', chegou, chegou ? '' : `visibilidade=${visibilidade}`);
    for (let i = 0; i < 50 && !sons; i++) await espera(500);
    wcShell.send = enviarOriginal;
    conferir('avisos: mensagem nova do cliente toca o som de aviso', sons === 1, `sons=${sons}`);
    const teste = await shellJs('window.shell.avisos.testar()');
    conferir('avisos: botão Testar aviso mostra o aviso do sistema', teste.mostrou === true, JSON.stringify(teste));
    await capturar('5-atendimento-conversa');
    await ta.executeJavaScript("document.querySelector('.conversa-topo .btn-icone').click()");
    await espera(300);
    await ta.executeJavaScript("(() => { const c = document.querySelector('.conversa-topo input.apelido'); c.value = 'Passageira Ana (bolsa)'; c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()");
    await espera(1500);
    const apelido = await ta.executeJavaScript("[document.querySelector('.conversa-topo .nome').textContent, document.querySelector('.conversa-topo .numero').textContent, [...document.querySelectorAll('.lista .item-nome')].map(e => e.textContent).join('|')]");
    conferir('atendimento: renomear contato muda o topo e a lista e mostra o nome do perfil', apelido[0] === 'Passageira Ana (bolsa)' && /no perfil: Ana Paula/.test(apelido[1]) && apelido[2].includes('Passageira Ana (bolsa)'), JSON.stringify(apelido));
    await capturar('5b-atendimento-apelido');
    await ta.executeJavaScript("document.querySelectorAll('.lista li button')[2] && [...document.querySelectorAll('.lista li button')].find(b => b.textContent.includes('Carla')).click()");
    await espera(1200);
    const fechada = await ta.executeJavaScript("!!document.querySelector('.fechada-aviso') && !document.getElementById('texto')");
    conferir('atendimento: conversa com mais de 24 h não deixa escrever e explica o motivo', fechada);
    await capturar('6-atendimento-janela-fechada');
    principal.mostrarAba('sorteio');
    await espera(300);

    const antes = principal.janela().getContentSize();
    await t.sorteio.webContents.executeJavaScript('alternarVertical(true)');
    await espera(1200);
    const [lv, av] = principal.janela().getContentSize();
    const b = t.sorteio.getBounds();
    conferir('modo vertical: janela 9:16 e tela cobre a barra', Math.abs(lv / av - 9 / 16) < 0.02 && b.y === 0 && b.height === av, `${lv}x${av}, tela y=${b.y} h=${b.height}`);
    principal.mostrarAba('disparo');
    conferir('no modo vertical não troca de aba', principal.aba() === 'sorteio');
    fs.writeFileSync(path.join(saida, '3-vertical-tela.png'), (await t.sorteio.webContents.capturePage()).toPNG());
    await t.sorteio.webContents.executeJavaScript('alternarVertical(false)');
    await espera(1200);
    const depois = principal.janela().getContentSize();
    const b2 = t.sorteio.getBounds();
    conferir('saiu do vertical: tamanho e barra voltaram', depois[0] === antes[0] && depois[1] === antes[1] && b2.y === 48, `${antes} -> ${depois}, y=${b2.y}`);

    // ---------- configurações gerais ----------
    conferir('atendimento: sem o botão "WhatsApp" no topo (foi para Configurações)', !(await ta.executeJavaScript("[...document.querySelectorAll('.lado-titulo button')].some(b => b.textContent.trim() === 'WhatsApp')")));
    conferir('atendimento: filtro de canal com ícones', await ta.executeJavaScript("document.querySelectorAll('.filtros.canais svg.icone-canal').length === 2"));
    await shellJs("window.shell.conta.painel('config')");
    await espera(800);
    conferir('configurações: o painel cobre as abas', await visivelNoShell('#painel-config') && principal.painel() === 'config');
    await shellJs("document.getElementById('cfg-btn-ligacao').click()");
    await espera(2500);
    const passosCfg = await shellJs("document.getElementById('cfg-ligacao-passos').textContent");
    conferir('configurações: testar conexão mostra o resultado', passosCfg.length > 0, passosCfg.slice(0, 90));
    await capturar('6b-configuracoes');
    const tgTexto = await shellJs("document.getElementById('tg-situacao').textContent");
    conferir('configurações: Telegram sem token no servidor explica o que falta', /TELEGRAM_TOKEN/.test(tgTexto), tgTexto);
    const textoBv = await shellJs("document.getElementById('auto-bv-texto').value");
    conferir('configurações: respostas automáticas carregam do servidor (desligadas)', /Urbano Norte/.test(textoBv) && !(await shellJs("document.getElementById('auto-bv-ligada').checked")), textoBv.slice(0, 50));
    await shellJs("(() => { document.getElementById('auto-bv-ligada').checked = true; document.getElementById('auto-bv-texto').value = 'Olá, {nome}! Seja bem-vindo(a) à Urbano Norte.'; document.querySelector('#form-respostas button[type=submit]').click(); })()");
    await espera(1500);
    const salvoAuto = await shellJs("document.getElementById('auto-ok').textContent + '|' + document.getElementById('auto-erro').textContent");
    conferir('configurações: salvar liga a mensagem de boas-vindas', /Ligadas: boas-vindas/.test(salvoAuto), salvoAuto);
    await shellJs("document.getElementById('cfg-respostas').scrollIntoView()");
    await espera(300);
    await capturar('6c-respostas-automaticas');
    await shellJs("document.getElementById('cfg-btn-disparo').click()");
    await espera(1500);
    const rotaDisparo = await t.disparo.webContents.executeJavaScript("(document.querySelector('#tela h1') || {}).textContent || ''");
    conferir('configurações: botão do Disparo abre as configurações dele', principal.painel() === null && principal.aba() === 'disparo' && rotaDisparo === 'Configurações', `${principal.aba()} / ${rotaDisparo}`);

    // ---------- equipe ----------
    await shellJs("window.shell.conta.painel('equipe')");
    await espera(800);
    conferir('equipe: o painel cobre as abas', await visivelNoShell('#painel-equipe') && principal.painel() !== null);
    await preencherEnviar('form-novo', { 'novo-nome': 'Maria Silva', 'novo-usuario': 'maria.silva', 'novo-senha': 'senha-da-maria' });
    await espera(1000);
    const linhas = await shellJs("[...document.querySelectorAll('#equipe-lista tr')].map((tr) => tr.cells[0].textContent + '|' + tr.cells[2].textContent).join(';')");
    conferir('equipe: adicionou a atendente', /Maria Silva\|Atendente/.test(linhas) && /Rayan Luiz/.test(linhas), linhas);
    const aviso = await shellJs("document.getElementById('equipe-aviso').textContent");
    conferir('equipe: mostra usuário e senha para passar à pessoa', /maria\.silva/.test(aviso) && /senha-da-maria/.test(aviso), aviso.slice(0, 90));
    await capturar('7-equipe');
    await shellJs("document.querySelector('#painel-equipe .btn-voltar').click()");
    await espera(500);
    conferir('equipe: voltar mostra as abas de novo', !(await visivelNoShell('#painel-equipe')) && principal.painel() === null);

    // ---------- sair e entrar como outra pessoa ----------
    await shellJs('window.shell.conta.sair()');
    await espera(1200);
    conferir('sair: volta para a tela de entrar', await visivelNoShell('#form-entrar') && principal.painel() !== null);
    await preencherEnviar('form-entrar', { 'entrar-usuario': 'maria.silva', 'entrar-senha': 'errada' });
    await espera(1000);
    const erroSenha = await shellJs("document.getElementById('entrar-erro').textContent");
    conferir('entrar: senha errada mostra o aviso', /incorretos/.test(erroSenha), erroSenha);
    await capturar('8-login');
    await preencherEnviar('form-entrar', { 'entrar-usuario': 'maria.silva', 'entrar-senha': 'senha-da-maria' });
    await espera(2000);
    const cfgMaria = await ta.executeJavaScript('window.api.config.ler()');
    conferir('entrar: Maria entra e o Atendimento passa a usar o nome dela', !(await visivelNoShell('#painel-login')) && cfgMaria.dados.operador === 'Maria Silva' && cfgMaria.dados.admin === false,
      JSON.stringify(cfgMaria.dados));
    const ajM = await t.disparo.webContents.executeJavaScript('window.api.ajustes.ler()');
    conferir('disparo: o nome vem da conta', ajM.dados.operador === 'Maria Silva' && ajM.dados.operadorPelaConta === true, JSON.stringify(ajM.dados).slice(0, 120));
    const eq = await shellJs('window.shell.conta.equipe.listar()');
    conferir('atendente não vê a equipe', eq.ok === false && /administrador/.test(eq.erro), eq.erro);
  } catch (e) {
    conferir('execução', false, e.stack);
  }
  const texto = relatorio.join('\n');
  fs.writeFileSync(path.join(saida, 'relatorio.txt'), texto + '\n');
  console.log(texto);
  app.exit(relatorio.some((l) => l.startsWith('FALHOU')) ? 1 : 0);
});
