-- Respostas automáticas (boas-vindas e ausência): ajustes guardados no servidor e quando a última foi para cada contato.
CREATE TABLE IF NOT EXISTS ajustes (
  chave TEXT PRIMARY KEY,
  valor TEXT NOT NULL,               -- JSON
  atualizado_em INTEGER NOT NULL,
  atualizado_por TEXT
);
ALTER TABLE conversas ADD COLUMN auto_em INTEGER;
