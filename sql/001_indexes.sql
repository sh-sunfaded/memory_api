-- 001_indexes.sql: drizzle-kit push 後にNeonのSQLエディタ等で実行する。
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- HNSW(コサイン)・active限定（仕様書v0.3 §3.2/§12.3）
CREATE INDEX IF NOT EXISTS memories_embedding_hnsw_idx
  ON memories USING hnsw (embedding vector_cosine_ops)
  WHERE status = 'active' AND embedding IS NOT NULL;

-- trigram (L5, 問題報告書第1報 2026-11-24): 現在の検索経路 (ベクトル近傍のみ) では
-- 未使用。将来のハイブリッド検索 (キーワードtrigram + ベクトル) のための先行配置。
CREATE INDEX IF NOT EXISTS memories_trgm_idx
  ON memories USING gin ((title || ' ' || content) gin_trgm_ops);

-- 二重索引 (0004 §7 決定15, フェーズ4 2026-12-09): 次索引の補助表に近傍索引。
-- 既存の memories の索引は変えない。表ごとに模型は1つ (混在禁止)。
-- 次索引の列は halfvec(2560) (0005 決定15): vector 型の HNSW は 2000 次元までしか
-- 作れない (pgvector 実測) ため、2560 次元は半精度 (halfvec) で組む (公式の定石)。
CREATE INDEX IF NOT EXISTS memory_embeddings_next_hnsw_idx
  ON memory_embeddings_next USING hnsw (embedding halfvec_cosine_ops);
