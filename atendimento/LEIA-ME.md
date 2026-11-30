# Atendimento Urbano Norte

Aba **Atendimento** do app unificado: as conversas do **WhatsApp** e as **mensagens diretas do Instagram** da empresa, lidas e respondidas pelo computador do escritório (menções, marcações e comentários do Instagram ficam de fora, de propósito).

- `servidor/` — fica na nuvem (Cloudflare Workers + banco D1, plano grátis). Recebe da Meta as mensagens dos clientes 24 h por dia e serve o app.
- `app/` — a aba no app desktop (copiada para `app/modulos/atendimento` pelo `montar-modulos.js`).

## O que já faz (versão 1)
- Lista de conversas (abertas / resolvidas / todas), busca por nome ou número, contador de não lidas na aba e no ícone do app, aviso do sistema quando chega mensagem com o app em segundo plano.
- WhatsApp e Instagram na mesma lista, com selo do canal (WA/IG) e filtro Todos / WhatsApp / Instagram; no Instagram aparece o @.
- Conversa com texto, fotos e áudios (aparecem e tocam na tela), vídeo/documento (abrem no programa do computador), localização, contatos e respostas a Stories (Instagram). Menções em Stories são ignoradas de propósito.
- Responder com texto; mostra quem respondeu e se foi enviada / entregue / lida / não entregue (com o motivo).
- Marca como lida no celular do cliente (dois tiques azuis) ao abrir a conversa.
- Indica a janela de 24 h do WhatsApp e bloqueia texto livre quando ela fecha.
- Resolver / reabrir conversa (se o cliente escrever de novo, ela reabre sozinha). Conversas resolvidas somem da lista depois de 3 dias sem novidade (a busca ainda acha; o tempo fica em ESCONDER_RESOLVIDAS_MS no servidor).
- Mandar foto (JPG/PNG até 5 MB) ou PDF (até 16 MB): botão 📎 ou colar a imagem na resposta (Ctrl+V/Cmd+V), com legenda. Só WhatsApp por enquanto (no Instagram a Meta exige o arquivo num endereço público).
- Foto e áudio recebidos: o app reconhece o tipo pelo conteúdo do arquivo (o CDN do Instagram manda como "octet-stream"). Foto/vídeo de visualização única do Instagram não chega pela API: aparece um aviso.
- Renomear contato (✎ ao lado do nome): o nome dado pela equipe vale para todos os computadores e entra na busca; vazio volta ao nome do perfil. O nome do perfil do WhatsApp só se atualiza quando o cliente manda mensagem nova (o WhatsApp não avisa troca de nome). Perfil sem letras ("-", emoji) aparece pelo número.
- Mandar áudio de voz: botão 🎤 grava pelo microfone (Pausar/Continuar no meio, sem o trecho pausado; Cancelar ou Esc descarta; "Enviar áudio" manda; até 10 min). O Chromium grava WebM/Opus e o app troca a embalagem para OGG/Opus (`atendimento/app/ogg.js`, sem recodificar), o formato que o WhatsApp mostra como áudio de voz. Só WhatsApp. No Mac o sistema pede permissão de microfone na primeira vez.
- Salvar no computador foto (na foto ampliada), áudio (link embaixo do player) e documento (⬇ ao lado do "Abrir").
- Respostas automáticas (Configurações → Respostas automáticas, só o administrador; `src/automaticas.js`, tabela `ajustes`): boas-vindas para quem escreve pela primeira vez ou volta depois de N dias (padrão 14), e ausência fora do horário de atendimento (hora de Rio Verde, UTC-3), no máximo 1 vez a cada 12 h por contato e não se a equipe respondeu nas últimas 2 h. Fora do horário vai só a ausência. `{nome}` vira o primeiro nome. Nascem desligadas. Aparecem na conversa como "Resposta automática".
- Avisos de mensagem nova no computador: som (liga/desliga por computador), aviso do sistema com o app atrás de outra janela, ícone piscando; "Testar aviso" em Configurações. A conversa aberta só é marcada como lida com a janela em uso.
- Avisos no celular pelo Telegram (`src/telegram.js`, segredo `TELEGRAM_TOKEN`, migração 006): cada pessoa liga o próprio em Configurações (link t.me/<bot>?start=<código>, vale 15 min). Modo "só quando ninguém está no computador" (app aberto e mexendo nos últimos 5 min) ou "sempre"; a mesma conversa avisa no máximo a cada 5 min. /parar no bot desliga. O servidor liga o webhook do bot sozinho (rota /telegram, senha derivada do token).
- Responder pelo Telegram (migração 007, tabela `telegram_avisos`): "Responder" num aviso manda texto, áudio de voz (o do Telegram já é OGG/Opus) ou foto ao cliente pelo mesmo envio do app (janela de 24 h, nome de quem respondeu). `/ultimas` respondendo um aviso mostra as 8 últimas mensagens. Só o chat ligado a uma conta ativa responde, e só aos avisos que recebeu (até 7 dias). Depois de responder, a próxima mensagem do cliente avisa na hora.

