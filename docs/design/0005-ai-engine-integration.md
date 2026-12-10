# AI Engine統合設計 v0.1 (仕様会議第4回・採決の確定)

- Status: accepted (2026-12-10)
- 想定の格納先: `docs/design/0005-ai-engine-integration.md` (repo `memory_api`)
- 位置づけ: [0001 仕様](0001-personal-memory-search-engine.md)・[0002 実装設計](0002-search-engine-implementation.md)・[0004 検索エンジン再構成](0004-implementation-design.md) の後続。空振り書き直しの第二段 (LLM言い換え) と埋め込みのAI Engine移行 (後段) を、さくらのAI Engine (OpenAI互換) 向けに設計する。設計書v0.1の正本はCanvas〈AI Engine統合設計書 v0.1〉で、本書は採決結果 (2026-12-10) を織り込んだrepo同梱版。0004と食い違う場合は0004が優先する。本書の実装 (第二段・後段の実測口) は `0005-sakura` ブランチにのみ存在する (mainはGemini埋め込み純正のまま・マージ禁止、2026-12-10採決)。
- 対象読者: 実装者。0001・0002・0004を前提文献とし、本書だけで着手できる必要十分を狙う。

## 1. 実測前提 (2026-12時点)

### 1.1 さくらのAI Engine (公式ドキュメント実測)

| 項目 | 実測値 |
| --- | --- |
| endpoint | `https://api.ai.sakura.ad.jp` |
| 互換 | OpenAI互換 (`/v1/chat/completions`・`/v1/embeddings`) + Anthropic互換 (Messages) |
| 無償枠 | Chat 3,000リクエスト/月、Embeddings 10,000リクエスト/月。超過は課金されずレート制限のみ |
| 埋め込みモデル | `multilingual-e5-large` (既定・1024次元固定) / `preview/Qwen3-Embedding-4B-FP16` (2560次元固定・`dimensions`指定は無視される。2026-12-10 probe実測) |
| Chatモデル | `gpt-oss-120b` ほか (無償プラン申込・アカウントトークン発行は2026-12-10完了、`gpt-oss-120b` のchat completions 動作をcurl実測済み) |
| 開始要件 | さくらのクラウドプロジェクト、電話認証、アカウントトークン (ID:シークレット形式、再表示不可) |
| その他 | プロンプトキャッシュ非対応、Zero Data Retention (入力は学習・保存されない) |

### 1.2 repo実測 (着手時点)

- **書き直し第一段** (0004会議決定19・規則ベース): `normalizeForSearch` 後、ひらがなの連なりと疑問漢字語を剥がした語列で再検索し、元の結果とRRF融合 (`fuseRewrite`、k=rrfK)。発火は0件か首位類似度 < `rewrite_trigger_sim` (0.55)。本番は既定off (`QUERY_REWRITE=on` で有効)。
- **評価実績** (2026-12-09): golden 30問のtop-1空振り2問に対し第一段の救済0/2。発火条件を満たした問いは0で、`QUERY_REWRITE=on` でも top-1 28・top-3 30 は不変。第一段は現基線では機能せず、第二段 (LLM) の効果を測る土台が残っている。
- **二重索引** (0004会議決定15・実装済み): `EMBEDDING_BASE_URL_NEXT`/`EMBEDDING_API_KEY_NEXT`/`EMBEDDING_MODEL_NEXT`、`memory_embeddings_next` (HNSW付き)、`INDEX_SWITCH {active:"primary"}`、`npm run reindex`、`npm run eval:compare` (縮小ペア比較・t検定)。
- **埋め込み経路**: serverの `embed()` は `EMBEDDING_BASE_URL` へのOpenAI型fetchのみ。AI Engineの `/v1/embeddings` はOpenAI型そのままなので、後段ではアダプタを経由せず直指しできる (次元が合う場合)。schemaは`vector(1536)`固定、モデル混在は禁止 (0002 §3.5)。

## 2. 仕様会議第4回の決定 (2026-12-10、askで本人確定)

