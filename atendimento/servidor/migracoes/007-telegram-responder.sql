-- Responder clientes pelo Telegram: cada aviso enviado guarda de qual conversa ele é (src/telegram.js).
CREATE TABLE IF NOT EXISTS telegram_avisos (
  chat_id TEXT NOT NULL,     -- conversa da pessoa com o bot
  msg_id INTEGER NOT NULL,   -- mensagem do bot (o aviso) que a pessoa responde
  wa_id TEXT NOT NULL,       -- conversa do cliente
  criado_em INTEGER NOT NULL,
  PRIMARY KEY (chat_id, msg_id)
);
