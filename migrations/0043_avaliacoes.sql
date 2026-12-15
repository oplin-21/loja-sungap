-- Comentários dos compradores. Só quem comprou comenta: o comentário nasce do
-- link do próprio pedido (order_id + product_id), um por produto por pedido.
CREATE TABLE IF NOT EXISTS avaliacoes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id  INTEGER NOT NULL REFERENCES products(id),
  order_id    INTEGER NOT NULL REFERENCES orders(id),
  nome        TEXT    NOT NULL,
  nota        INTEGER NOT NULL CHECK (nota BETWEEN 1 AND 5),
  texto       TEXT    NOT NULL,
  oculto      INTEGER NOT NULL DEFAULT 0,
  criado_em   TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (order_id, product_id)
);
CREATE INDEX IF NOT EXISTS idx_avaliacoes_produto ON avaliacoes (product_id, oculto, criado_em);
