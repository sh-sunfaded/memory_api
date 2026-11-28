# ADR-0015: server本体の分割はNFT実測ゲート付きで判断 (案C実験)

- Status: accepted（2026-11-28、実測確定）
- Deciders: 仕様会議採決 (2026-11-28): 案C実験をこの場で実施。Vibe
- 関連: ADR-0007 (単一ファイル server と定数 rewrite), ADR-0012 (deploy は GitHub 連携のみ), ADR-0013 (素朴な構成)

## Context

改善提案書 P2 (2026-11-28)。api/[...path].ts は9万字超の単一ファイルで、
分割の需要がある。ただし Vercel の NFT (Node File Trace) が「catch-all
本体から別ファイルへの静的相対 import」を追跡するかはドキュメントだけでは
確定できず、追跡しなければ分割した瞬間に全ルートが 500 になる (ADR-0007 の
構成が依存する前提)。

## Decision

1. 案C (静的相対 import による分割) の可否は branch preview の実測で判断
   する。実験の設計:
   - branch exp/c-split-canary (draft PR #3、main には混ぜない)
   - api/canary-a.ts と api/canary-b.ts を足し、catch-all 本体から
     /canary-a を静的相対 import (`import ... from "./canary-a.js"`)、
     /canary-b を動的リテラル import (`await import("./canary-b.js")`)
     で呼ぶ 2 route を設けた
2. 判読基準 (2026-11-28 に本人が解釈を確認済み): /canary-a が 200 なら
   NFT は静的相対 import を追跡する (= 案C GO。分割本体は別タスクとして
   切り出す)。500 なら追跡しない (= 案C NO-GO。案B=1ファイル維持のまま、
   起票判断は本人が行う)。/canary-b は動的リテラル側の対照として同じ
   判読を併記する
3. preview には Vercel の Deployment Protection (標準) が付いており、
   匿名 curl は 302 で遮断された (2026-11-28 実測)。実測は本人が Vercel
   ログイン済みブラウザで
   https://memoryapi-o9h1-git-exp-c-split-canary-apps-builder-lab.vercel.app/canary-a
   と /canary-b を開いて行う (この ADR の時点で未実施・実測待ち)

## Effects

- 実測結果が出るまで server 本体の分割は行わない (現状は案B 相当の
  単一ファイル維持)
- 実測後にこの ADR の Status を確定させ、本文に結果の 1 行を追記する。
  実験 branch と PR #3 は判読後に閉じる (main への merge はしない)

## 追記（2026-11-28、実測確定）

- 実測は preview 保護を迂回する形で行った: 本人が exp/c-split-canary を main に
  merge し、本番 deployment に canary を出して直接計測した (匿名 curl でも開ける)。
- **結果: `/canary-a` は 200 (`{"ok":true,"v":"canary-a-ok"}`)、`/canary-b` も
  200 (`{"ok":true,"v":"canary-b-ok"}`)。NFT は静的相対 import も動的リテラル
  import も追跡する。案C GO**。server 本体の分割 (静的相対 import 方式) は
  技術的に可能と確定した。分割本体は別タスクとして切り出す (量と境界の採決は
  実装時に付ける)。
- 実験コード (api/canary-a.ts・api/canary-b.ts と catch-all の2 route) は判読後に
  main から取り除いた (api/[...path].ts は P1〜P7 の版へ戻し、canary 2ファイルを
  削除)。
