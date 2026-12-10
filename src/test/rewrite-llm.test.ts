// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// 空振りの書き直し第二段 (0005 §2, 2026-12-10 askで本人確定・全論点推奨案):
// LLM言い換えの契約 (OpenAI互換 chat completions 1回・temperature 0・max_tokens 512・
// reasoning_effort low・出力は語列のみ・失敗は第二段が無かったもの) と、3列 RRF 融合 (fuseRewrite の
// 可変長化) の純関数検査。DB も外部APIも使わない (fetch はスタブ)。
import { describe, expect, it } from "vitest";
import { embedNext, fuseRewrite, rewriteLlmEnabled, rewriteQueryLlm } from "../../api/[...path]";

type Captured = { url: string; init: RequestInit };

const withEnv = async <T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> => {
  const saved = new Map<string, string | undefined>();
  for (const k of Object.keys(vars)) {
    saved.set(k, process.env[k]);
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k] as string;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
};

const withFetch = async <T>(
  impl: (url: string, init?: RequestInit) => Promise<Response>,
  fn: () => Promise<T>,
): Promise<{ value: T; calls: Captured[] }> => {
  const orig = globalThis.fetch;
  const calls: Captured[] = [];
  globalThis.fetch = ((url: string, init?: RequestInit) => {
    calls.push({ url, init: init ?? {} });
    return impl(url, init);
  }) as typeof fetch;
  try {
    const value = await fn();
    return { value, calls };
  } finally {
    globalThis.fetch = orig;
  }
};

const jsonRes = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("fuseRewrite (0005 §2 論点3): 可変長の RRF 融合", () => {
  it("2列の融合は旧挙動のまま (両列に出る記憶が首位)", () => {
    expect(fuseRewrite([["x", "y", "z"], ["y", "q"]], 60)).toEqual(["y", "x", "q", "z"]);
  });

  it("3列の融合。同点は先頭の列ほど早い出現順", () => {
    // x・y・z は全て 1/61 + 1/62 で同点。順位は最初に現れた順。
    expect(fuseRewrite([["x", "y"], ["y", "z"], ["z", "x"]], 60)).toEqual(["x", "y", "z"]);
  });
});

describe("rewriteQueryLlm (0005 §2): LLM言い換えの契約", () => {
  it("QUERY_REWRITE_LLM は既定 off、on で有効", async () => {
    await withEnv({ QUERY_REWRITE_LLM: undefined }, async () => {
      expect(rewriteLlmEnabled()).toBe(false);
    });
    await withEnv({ QUERY_REWRITE_LLM: "on" }, async () => {
      expect(rewriteLlmEnabled()).toBe(true);
    });
  });

  it("chat completions 1回・問いだけを送り、語列だけを返す (temperature 0・max_tokens 512・reasoning_effort low)", async () => {
    const { value, calls } = await withEnv({
      QUERY_REWRITE_LLM: "on",
      REWRITE_LLM_BASE_URL: "https://api.ai.sakura.ad.jp/v1/",
      REWRITE_LLM_API_KEY: "test-key",
      REWRITE_LLM_MODEL: "gpt-oss-120b",
    }, async () => withFetch(
      async () => jsonRes(200, { choices: [{ message: { content: "  記憶 API 索引 構成 " } }] }),
      async () => rewriteQueryLlm("記憶APIの索引の構成はどうなっているか"),
    ));
    expect(value).toBe("記憶 API 索引 構成");
    expect(calls).toHaveLength(1);
    const req = calls[0];
    // 末尾スラッシュは剥がして /chat/completions へ
    expect(req.url).toBe("https://api.ai.sakura.ad.jp/v1/chat/completions");
    expect(req.init.method).toBe("POST");
    const headers = req.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer test-key");
    const body = JSON.parse(String(req.init.body));
    expect(body.model).toBe("gpt-oss-120b");
    expect(body.temperature).toBe(0);
    expect(body.max_tokens).toBe(512);
    expect(body.reasoning_effort).toBe("low");
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[0].content).toContain("言い換え語列のみ");
    expect(body.messages[1]).toEqual({ role: "user", content: "記憶APIの索引の構成はどうなっているか" });
  });

  it("失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる", async () => {
    const env = {
      QUERY_REWRITE_LLM: "on",
      REWRITE_LLM_BASE_URL: "https://llm.example/v1",
      REWRITE_LLM_API_KEY: "k",
      REWRITE_LLM_MODEL: "m",
    };
    const cases: Array<(url: string, init?: RequestInit) => Promise<Response>> = [
      async () => jsonRes(429, { error: "rate" }),
      async () => jsonRes(500, { error: "boom" }),
      async () => { throw new Error("fetch failed"); },
      async () => jsonRes(200, { choices: [{ message: { content: "" } }] }),
      async () => jsonRes(200, { choices: [{ message: { content: "前置きです\n語列" } }] }),
      async () => jsonRes(200, { choices: [] }),
    ];
    for (const impl of cases) {
      const { value } = await withEnv(env, async () => withFetch(impl, async () => rewriteQueryLlm("問い")));
      expect(value).toBeNull();
    }
  });

  it("REWRITE_LLM_* が未設定なら外部APIを呼ばない", async () => {
    const { value, calls } = await withEnv({ QUERY_REWRITE_LLM: "on" }, async () => withFetch(
      async () => { throw new Error("呼ばれてはならない"); },
      async () => rewriteQueryLlm("問い"),
    ));
    expect(value).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("embedNext: EMBEDDING_DIMENSIONS_NEXT (0005 §4・決定15: Qwen3 2560次元固定)", () => {
  const vec = (n: number) => Array.from({ length: n }, (_, i) => (i % 7) / 7);
  const env = {
    EMBEDDING_MODEL_NEXT: "preview/Qwen3-Embedding-4B-FP16",
    EMBEDDING_BASE_URL_NEXT: "https://emb.example/v1",
    EMBEDDING_API_KEY_NEXT: "k",
  };

  it("設定時は embeddings リクエストに dimensions を載せる", async () => {
    const { value, calls } = await withEnv({ ...env, EMBEDDING_DIMENSIONS_NEXT: "2560" }, async () => withFetch(
      async () => jsonRes(200, { data: [{ embedding: vec(2560) }] }),
      async () => embedNext("本文"),
    ));
    expect(value?.model).toBe("preview/Qwen3-Embedding-4B-FP16");
    expect(calls[0].url).toBe("https://emb.example/v1/embeddings");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.dimensions).toBe(2560);
  });

  it("未設定時は既定 2560 を載せる (次索引の列 vector(2560) と揃う)", async () => {
    const { calls } = await withEnv(env, async () => withFetch(
      async () => jsonRes(200, { data: [{ embedding: vec(2560) }] }),
      async () => embedNext("本文"),
    ));
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.dimensions).toBe(2560);
  });

  it("次元が 2560 でない応答は落ちる (dimensions を無視する模型の選別)", async () => {
    const { value } = await withEnv({ ...env, EMBEDDING_DIMENSIONS_NEXT: "2560" }, async () => withFetch(
      async () => jsonRes(200, { data: [{ embedding: vec(1024) }] }),
      async () => embedNext("本文").catch((e: Error) => e.message),
    ));
    expect(String(value)).toMatch(/2560/);
  });
});