設計書v0.1の論点1〜10が採決で全て確定した。**全票が推奨案 (文献案) で確定**。採決の記録文言は「askで本人確定」+ 日付 2026-12-10。同日、さくら実APIでの実測 (Test A〜D) を受けて会議決定14 (LLM契約の調整) を追加採決した。

| 会議決定 | 論点 | 決定 |
| --- | --- | --- |
| 1 | 発火条件 | 第一段と同一条件 (0件か首位類似度 < 0.55) で、第一段に続けて実行。第一段が語列を返さなかった問いも対象。LLM呼び出しは検索1回につき最大1回 |
| 2 | LLM契約 | chat completions 1回。出力は言い換え語列のみ (前置き・説明・箇条書き禁止)。temperature 0。送るのは問いのみ (検索結果・記憶本文は送らない)。応答が空・複数行・2000字超・破損なら第二段無し (max_tokens 128→512への調整は会議決定14) |
| 3 | 融合 | 元の結果・第一段・第二段の3列を `fuseRewrite` 型のRRF (k=rrfK) で一括融合。`fuseRewrite` を可変長 (列の配列) へ一般化。同じ語列の列は1本に統合 |
| 4 | env | `QUERY_REWRITE_LLM=on` (第二段・既定off)、`REWRITE_LLM_BASE_URL` / `REWRITE_LLM_API_KEY` / `REWRITE_LLM_MODEL` / `REWRITE_LLM_TIMEOUT_MS` (既定5000)。第一段と独立にon/offでき、第二段単独でも動く |
| 5 | 失敗時挙動 | timeout・429・5xx・空応答のいずれも第二段を無かったことにする。検索全体は落とさない。失敗は`journal` (console.error) に1行のみ |
| 6 | 応答への露出 | `rewrite` オブジェクトを後方互換で拡張 (`triggered`・`reason`・`q`・`source`・`llm_q`)。per-item `profile.rewrite` に `fused`・`q`・`source` (この記憶を拾った段) |
| 7 | latency | 第二段は発火時のみLLM往復が1回載る。発火しない検索は無影響 |
| 8 | 無償枠 | 消費 = 発火率 × 検索量。実運用の空振り率は`reference_logs`から実測後に確認 |
| 9 | セキュリティ | アカウントトークンはVPSのenvのみ (repoに載せない。`.env.example`には変数名のみ)。CIでは外部APIを呼ばない。問いの全文は外部APIへ送るが、AI EngineはZero Data Retention・国内完結 |
| 10 | 検収 | (a) unit: LLM clientの契約テスト (mock fetch)、可変長RRF融合の順位テスト。(b) golden 30問: `QUERY_REWRITE_LLM` on/offの縮小ペア比較 + 救済率 + latency。(c) 本番 (さくら): env設定、再起動、1発試験、journal確認 |
| 11 | 後段の着手 | 前倒し。設計書v0.1の「着手はコンテスト後」を本人が改め、後段の実測口 (`EMBEDDING_DIMENSIONS_NEXT`・`PROBE_DIMENSIONS`) を今回の実装に含める。`INDEX_SWITCH` の切替そのものはprobe実測後 |
| 14 | LLM契約の実測調整 | 2026-12-10のさくら実測 (gpt-oss-120b): reasoningトークンがmax_tokensを食い潰し、128ではcontentがnull・finish_reason lengthで語列が返らない (Test C)。`reasoning_effort: "low"` で0.53s・completion 52 tokenの語列1行が成立 (Test D)。`max_tokens: 512` + `reasoning_effort: "low"` を採用 (askで本人確定「推奨案で」・2026-12-10)。messagesはsystem指示1件+問い1件 |
| 15 | 次元分岐 (後段の模型と次元) | **案1 = `preview/Qwen3-Embedding-4B-FP16` + 2560次元移行** (askで本人確定・2026-12-10)。probe実測 (2026-12-10): `dimensions` (MRL) 指定は無視され2560次元固定・対象空間で top-1 27/30・top-3 30/30 (probeは先頭100件の記憶の中での当て)・埋め込みlatency p50 235ms/p95 417ms。1536次元維持 (schema無変更) の道は消滅。次索引 `memory_embeddings_next` の列は **`halfvec(2560)`** (pgvector の `vector` 型は HNSW 索引を 2000 次元までしか作れない・CI実測エラー 54000。公式の定石どおり半精度で格納し `halfvec_cosine_ops` で索引。コサインへの影響は fp16 の丸めのみ)。移行SQL (`sql/002_next_halfvec_2560.sql`) → `EMBEDDING_*_NEXT` でQwen3を設定 → `npm run reindex` → `npm run eval:compare` → 有意なら `INDEX_SWITCH.active = "next"` の手順で切替える。`INDEX_SWITCH` は比較が終わるまで `"primary"` のまま |