Ainda não: enviar áudio, responder com modelo aprovado fora das 24 h, transferir conversa entre pessoas.

## Instagram
- Banco: rode uma vez `npx wrangler d1 execute atendimento-urbano-norte --remote --file=migracoes/001-instagram.sql` (já feito em 2026-11-25).
- Na Meta: adicionar o caso de uso de mensagens do Instagram, ligar a conta @ da empresa, gerar o token e cadastrar o mesmo webhook (`/webhook`, mesma palavra) para o objeto Instagram, campo `messages`.
- `bash configurar-instagram.sh` grava o IG_TOKEN (e IG_APP_SECRET, se a Meta mostrar uma chave própria do Instagram).
- Para receber DM de qualquer pessoa, a Meta exige análise do app (App Review) da permissão de mensagens do Instagram; antes disso, só contas com papel no app.

## Testar no próprio computador (sem Cloudflare, sem Meta)
```
cd atendimento/servidor
npm test                                   # testes do servidor
node dev.mjs --meta-falsa --chave dev      # servidor local em http://127.0.0.1:8787
curl -X POST http://127.0.0.1:8787/dev/simular -d '{"nome":"Ana","texto":"Oi!"}'   # finge um cliente
```
No app: aba Atendimento → Configurar → endereço `http://127.0.0.1:8787`, chave `dev`.
O teste visual do app (`cd app && npm run test:visual`) já faz tudo isso sozinho.

## Colocar no ar (uma vez)
Pré-requisitos: número brasileiro da empresa já na Meta (Etapa 2) e uma conta grátis na Cloudflare.

1. **Cloudflare:** crie a conta em cloudflare.com (e-mail da empresa). No terminal:
   ```
   cd atendimento/servidor
   npx wrangler login                                   # abre o navegador para autorizar
   npx wrangler d1 create atendimento-urbano-norte      # copie o database_id para o wrangler.toml
   npx wrangler d1 execute atendimento-urbano-norte --remote --file=schema.sql
   ```
2. No `wrangler.toml`, troque `PHONE_NUMBER_ID` pelo ID do número brasileiro.
3. **Segredos** (cada comando pede o valor; nada fica no código nem no GitHub):
   ```
   npx wrangler secret put APP_SECRET      # Meta: app > Configurações do app > Básico > Chave secreta do app
   npx wrangler secret put VERIFY_TOKEN    # uma palavra qualquer, combinada com a Meta no passo 5
   npx wrangler secret put WHATSAPP_TOKEN  # token PERMANENTE de usuário do sistema (Business Suite > Usuários do sistema)
   bash nova-chave-instalacao.sh           # CHAVE_APP: chave de instalação, só para criar o 1º administrador (mostra na tela)
   ```
4. `npx wrangler deploy` → mostra o endereço, ex.: `https://atendimento-urbano-norte.SEU-USUARIO.workers.dev`.
5. **Meta:** app > WhatsApp > Configuração > Webhook: URL de retorno = endereço + `/webhook`, token de verificação = o VERIFY_TOKEN. Depois, em "Campos do webhook", assine **messages**.
6. **Primeiro acesso no app:** a tela de login pede a chave de instalação e cria a conta do administrador.
   Depois, o administrador cria uma conta para cada pessoa (menu com o nome → Equipe). Em cada computador, a pessoa só entra com usuário e senha.

## Segurança
- Toda mensagem da Meta é conferida pela assinatura (APP_SECRET); sem ela, é recusada.
- Cada pessoa tem conta própria (usuário e senha, `src/contas.js`): senhas só como hash PBKDF2, sessão de 30 dias por computador,
  5 senhas erradas bloqueiam por 15 min, desativar alguém derruba o acesso na hora. Papéis: administrador (equipe e ligação com o WhatsApp) e atendente.
  A resposta enviada leva o nome da conta. A CHAVE_APP só cria o primeiro administrador; o token do WhatsApp fica só no servidor.
- Nos computadores, endereço e chave ficam cifrados pelo sistema (Keychain no Mac, DPAPI no Windows).
