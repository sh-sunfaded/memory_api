// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// M07e (2026-11-24): 時刻依存の検査を @effect/vitest の TestClock で決定的にする (ADR-0010)。
// 全変更系 (M07c) の基準時刻は Clock から1点だけ取る。TestClock は起点が
// エポック 0 で止まった時計なので、adjust で時刻だけを進めれば ttl_days の
// 満了を天文待ちなしに証明できる。埋め込みも Reference ごと差し替えて、
// この検査だけはネットワーク呼び出しを外に出す。
import { describe, afterAll, expect, it } from "@effect/vitest";
import { eq } from "drizzle-orm";
import { Clock, Effect } from "effect";
import { TestClock } from "effect/testing";
import {
  Embeddings,
  createMemoryFx,
  db,
  memories,
  memoryRevisions,
  ttlSweepFx,
} from "../../api/[...path]";
import { closeDb, RUN, scope } from "./helpers";
import { mockEmbedding } from "./embedding-mock";

// 埋め込みの決定論的モック (embedding-mock と同じ生成規則で素通りさせる)
const mockEmbeddings = {
  embed: async (text: string) => ({ embedding: mockEmbedding(text), model: "mock-embedding" }),
};

afterAll(async () => {
  await closeDb();
});

describe("m07e: TestClock 決定性", () => {
  it.effect("時計は止まったままで、adjust した分だけ進む", () =>
    Effect.gen(function* () {
      const t0 = yield* Clock.currentTimeMillis;
      expect(t0).toBe(0); // TestClock の起点はエポック
      yield* TestClock.adjust(1500);
      const t1 = yield* Clock.currentTimeMillis;
      expect(t1).toBe(1500);
    }));

  it.effect("ttl満了はClockの指す時刻だけで決まる: 停止中は生き、24h+1sでexpire", () =>
    Effect.gen(function* () {
      // 停止した時計 (t=0) のまま ttl_days=1 の todo を作る
      const row = yield* createMemoryFx({
        type: "todo",
        scope: scope("m07e"),
        title: "TestClock満了検査のTODO " + RUN,
        content: "ttl_days=1 の掃除を決定的に検査する " + RUN,
        evidence: [],
        tags: [],
        confirm: false,
        dry_run: false,
        ttl_days: 1,
      }, "test:m07e");
      // t=0 で作ったので満了時刻はエポック+1日ちょうどに決まる
      expect(row.expiresAt?.toISOString()).toBe("1970-01-02T00:00:00.000Z");
      expect(yield* Clock.currentTimeMillis).toBe(0);

      // 時計が進んでいなければ掃除は何も expire させない
      const first = yield* ttlSweepFx();
      expect(first).toBe(0);

      // 時計が進んでいない間は本体も expired になっていない
      const stillRows = yield* Effect.promise(() =>
        db.select().from(memories).where(eq(memories.id, row.id)).limit(1));
      expect(stillRows[0]?.status).toBe("active");

      // 24時間と1秒だけ時計を進める (天文待ちはしない)
      yield* TestClock.adjust(24 * 3600_000 + 1000);

      const expiredCount = yield* ttlSweepFx();
      expect(expiredCount).toBe(1);

      // 失敗チャネルの検査ではなく DB の実測で確認する
      const rows = yield* Effect.promise(() =>
        db.select().from(memories).where(eq(memories.id, row.id)).limit(1));
      expect(rows[0]?.status).toBe("expired");

      // 履歴: event=expire, 変更者=cron, 時刻は t0+86400000+1000 に厳密一致
      const revs = yield* Effect.promise(() =>
        db.select().from(memoryRevisions).where(eq(memoryRevisions.memoryId, row.id)));
      const expire = revs.find((r) => r.event === "expire");
      expect(expire?.changedBy).toBe("cron:ttl-sweep");
      expect(expire?.changedAt.toISOString()).toBe("1970-01-02T00:00:01.000Z");
      // snapshot は expire 直前の姿 (=active) で残る
      const snap = expire?.snapshot as { status?: string };
      expect(snap?.status).toBe("active");

      // もう一度掃除しても冪等 (二重 expire は起きない)
      const again = yield* ttlSweepFx();
      expect(again).toBe(0);
    }).pipe(Effect.provideService(Embeddings, mockEmbeddings)));
});