- 未決 (2026-12-10解消): AI Engine申込・トークン発行は完了。本人が基盤モデル無償プランへ申込・アカウントトークン `<UUID>:<シークレット>` を発行した (トークンはVPSのenvのみ・repoに載せない)。
- 実測待ち: VPSからchat 1発のlatency、本番1発試験 (Chat側の実測は2026-12-10に大半が完了: `gpt-oss-120b` 動作確認・Test C/D・golden on/off比較 (点数同値・auto発火0/30)・`Qwen3-Embedding-4B` のprobe実測 (2560次元固定・dimensions無視) )。

## 3. 前段: 書き直し第二段 (LLM言い換え) の実装仕様

- **実装場所**: server本体 `api/[...path].ts` (単一ファイル構成は不変)。`rewriteLlmEnabled()` と `rewriteQueryLlm(q)` を追加。fetchのみなのでVercel本番でも同一コードが動く。
- **発火**: `reason = mode==="force" ? "forced" : (mode==="auto"||llmOn) ? shouldRewrite(ranked) : null`。第二段は mode (QUERY_REWRITE) がoffでも llmOn (QUERY_REWRITE_LLM=on) なら単独発火する。
- **LLM呼び出し**: OpenAI互換 `POST {REWRITE_LLM_BASE_URL}/chat/completions` (URL末尾スラッシュは除去)。messagesはsystem指示1件 (語列のみを出す指示) +問い1件 (検索結果・記憶本文は送らない)。`temperature: 0`、`max_tokens: 512`、`reasoning_effort: "low"` (会議決定14・gpt-oss系はreasoningがmax_tokensを食い潰す実測への対応)。応答は `choices[0].message.content` をtrimし、空・複数行・2000字超は破損扱いでnull。
- **タイムアウト**: `AbortController` + `REWRITE_LLM_TIMEOUT_MS` (既定5000ms)。
- **融合**: `fuseRewrite` を `(lists: readonly (readonly string[])[], k)` へ可変長化。`searchMemories` で元の結果・第一段・第二段を一括RRF融合 (k=rrfK)。同じ語列の列は1本に統合。
- **応答契約** (後方互換): `rewrite: { enabled: mode!==false||llmOn, triggered, reason, q: rq??llmQ, source: rq?"rule":llmQ?"llm":null, llm_q }`。per-item `profile.rewrite: { fused: true, q, source }` (sourceは「この記憶を拾った段」、元の結果のみはnull)。
- **非目標**: goldenの期待側・索引側の書き換え (0004決定19と同じ境界)、AI EngineのRAG API (有償・チャンク課金)、音声系。

## 4. 後段: 埋め込みのAI Engine移行 (決定15で移行へ確定)

骨格は既存の二重索引 (0004決定15) が担う。実測口2つ (下記) を経て、probe実測の結果を受けて会議決定15 (2026-12-10) で **Qwen3 + 2560次元 (`halfvec(2560)`) への移行** が確定した。

