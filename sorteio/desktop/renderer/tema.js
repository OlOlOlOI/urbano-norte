// Personalização visual: cores da marca, logo, nome do sorteio e animação de abertura.
// "Visual do sorteio" troca entre o padrão (personalizável) e o visual "Fim de ano" (editorial: papel claro, faixa
// grafite à esquerda, nome enorme com grifo verde, prêmios em blocos). O visual padrão continua salvo.
(function () {
  const ESPECIAL = { titulo: 'Fim de ano', total: 4, premioPass: 'R$500', premioMot: 'R$250', nota: 'Orgulho de estar aqui.' };
  const PADRAO = { rotulo: 'Pessoa sorteada', nome: '', corBotao: '#00a651', corDestaque: '#68c52f', corEscuro: '#2b2a2c', abertura: true, fundo: 'hexagonos', celebrar: true, logo: null, logoPoster: null, estilo: 'padrao', especial: ESPECIAL };
  const CORES_MARCA = { corBotao: '#00a651', corDestaque: '#68c52f', corEscuro: '#2b2a2c' };
  const EMBLEMA = 'assets/emblema.png';
  let tema = { ...PADRAO };

  const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const luminancia = (h) => {
    const [r, g, b] = hex2rgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const escurecer = (h, f) => '#' + hex2rgb(h).map((v) => Math.round(v * (1 - f)).toString(16).padStart(2, '0')).join('');
  const contraste = (a, b) => { const [x, y] = [luminancia(a), luminancia(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

  const festa = () => tema.estilo === 'fimdeano';
  const esp = () => ({ ...ESPECIAL, ...(tema.especial || {}) });

  function aplicar() {
    const raiz = document.documentElement.style;
    const cores = festa() ? CORES_MARCA : tema; // o Fim de ano usa sempre as cores da marca
    document.documentElement.dataset.estilo = festa() ? 'fimdeano' : 'padrao';
    raiz.setProperty('--verde', cores.corBotao);
    raiz.setProperty('--sombra-botao', escurecer(cores.corBotao, 0.28));
    // Texto branco no botão (padrão da marca), salvo se o contraste ficar muito baixo.
    raiz.setProperty('--sobre-botao', contraste('#ffffff', cores.corBotao) >= 3 ? '#ffffff' : cores.corEscuro);
    raiz.setProperty('--lima', cores.corDestaque);
    raiz.setProperty('--carvao', cores.corEscuro);

    // Na tela, a logo escolhida é exibida como está (GIF animado continua tocando). O quadro completo e sem fundo
    // (logoPoster) só é usado onde precisa de imagem parada: imagem dos Stories e vídeo.
    const logo = tema.logo || EMBLEMA;
    ['logoMarca', 'logoBilhete', 'logoVertical', 'festaLogo'].forEach((id) => {
      if ($(id).getAttribute('src') !== logo) $(id).src = logo; // não reinicia o GIF a cada ajuste de cor ou de texto
      $(id).classList.toggle('logo-personalizada', !!tema.logo);
    });

    const nome = $('nomeSorteio');
    nome.textContent = tema.nome;
    nome.hidden = !tema.nome.trim();
    $('rotuloBilhete').textContent = tema.rotulo.trim() || PADRAO.rotulo;
    const e = esp();
    $('festaTitulo').textContent = e.titulo.trim() || ESPECIAL.titulo;
    $('festaNota').textContent = e.nota.trim();
    $('festaRotulo').textContent = tema.rotulo.trim() || PADRAO.rotulo;
    $('festaPremioPass').textContent = e.premioPass.trim(); $('festaBoxPass').hidden = !e.premioPass.trim();
    $('festaPremioMot').textContent = e.premioMot.trim(); $('festaBoxMot').hidden = !e.premioMot.trim();
    $('camposPadrao').hidden = festa();
    $('camposEspecial').hidden = !festa();
    atualizarFesta(ultimaFesta.c, ultimaFesta.classe);
    // no papel claro do Fim de ano não há animação de fundo; a chuva de confete ao sortear continua
    if (window.fundoAnimado) window.fundoAnimado.definir(festa() ? 'nenhum' : tema.fundo, tema.celebrar);
  }

  // ---------- Visual "Fim de ano" ----------
  let ultimaFesta = { c: {}, classe: 'vazio' };
  const nomeAtual = () => (festa() ? (esp().titulo.trim() || ESPECIAL.titulo) : tema.nome.trim());
  // Posição deste sorteio entre os do Fim de ano (o histórico guarda o nome do sorteio em cada item).
  function numeroDoSorteio(c, pronto) {
    const lista = (typeof estado !== 'undefined' && estado.historico ? estado.historico : []).filter((h) => h.nomeSorteio === nomeAtual())
      .sort((a, b) => String(a.quando).localeCompare(String(b.quando)));
    if (!pronto) return lista.length + 1;
    const i = lista.findIndex((h) => h.os === c.os && h.passageira === c.passageira);
    return i >= 0 ? i + 1 : lista.length + 1; // recém-sorteado: ainda entrando no histórico
  }
  // O grifo verde fica no fim do nome: a última palavra, com a partícula antes dela ("dos Santos", "da Silva").
  function partesDoNome(nome) {
    const p = String(nome).trim().split(/\s+/);
    if (p.length < 2) return [String(nome).trim(), ''];
    let k = p.length - 1;
    if (k > 1 && /^(da|de|do|das|dos|e)$/i.test(p[k - 1])) k--;
    return [p.slice(0, k).join(' '), p.slice(k).join(' ')];
  }
  function atualizarFesta(c, classe) {
    ultimaFesta = { c: c || {}, classe: classe || 'vazio' };
    c = ultimaFesta.c;
    const pronto = ultimaFesta.classe === 'pronto';
    $('festa').className = 'festa ' + ultimaFesta.classe;
    const [ini, fim] = pronto ? partesDoNome(c.passageira || '—') : ['Vamos', 'sortear?'];
    const nome = $('festaNome');
    nome.textContent = ini ? ini + ' ' : '';
    if (fim) { const em = document.createElement('em'); em.textContent = fim; nome.appendChild(em); }
    $('festaDia').textContent = (pronto && c.dia) || '—';
    $('festaMot').textContent = (pronto && c.motorista) || '—';
    $('festaOS').textContent = (pronto && c.os) || '—';
    const total = Number(esp().total) || 0;
    const n = numeroDoSorteio(c, pronto);
    $('festaNum').textContent = total ? `Nº ${Math.min(n, 99)} de ${total}` : `Nº ${n}`;
    if (festa()) requestAnimationFrame(ajustarFesta);
  }
  // Nome em até 3 linhas e valores da tabela em 1 linha: a letra diminui se precisar.
  function ajustarFesta() {
    const caber = (el, linhas) => {
      el.style.fontSize = '';
      let tam = parseFloat(getComputedStyle(el).fontSize);
      const lh = () => parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.3;
      while (tam > 14 && (el.getBoundingClientRect().height > lh() * linhas + 2 || el.scrollWidth > el.clientWidth + 1)) { tam -= 2; el.style.fontSize = tam + 'px'; }
    };
    caber($('festaNome'), 3);
    ['festaDia', 'festaMot', 'festaOS'].forEach((id) => caber($(id), 1));
  }
  window.atualizarFesta = atualizarFesta;
  window.numeroFesta = numeroDoSorteio;
  window.partesDoNomeFesta = partesDoNome;
  window.textosFesta = () => { const e = esp(); return { titulo: e.titulo.trim() || ESPECIAL.titulo, total: Number(e.total) || 0, premioPass: e.premioPass.trim(), premioMot: e.premioMot.trim(), rotulo: tema.rotulo.trim() || PADRAO.rotulo }; };
  window.recontarFesta = () => atualizarFesta(ultimaFesta.c, ultimaFesta.classe);
  window.addEventListener('resize', () => { if (festa()) ajustarFesta(); });

  let temporizador = null;
  function guardar() {
    clearTimeout(temporizador);
    temporizador = setTimeout(() => window.api.temaSalvar(tema).catch(() => {}), 350);
  }

  function preencherControles() {
    $('temaNome').value = tema.nome;
    $('temaRotulo').value = tema.rotulo;
    $('corBotao').value = tema.corBotao;
    $('corDestaque').value = tema.corDestaque;
    $('corEscuro').value = tema.corEscuro;
    $('temaAbertura').checked = tema.abertura;
    $('temaFundo').value = tema.fundo;
    $('temaCelebrar').checked = tema.celebrar;
    $('temaEstilo').value = festa() ? 'fimdeano' : 'padrao';
    const e = esp();
    $('espTitulo').value = e.titulo; $('espTotal').value = e.total || ''; $('espPremioPass').value = e.premioPass;
    $('espPremioMot').value = e.premioMot; $('espNota').value = e.nota;
  }

  function alterar(parte) { tema = { ...tema, ...parte }; aplicar(); guardar(); }

  // ---------- Animação de abertura ----------
  function mostrarAbertura() {
    const el = $('abertura');
    const reduzir = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!tema.abertura || reduzir) { el.hidden = true; return; }
    const img = $('aberturaImg');
    const animada = !tema.logo || logoAnimada.ehGif(tema.logo);
    img.src = tema.logo ? tema.logo : 'assets/abertura.webp'; // a animação toca e some
    let fechado = false;
    const fechar = () => {
      if (fechado) return;
      fechado = true;
      el.classList.add('saindo');
      setTimeout(() => { el.hidden = true; }, 550);
    };
    el.addEventListener('click', fechar);
    document.addEventListener('keydown', fechar, { once: true });
    setTimeout(() => el.classList.add('com-frase'), animada ? 1500 : 500);
    setTimeout(fechar, animada ? 4700 : 2400);
  }

  async function iniciar() {
    try { tema = { ...PADRAO, ...(await window.api.temaObter()) }; } catch { /* usa o padrão */ }
    aplicar();
    preencherControles();
    mostrarAbertura();
    // Logo GIF salva por uma versão anterior, ainda sem o quadro completo: gera agora.
    if (tema.logo && logoAnimada.ehGif(tema.logo) && !tema.logoPoster) {
      const info = await logoAnimada.deDataUrl(tema.logo);
      if (info) alterar({ logoPoster: info.poster });
    }
  }

  $('temaRotulo').addEventListener('input', (e) => alterar({ rotulo: e.target.value.slice(0, 40) }));
  $('temaNome').addEventListener('input', (e) => alterar({ nome: e.target.value.slice(0, 60) }));
  $('corBotao').addEventListener('input', (e) => alterar({ corBotao: e.target.value }));
  $('corDestaque').addEventListener('input', (e) => alterar({ corDestaque: e.target.value }));
  $('corEscuro').addEventListener('input', (e) => alterar({ corEscuro: e.target.value }));
  $('temaAbertura').addEventListener('change', (e) => alterar({ abertura: e.target.checked }));
  $('temaFundo').addEventListener('change', (e) => alterar({ fundo: e.target.value }));
  $('temaCelebrar').addEventListener('change', (e) => alterar({ celebrar: e.target.checked }));
  $('temaEstilo').addEventListener('change', (e) => alterar({ estilo: e.target.value === 'fimdeano' ? 'fimdeano' : 'padrao' }));
  [['espTitulo', 'titulo', 30], ['espPremioPass', 'premioPass', 14], ['espPremioMot', 'premioMot', 14], ['espNota', 'nota', 80]].forEach(([id, campo, max]) =>
    $(id).addEventListener('input', (e) => alterar({ especial: { ...esp(), [campo]: e.target.value.slice(0, max) } })));
  $('espTotal').addEventListener('input', (e) => alterar({ especial: { ...esp(), total: Math.max(0, Math.min(99, parseInt(e.target.value, 10) || 0)) } }));
  $('btnEspecialPadrao').addEventListener('click', () => { alterar({ especial: { ...ESPECIAL } }); preencherControles(); });
  $('btnCoresMarca').addEventListener('click', () => {
    alterar({ corBotao: PADRAO.corBotao, corDestaque: PADRAO.corDestaque, corEscuro: PADRAO.corEscuro });
    preencherControles();
  });
  $('btnLogo').addEventListener('click', async () => {
    const r = await window.api.temaEscolherLogo();
    if (!r) return;
    if (r.erro) { mostrarErro(r.erro); return; }
    const info = await logoAnimada.deDataUrl(r.dataUrl); // só para GIF: gera o quadro completo sem fundo
    alterar({ logo: r.dataUrl, logoPoster: info ? info.poster : null });
  });
  $('btnLogoPadrao').addEventListener('click', () => alterar({ logo: null, logoPoster: null }));

  window.temaAtual = () => tema;
  window.temaFesta = festa;
  window.nomeDoSorteioAtual = nomeAtual;
  window.logoEstatica = () => tema.logoPoster || tema.logo || EMBLEMA;
  iniciar();
})();
