-- Avisos no celular pelo Telegram (src/telegram.js).
CREATE TABLE IF NOT EXISTS telegram (
  usuario_id INTEGER PRIMARY KEY,    -- conta da equipe
  chat_id TEXT NOT NULL,             -- conversa da pessoa com o bot
  modo TEXT NOT NULL DEFAULT 'ninguem', -- ninguem (só quando ninguém está no computador) | sempre
  ligado_em INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS telegram_codigos (
  codigo TEXT PRIMARY KEY,           -- uso único, vale 15 min
  usuario_id INTEGER NOT NULL,
  expira_em INTEGER NOT NULL
);
ALTER TABLE conversas ADD COLUMN tg_em INTEGER;   -- último aviso no Telegram desta conversa
ALTER TABLE usuarios ADD COLUMN visto_em INTEGER; -- última vez com o app aberto e mexendo no computador
