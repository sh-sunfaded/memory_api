# ADR-0007: Vercel 本番稼働の実測仕様 (single-file server, 定数rewrite, Gemini adapter)

- Status: accepted (2026-11-22)
- Deciders: 設計対話 (owner), Vibe
- Date: 2026-11-22
- 関連: ADR-0003 (Vercel/Neon/TS), ADR-0004 (0.85で409差し戻し)

## Context

仕様書v0.3のserver実装をVercel本番に上げる過程で、4回の失敗を経てプラットフォーム側の仕様を実測で確定した。いずれも2026-11時点のVercel (zero-config, @vercel/node, Node 26 runtime) の実挙動である。

## 実測確定事項 (すべて本番実測、外部事例で裏付け)

1. **NFT (node-file-trace) は node_modules しか bundle しない。**
   `api/` 内からの相対import (`../src/*` も `./_lib/*` も) は `ERR_MODULE_NOT_FOUND` で初期化即死する。
   → server本体を self-contained な1ファイル (当repoでは api/[...path].ts, 相対importゼロ) に統合した。
2. **`vercel.json` の `functions` パターン照合は「アップロードtree」に対して行われる。**
   事前ビルドで生成される予定の成果物名 (api/index.js 等) を書いても "pattern doesn't match any Serverless Functions" で弾かれ続ける。ビルド成果物に関数を寄せる方式は採用しない。
3. **file-system routing の `api/[...path].ts` が掴むのは1セグメントのみ。**
   多段パス (/api/memory/context 等) は関数に届かず edge で プラットフォーム404。多段は rewrite で関数に届かせるほかない。
4. **rewrite先の関数は「元のpath」を受け取る。**
   本番canary観測: `/api/ping` 直叩きは `url:"/api/ping"`、`/ping` (rewrite経由) は `url:"/ping"`。
   → rewriteのdestinationに何を書いても関数は元のpathをroutingに使う。ゆえに
   **定数destination** `{"source":"/(.*)", "destination":"/api/catchall"}` 一本で全ルートが立つ
   (captureや宛先埋め込みは不要。Vercel docsの「service receives the original path」と整合)。
   なお routing は「既存の関数/静的ルート → rewrite」の順。静的関数ファイル (api/ping.ts 等) はrewriteに奪われない。
   この挙動は Vercel CLI 65.14.0 / Node 26.13.1 で確認。CLIの更新で変わる可能性はあるため、
   障害時は最初に /api/<single-segment> の直叩きとcanaryの req.url を疑うこと。
5. **API契約は legacy (req, res)。**
   web標準 (Request/Response) を期待するコードは動かない実測 (canary `contract:"legacy"`)。
   server は dual-contract handler にして双方で立つようにした。
6. **Cron (`crons`) のpathもroutingに従う。**
   多段pathのcron (/cron/ttl-sweep) は、rewriteが多段を処理できない間は edge 404 で無声死していた。定数rewriteで同時に復旧した。

## 決定

- **server本体は api/[...path].ts 1ファイル** (self-contained)。分割・相対importは禁止。~42KB超えても分割しない。
- **routingは vercel.json の定数destination rewrite 1本**。
- **ビルドステップ全面廃止。** esbuild/bundling依存の削除。ローカル (NixOS, allowScriptsでesbuild postinstallがblock) でもdeploy-only運用が成立する。
- **埋め込みは Gemini adapter (api/embeddings.ts)。**
  - DB schema が vector(1536) 固定のため、1536次元以外のproviderは特殊対応が要る。
  - gemini-embedding-001 のデフォルトは3072次元 → adapterが `outputDimensionality: 1536` を強制し、OpenAI型 (`{data:[{embedding}]}`) に整形して返す。
  - server本体の embed() は OpenAI型 `{model, input}` のまま変更ゼロ。`EMBEDDING_BASE_URL = https://<本番host>/api` で自deploymentを指す (self-call)。
  - adapterの認証は `Authorization: Bearer ${EMBEDDING_API_KEY}` 一致のみ = server本体以外は拒否。
  - 001の非デフォルト次元は自動正規化されないが、pgvector側が cosine (`vector_cosine_ops`) なので大きさ非依存で影響なし。
- **検収用canary (api/ping.ts, api/diag.ts) は検収後に削除。** /envcheck も検収後に削除する。

## Consequences

- 以後の機能追加は api/[...path].ts に直接書く。42KB超の単一TSファイルは可読性コストとして受容する (deploy優先)。
- Embedding provider交換時は adapterの写像先だけ変える (server本体・DB無 Borrowing)。
  次元が1536から変わる時は schema変更 + 再埋め込みが必要 (仕様書§4/§7どおり)。