1. `embedNext` は embeddingsリクエストのbodyへ `dimensions` を乗せる (既定 2560・`EMBEDDING_DIMENSIONS_NEXT` で上書き可)。応答は2560次元固定検査 (次索引の列 `halfvec(2560)` と突き合わせるため)。
2. `src/eval/probe.ts` が `PROBE_DIMENSIONS` (設定時、probeのembeddingsリクエストへ `dimensions`) でMRL可否を実測する。reportに `dimensions_requested`・`dims_requested`・`dims_match_requested` を加え、console出力に「採用 (MRL対応) / 無視された」を出す。

手順 (決定15・確定):

1. ~~AI Engine embeddings の1発実測~~ (2026-12-10完了: 2560次元固定・`dimensions` 無視)。
2. 既存DBへ `sql/002_next_halfvec_2560.sql` (次索引の列を `halfvec(2560)` へ作り直す。pgvector の `vector` 型は HNSW を 2000 次元までしか作れないため半精度。本番への drizzle-kit push は禁止なので手動SQL)。新規に `drizzle-kit push` で作る環境は最初から `halfvec(2560)`。
3. `EMBEDDING_*_NEXT` へ AI Engine を設定 (BASE_URL=`https://api.ai.sakura.ad.jp/v1`・MODEL=`preview/Qwen3-Embedding-4B-FP16`)。
4. `npm run reindex -- --model preview/Qwen3-Embedding-4B-FP16 --write` で `memory_embeddings_next` へ全再埋め込み。
5. `npm run eval:compare` で primary vs next を縮小ペア比較。
6. 有意に勝つなら `INDEX_SWITCH.active = "next"`。巻き戻しは `"primary"` へ戻すのみ。

- **分岐点 (次元) の確定**: `dimensions` 指定 (MRL) はQwen3に無視され2560次元固定 (2026-12-10 probe実測) のため、1536次元維持 (schema無変更) の道は消滅。会議決定15で **案1 (Qwen3 + `halfvec(2560)`)** を採用 (askで本人確定・2026-12-10)。e5-large (1024) ・ゼロ埋め・ランダム投影・lineup監視の各案は比較の結果を見て6週判定 (2027-01-03頃) まで再審議メニューとして残す。
- **CI通過の要件 (2026-12-10実装)**: 次索引の列 `halfvec(2560)` は drizzle-orm 0.38 のネイティブ `halfvec` (`vector_extension`) で定義する。customType (`dataType: "halfvec(2560)"`) の形だと drizzle-kit 0.30 が識別子引用符付きの `"halfvec(2560)"` を発行し、`type "halfvec(2560)" does not exist` (42704) で push が落ちる (CI実測2回。CI側の pgvector 1.0.0 に halfvec 型が実在しても発生)。drizzle-orm issue #4674 と同根の既知バグで、drizzle-kit 0.31.4 で native 型として修正済み。このため drizzle-kit を `^0.31.11` へ上げ、`package-lock.json` も更新した (drizzle-kit 0.31.11・入れ子 esbuild 0.25.12・tsx依存は既存の tsx 4.23 を共用)。CIのpostgres service image は `pgvector/pgvector:1.0.0-pg18` にピン済み (本番VPSと同系)。切替の機構は2026-12-11に環境変数 `INDEX_SWITCH_ACTIVE` へ改訂した (94bef7f2 のCI赤実測: 定数nextではdb試験18件が「repo既定=primary・書込は旧索引・書いたら直ちに当たる」前提で赤になるため。repo既定はprimaryのまま、本番は `.env` の `INDEX_SWITCH_ACTIVE=next` で切替、巻き戻しは未設定へ戻すだけ)。
- 6週判定 (2027-01-03頃) の「継続/解約」材料 (国内完結・Gemini鍵管理の解消) として間に合わせる。

## 5. 記事化の構え (前段の実装後に別工件)

AI Engine 3,000リクエストチャレンジ部門 (締切12-16)。徹底検証賞の軸: 「国産OpenAI互換APIでクエリ書き直し第二段を動かし、golden 30問で救済率・latency・無償枠消費を前後比較した」。実装と実測が先で、12-14のVPS記事公開とは別稿。
