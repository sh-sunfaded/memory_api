-- 002_next_vector_2560.sql: 0005 会議決定15 (次元分岐・案1) で次索引の列を
-- vector(1536) から vector(2560) へ作り直す (Qwen3-Embedding-4B-FP16 は 2560 次元固定。
-- dimensions 指定を無視する 2026-12-10 probe 実測)。
--
-- memory_embeddings_next は npm run reindex で作り直せる派生表なので、既存の行は
-- 捨てて良い (次索引は未構築のため通常は空)。他の表は触らない。
-- 既存DB (本番のさくらVPSほか) への適用はこのSQLを手動で実行する (本番への
-- drizzle-kit push は 2026-12-09 の運用指針で禁止)。新規に drizzle-kit push で
-- schema から作る環境 (CI の db テストなど) は最初から vector(2560) になるため
-- このSQLは不要。scripts/apply-indexes.mjs は 001 のみを適用する (本ファイルは対象外)。
--
-- 実行後: EMBEDDING_*_NEXT へ AI Engine (Qwen3) を設定して
--   npm run reindex -- --model preview/Qwen3-Embedding-4B-FP16 --write
DROP INDEX IF EXISTS memory_embeddings_next_hnsw_idx;
DROP TABLE IF EXISTS memory_embeddings_next;
CREATE TABLE memory_embeddings_next (
  memory_id uuid PRIMARY KEY,
  model text NOT NULL,
  embedding vector(2560) NOT NULL,
  built_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS memory_embeddings_next_hnsw_idx
  ON memory_embeddings_next USING hnsw (embedding vector_cosine_ops);
