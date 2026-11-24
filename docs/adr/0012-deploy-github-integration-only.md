# ADR-0012: deploy は GitHub 連携のみ (2026-11-24 deploy 事故の記録と再発防止)

- Status: accepted（2026-11-24）
- Deciders: 設計対話 (owner), Vibe
- 関連: ADR-0007 (single-file server, Vercel routing の実測), ADR-0003 (functions 設定)

## Context: 事故の記録 (2026-11-24)

M07 完走後の初回本番反映で、`vercel deploy --prod` を **ローカル作業ツリーから**
出した際に 2 つの実害が起きた (経緯の逐次記録は作業側の Knowledge が正本)。

1. **全ルート 500**: GitHub に存在しないマージコミット `8aa5349`
   (旧 package.json = hono+zod, effect 無し) が deploy に同梱され、
   Vercel が effect を install しなかったため、catch-all (`api/[...path].ts`)
   の module 初期化が `ERR_MODULE_NOT_FOUND: Cannot find package 'effect'` で
   全ルート 500 (FUNCTION_INVOCATION_FAILED) になった。api 本体の sha1 は
   main tip `e32e503` と一致しており **コードは無実** (同コミットの GitHub
   連携ビルドが 200 で対照実証)。
2. **秘密値の同梱**: Vercel CLI は `.gitignore` を見ず `.vercelignore` だけを
   見るため、`.env` `.env.prod` `.idea/` `data/dump-20261123.json` が
   deploy 2 本 (CLI 成果物) に同梱された。

**対応 (同日完了)**: 漏れ deploy 2 本の削除 (`vercel inspect` で消失確認)、
`CRON_SECRET` / `GITHUB_WEBHOOK_SECRET` の作り直し、外部秘密値 3 本
(`DATABASE_URL` = Neon ロール password / `EMBEDDING_API_KEY` / `GITHUB_TOKEN`)
の提供元でのローテーションと production 環境変数の差し替え、`e32e503` を
Git ソースから再ビルドして復旧 (ファイルアップロード無し・35 秒)。
Slack 鍵ペアは未接続のため不要と判断し production から削除。GitHub 側
webhook は未登録だったため GitHub 側の作業は無い。

**切り分けの教訓**: runtime log の起動失敗は `level=info` で記録されるため、
`level=error` 絞り込みでは見つからない。ログは文字列で検索する。

## Decision

- **deploy は GitHub 連携のみ**: main への push で自動ビルドされる。
  CLI で出す場合は Git ビルドの `vercel redeploy <deployment URL>` のみ。
  作業ツリーからの `vercel deploy` は禁止。
- やむを得ず CLI で成果物を出す場合は `git archive HEAD` を一時 dir へ展開し、
  その展開結果から出す (作業ツリーに未 push コミットが無い状態の複製)。
- **`.vercelignore` は許可リスト形式で持つ** (Vercel 仕様: 最初の行 `/*` で
  全部を ignore し、以降の行を `!` で許可)。deploy 同梱物を deploy に必要な
  物だけに制限する。許可するのは `api/`・`vercel.json`・`package.json`。
  新しく deploy に含める物が増えたら `.vercelignore` の許可側へ足す。
- deploy 前に `git status` で作業ツリーの未コミット・origin 先行コミットを
  確認する。

## Consequences

- CLI deploy の事故面 (未 push コミット・秘密値の同梱) は許可リストと運用
  規則の二段で防ぐ。`.vercelignore` が「deploy に必要な物」の正本を兼ねる。
- 今後この事故の再発は、どちらの面も `.vercelignore` の許可外 + GitHub 連携
  以外の deploy 経路という二重違反として扱う。
