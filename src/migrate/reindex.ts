// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
import "dotenv/config";
import { buildNextIndex } from "../../api/[...path]";

// 二重索引の構築 (0004 §7 決定15, フェーズ4 2026-12-09 askで本人確定)。
//   npm run reindex -- --model <名>            dry-run: 件数と埋め込む文字数の見積もりだけ
//   npm run reindex -- --model <名> --write    欠けている行を EMBEDDING_MODEL_NEXT で埋める
//   (--limit N で1回の件数を絞る)。書くのは memory_embeddings_next だけで、
//   memories (旧索引) は変えない。本番への --write は本人が実行する。

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const main = async () => {
  const model = arg("--model");
  if (!model) { console.error("--model <次索引の模型名> が要る"); process.exit(2); }
  const write = process.argv.includes("--write");
  const limit = arg("--limit") ? Number(arg("--limit")) : undefined;
  const r = await buildNextIndex({ model, write, limit });
  console.log((write ? "reindex (write): " : "reindex (dry-run): ") + JSON.stringify(r));
  if (!write) console.log("書込なし。--write で memory_embeddings_next を埋める (EMBEDDING_MODEL_NEXT=" + model + " が要る)");
};

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
