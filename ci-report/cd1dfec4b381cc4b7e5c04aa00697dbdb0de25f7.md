# ci report cd1dfec4b381cc4b7e5c04aa00697dbdb0de25f7
- run: 48555847178 (attempt 1)
- install: success
- typecheck: success
- lint: success
- unit: success
- db: success
- tests exit: 0

## install tail
```
npm warn deprecated @esbuild-kit/esm-loader@2.6.5: Merged into tsx: https://tsx.hirok.io
npm warn deprecated @esbuild-kit/core-utils@3.3.2: Merged into tsx: https://tsx.hirok.io
npm warn deprecated eslint@9.39.5: This version is no longer supported. Please see https://eslint.org/version-support for other options.

added 191 packages in 3s
```
## typecheck tail
```
```
## lint tail
```
```
## unit tail
```

[1m[30m[46m RUN [49m[39m[22m [36mv5.1.1 [39m[90m/home/runner/work/memory_api/memory_api[39m

 [32m✓[39m src/test/ingest.test.ts [2m([22m[2m21 tests[22m[2m)[22m[32m 16[2mms[22m[39m
 [32m✓[39m src/test/rank.test.ts [2m([22m[2m28 tests[22m[2m)[22m[32m 10[2mms[22m[39m
[90mstderr[2m | src/test/rewrite-llm.test.ts[2m > [22m[2mrewriteQueryLlm (0005 §2): LLM言い換えの契約[2m > [22m[2m失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる
[22m[39mrewrite-llm skipped: HTTP 429

[90mstderr[2m | src/test/rewrite-llm.test.ts[2m > [22m[2mrewriteQueryLlm (0005 §2): LLM言い換えの契約[2m > [22m[2m失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる
[22m[39mrewrite-llm skipped: HTTP 500

[90mstderr[2m | src/test/rewrite-llm.test.ts[2m > [22m[2mrewriteQueryLlm (0005 §2): LLM言い換えの契約[2m > [22m[2m失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる
[22m[39mrewrite-llm skipped: Error: fetch failed

[90mstderr[2m | src/test/rewrite-llm.test.ts[2m > [22m[2mrewriteQueryLlm (0005 §2): LLM言い換えの契約[2m > [22m[2m失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる
[22m[39mrewrite-llm skipped: empty or malformed output

[90mstderr[2m | src/test/rewrite-llm.test.ts[2m > [22m[2mrewriteQueryLlm (0005 §2): LLM言い換えの契約[2m > [22m[2m失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる
[22m[39mrewrite-llm skipped: empty or malformed output

[90mstderr[2m | src/test/rewrite-llm.test.ts[2m > [22m[2mrewriteQueryLlm (0005 §2): LLM言い換えの契約[2m > [22m[2m失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる
[22m[39mrewrite-llm skipped: broken response

 [32m✓[39m src/test/rewrite-llm.test.ts [2m([22m[2m9 tests[22m[2m)[22m[32m 27[2mms[22m[39m
 [32m✓[39m src/test/simhash.test.ts [2m([22m[2m12 tests[22m[2m)[22m[32m 25[2mms[22m[39m
 [32m✓[39m src/test/consolidation.test.ts [2m([22m[2m13 tests[22m[2m)[22m[32m 7[2mms[22m[39m
 [32m✓[39m src/test/eval-stats.test.ts [2m([22m[2m16 tests[22m[2m)[22m[32m 13[2mms[22m[39m
 [32m✓[39m src/test/calibrate-core.test.ts [2m([22m[2m7 tests[22m[2m)[22m[32m 22[2mms[22m[39m
 [32m✓[39m src/test/schema-ads.test.ts [2m([22m[2m5 tests[22m[2m)[22m[32m 27[2mms[22m[39m
 [32m✓[39m src/test/calibration.test.ts [2m([22m[2m9 tests[22m[2m)[22m[32m 22[2mms[22m[39m
 [32m✓[39m src/test/relative-time.test.ts [2m([22m[2m9 tests[22m[2m)[22m[32m 32[2mms[22m[39m
 [32m✓[39m src/test/normalize-query.test.ts [2m([22m[2m6 tests[22m[2m)[22m[32m 5[2mms[22m[39m
 [32m✓[39m src/test/input-dates.test.ts [2m([22m[2m2 tests[22m[2m)[22m[32m 13[2mms[22m[39m

[2m Test Files [22m [1m[32m12 passed[39m[22m[90m (12)[39m
[2m      Tests [22m [1m[32m137 passed[39m[22m[90m (137)[39m
[2m   Start at [22m 13:24:33
[2m   Duration [22m 1.76s[2m (import 78%, transform 13%, tests 6%, setup 2%, worker 1%)[22m

[2m    Isolate [22m [33m12 workers spawned[39m[2m · ~86ms startup each (spawn + environment, per file)[22m
[2m            [22m [2mat least ~257ms faster with [22m[33misolate: false[39m[2m — reuses workers across files instead of one per file[22m

```
## db tail
```
prepare-db: extensions ready (vector, pg_trgm)

> memory_api@0.1.0 db:push
> drizzle-kit push

No config path provided, using default 'drizzle.config.ts'
Reading config file '/home/runner/work/memory_api/memory_api/drizzle.config.ts'
Using 'postgres' driver for database querying
[⣷] Pulling schema from database...
[2K[1G[✓] Pulling schema from database...
[✓] Changes applied
{
  severity_local: 'NOTICE',
  severity: 'NOTICE',
  code: '42710',
  message: 'extension "vector" already exists, skipping',
  file: 'extension.c',
  line: '2151',
  routine: 'CreateExtension'
}
{
  severity_local: 'NOTICE',
  severity: 'NOTICE',
  code: '42710',
  message: 'extension "pg_trgm" already exists, skipping',
  file: 'extension.c',
  line: '2151',
  routine: 'CreateExtension'
}
apply-indexes: applied 5 statements
```
## vitest tail
```

[1m[30m[46m RUN [49m[39m[22m [36mv5.1.1 [39m[90m/home/runner/work/memory_api/memory_api[39m

 [32m✓[39m src/test/mcp.db.test.ts [2m([22m[2m26 tests[22m[2m)[22m[33m 337[2mms[22m[39m
 [32m✓[39m src/test/consolidation.db.test.ts [2m([22m[2m12 tests[22m[2m)[22m[33m 644[2mms[22m[39m
 [32m✓[39m src/test/rank-profile.db.test.ts [2m([22m[2m11 tests[22m[2m)[22m[33m 1176[2mms[22m[39m
   [32m✓[39m memory_ref_stats: reflog の統計量への畳み込み [2m(2)[22m
     [33m[2m✓[22m[39m 検索で返した id を増分更新し、同じ subject・同じ q の10分以内の反復は1回に畳む[33m 494[2mms[22m[39m
 [32m✓[39m src/test/api.db.test.ts [2m([22m[2m21 tests[22m[2m)[22m[33m 441[2mms[22m[39m
 [32m✓[39m src/test/report1-high.db.test.ts [2m([22m[2m14 tests[22m[2m)[22m[33m 407[2mms[22m[39m
 [32m✓[39m src/test/read-apis.db.test.ts [2m([22m[2m7 tests[22m[2m)[22m[33m 537[2mms[22m[39m
 [32m✓[39m src/test/report1-mid.db.test.ts [2m([22m[2m11 tests[22m[2m)[22m[33m 433[2mms[22m[39m
 [32m✓[39m src/test/transitions.db.test.ts [2m([22m[2m8 tests[22m[2m)[22m[33m 507[2mms[22m[39m
 [32m✓[39m src/test/relative-time.test.ts [2m([22m[2m9 tests[22m[2m)[22m[32m 8[2mms[22m[39m
[90mstdout[2m | src/test/hardening.db.test.ts[2m > [22m[2mP7: audit-export 応答は6週判定の3指標を載せる[2m > [22m[2mmetrics は writes_7d / reads_7d / zero_rate_7d を直近7日窓で返す
[22m[39m{"memoryId":"1a5d6952-7a93-48cc-b4b1-ff8392fffc3e","revision":2,"event":"correct","changedBy":"token:test-tj6nk09-writer","changedAt":"2026-12-10T13:24:37.537Z"}
{"memoryId":"4fb7cf9e-a369-4892-a8d6-6eed1186e1ad","revision":2,"event":"expire","changedBy":"token:test-ty808z5-admin","changedAt":"2026-12-10T13:24:37.621Z"}
{"memoryId":"88ce62a0-eef7-49d0-bd8b-664def422841","revision":2,"event":"expire","changedBy":"token:test-ty808z5-admin","changedAt":"2026-12-10T13:24:37.665Z"}
{"memoryId":"c31f1fd9-a34d-49ef-93cb-0470267dddbd","revision":2,"event":"correct","changedBy":"token:test-tm8zeqo-writer","changedAt":"2026-12-10T13:24:37.972Z"}
{"memoryId":"02f37588-f004-47bf-aa2e-30ddbaa65b05","revision":2,"event":"correct","changedBy":"token:test-ti5wy4u-writer","changedAt":"2026-12-10T13:24:38.342Z"}
{"memoryId":"61c1fd8b-b03f-4eab-9c26-748648391434","revision":2,"event":"delete","changedBy":"token:test-ti5wy4u-admin","changedAt":"2026-12-10T13:24:38.393Z"}
{"memoryId":"a8376ade-2b49-4a0d-8e9e-2343b3dc19f5","revision":2,"event":"expire","changedBy":"cron:ttl-sweep","changedAt":"2026-12-10T13:24:38.443Z"}
{"memoryId":"32f8cfee-945a-4493-af50-8c4b16f33331","revision":2,"event":"correct","changedBy":"github:testuser","changedAt":"2026-12-10T13:24:38.658Z"}
{"memoryId":"e7be5905-fe28-4da4-8c98-191c70b75b1e","revision":2,"event":"supersede","changedBy":"token:test-ty3n46e-writer","changedAt":"2026-12-10T13:24:39.161Z"}
{"memoryId":"76d3ece9-31ca-458e-abab-a906a437d6ba","revision":2,"event":"correct","changedBy":"token:test-ty3n46e-writer","changedAt":"2026-12-10T13:24:39.234Z"}
{"memoryId":"76d3ece9-31ca-458e-abab-a906a437d6ba","revision":3,"event":"delete","changedBy":"token:test-ty3n46e-admin","changedAt":"2026-12-10T13:24:39.259Z"}
{"memoryId":"686e87b1-ea24-461a-bb62-b96b2bc4a8ac","revision":2,"event":"delete","changedBy":"token:test-ty3n46e-admin","changedAt":"2026-12-10T13:24:39.295Z"}
{"memoryId":"686e87b1-ea24-461a-bb62-b96b2bc4a8ac","revision":3,"event":"restore","changedBy":"token:test-ty3n46e-admin","changedAt":"2026-12-10T13:24:39.301Z"}
{"memoryId":"010004cd-29a1-477a-b28d-13b8cc21ef9f","revision":2,"event":"supersede","changedBy":"token:test-terkcb9-writer","changedAt":"2026-12-10T13:24:39.323Z"}
{"memoryId":"b239cb29-50ab-4c3a-bf0a-1f72bebd80f5","revision":2,"event":"supersede","changedBy":"token:test-terkcb9-writer","changedAt":"2026-12-10T13:24:39.349Z"}
{"memoryId":"51c8d5ea-0fb5-49c3-a0c9-19aaf89f54b0","revision":2,"event":"supersede","changedBy":"token:test-ty3n46e-writer","changedAt":"2026-12-10T13:24:39.359Z"}
{"memoryId":"e609b208-f161-4c4f-a172-13a7939526f8","revision":2,"event":"delete","changedBy":"token:test-ty3n46e-admin","changedAt":"2026-12-10T13:24:39.387Z"}
{"memoryId":"51c8d5ea-0fb5-49c3-a0c9-19aaf89f54b0","revision":3,"event":"restore","changedBy":"token:test-ty3n46e-admin","changedAt":"2026-12-10T13:24:39.392Z"}
{"memoryId":"5f4fa60c-2674-4a07-bfb3-9fe6ac973514","revision":2,"event":"delete","changedBy":"token:test-terkcb9-admin","changedAt":"2026-12-10T13:24:39.401Z"}
{"memoryId":"9326511e-b8e9-4786-93b9-8c22632a5ef4","revision":2,"event":"delete","changedBy":"token:test-terkcb9-admin","changedAt":"2026-12-10T13:24:39.439Z"}
{"memoryId":"25128563-b7a6-49d0-b69c-bfc3c9eb5d9c","revision":2,"event":"delete","changedBy":"token:test-to6xvw2-admin","changedAt":"2026-12-10T13:24:39.447Z"}
{"memoryId":"9326511e-b8e9-4786-93b9-8c22632a5ef4","revision":3,"event":"restore","changedBy":"token:test-terkcb9-admin","changedAt":"2026-12-10T13:24:39.442Z"}
{"memoryId":"4d6ab953-a08d-4e31-82f1-fc1e48caacbd","revision":2,"event":"correct","changedBy":"token:test-to6xvw2-writer","changedAt":"2026-12-10T13:24:39.483Z"}
{"memoryId":"4d6ab953-a08d-4e31-82f1-fc1e48caacbd","revision":3,"event":"delete","changedBy":"token:test-to6xvw2-admin","changedAt":"2026-12-10T13:24:39.514Z"}
{"memoryId":"a6ee7bac-b6a9-4c04-9cb2-b6c4aec67bb2","revision":2,"event":"delete","changedBy":"token:test-terkcb9-admin","changedAt":"2026-12-10T13:24:39.544Z"}
{"memoryId":"84e5c983-760b-44c4-88ad-12defe06e3fa","revision":2,"event":"expire","changedBy":"cron:ttl-sweep","changedAt":"2026-12-10T13:24:39.548Z"}
{"memoryId":"84e5c983-760b-44c4-88ad-12defe06e3fa","revision":3,"event":"delete","changedBy":"token:test-to6xvw2-admin","changedAt":"2026-12-10T13:24:39.564Z"}
{"memoryId":"33ec456d-149f-41d6-9b6d-56a68da0599f","revision":2,"event":"supersede","changedBy":"token:test-to6xvw2-writer","changedAt":"2026-12-10T13:24:39.597Z"}
{"memoryId":"33ec456d-149f-41d6-9b6d-56a68da0599f","revision":3,"event":"delete","changedBy":"token:test-to6xvw2-admin","changedAt":"2026-12-10T13:24:39.626Z"}
{"memoryId":"5f3e2623-2e3e-41fa-8a42-5762112bb284","revision":2,"event":"supersede","changedBy":"token:test-to6xvw2-writer","changedAt":"2026-12-10T13:24:39.652Z"}
{"memoryId":"65c504a7-b9f1-4581-93ef-1ed3ec110f7c","revision":2,"event":"correct","changedBy":"token:test-to6xvw2-writer","changedAt":"2026-12-10T13:24:39.685Z"}
{"memoryId":"65c504a7-b9f1-4581-93ef-1ed3ec110f7c","revision":3,"event":"correct","changedBy":"token:test-to6xvw2-writer","changedAt":"2026-12-10T13:24:39.705Z"}
{"memoryId":"ceb326ce-c0cc-4e48-9202-2f74431c1e28","revision":2,"event":"delete","changedBy":"token:test-to6xvw2-admin","changedAt":"2026-12-10T13:24:39.769Z"}
{"memoryId":"31e4ec72-1f15-4795-a625-596d68c55c13","revision":2,"event":"expire","changedBy":"cron:ttl-sweep","changedAt":"2026-12-10T13:24:39.823Z"}
{"memoryId":"6acdaa9d-2fcf-4db8-aa76-49da41bedce7","revision":2,"event":"correct","changedBy":"token:test-tpva8kf-writer","changedAt":"2026-12-10T13:24:40.145Z"}
{"memoryId":"c9837dab-3234-473e-906d-58134f424912","revision":2,"event":"correct","changedBy":"token:test-tpva8kf-writer","changedAt":"2026-12-10T13:24:40.256Z"}
{"memoryId":"059066f6-26f0-41a1-8917-3dbbc79fc209","revision":2,"event":"correct","changedBy":"token:test-tpva8kf-writer","changedAt":"2026-12-10T13:24:40.364Z"}

 [32m✓[39m src/test/hardening.db.test.ts [2m([22m[2m6 tests[22m[2m)[22m[32m 228[2mms[22m[39m
 [32m✓[39m src/test/correct-rules.db.test.ts [2m([22m[2m9 tests[22m[2m)[22m[33m 406[2mms[22m[39m
 [32m✓[39m src/test/simhash.test.ts [2m([22m[2m12 tests[22m[2m)[22m[32m 64[2mms[22m[39m
[90mstderr[2m | src/test/rewrite-llm.test.ts[2m > [22m[2mrewriteQueryLlm (0005 §2): LLM言い換えの契約[2m > [22m[2m失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる
[22m[39mrewrite-llm skipped: HTTP 429

[90mstderr[2m | src/test/rewrite-llm.test.ts[2m > [22m[2mrewriteQueryLlm (0005 §2): LLM言い換えの契約[2m > [22m[2m失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる
[22m[39mrewrite-llm skipped: HTTP 500

[90mstderr[2m | src/test/rewrite-llm.test.ts[2m > [22m[2mrewriteQueryLlm (0005 §2): LLM言い換えの契約[2m > [22m[2m失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる
[22m[39mrewrite-llm skipped: Error: fetch failed

[90mstderr[2m | src/test/rewrite-llm.test.ts[2m > [22m[2mrewriteQueryLlm (0005 §2): LLM言い換えの契約[2m > [22m[2m失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる
[22m[39mrewrite-llm skipped: empty or malformed output

[90mstderr[2m | src/test/rewrite-llm.test.ts[2m > [22m[2mrewriteQueryLlm (0005 §2): LLM言い換えの契約[2m > [22m[2m失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる
[22m[39mrewrite-llm skipped: empty or malformed output

[90mstderr[2m | src/test/rewrite-llm.test.ts[2m > [22m[2mrewriteQueryLlm (0005 §2): LLM言い換えの契約[2m > [22m[2m失敗 (429・5xx・ネットワーク断・空応答・複数行・応答欠損) は第二段が無かったものになる
[22m[39mrewrite-llm skipped: broken response

 [32m✓[39m src/test/rewrite-llm.test.ts [2m([22m[2m9 tests[22m[2m)[22m[32m 17[2mms[22m[39m
 [32m✓[39m src/test/schema-ads.test.ts [2m([22m[2m5 tests[22m[2m)[22m[32m 18[2mms[22m[39m
 [32m✓[39m src/test/ingest.test.ts [2m([22m[2m21 tests[22m[2m)[22m[32m 17[2mms[22m[39m
 [32m✓[39m src/test/calibrate-core.test.ts [2m([22m[2m7 tests[22m[2m)[22m[32m 19[2mms[22m[39m
 [32m✓[39m src/test/calibration.test.ts [2m([22m[2m9 tests[22m[2m)[22m[32m 11[2mms[22m[39m
 [32m✓[39m src/test/eval-stats.test.ts [2m([22m[2m16 tests[22m[2m)[22m[32m 13[2mms[22m[39m
 [32m✓[39m src/test/input-dates.test.ts [2m([22m[2m2 tests[22m[2m)[22m[32m 7[2mms[22m[39m
 [32m✓[39m src/test/rank.test.ts [2m([22m[2m28 tests[22m[2m)[22m[32m 15[2mms[22m[39m
 [32m✓[39m src/test/consolidation.test.ts [2m([22m[2m13 tests[22m[2m)[22m[32m 8[2mms[22m[39m
 [32m✓[39m src/test/normalize-query.test.ts [2m([22m[2m6 tests[22m[2m)[22m[32m 3[2mms[22m[39m

[2m Test Files [22m [1m[32m22 passed[39m[22m[90m (22)[39m
[2m      Tests [22m [1m[32m262 passed[39m[22m[90m (262)[39m
[2m   Start at [22m 13:24:36
[2m   Duration [22m 5.68s[2m (import 53%, tests 37%, transform 5%, setup 4%, worker 1%)[22m

[2m     Import [22m [33m45 modules were evaluated 121 times[39m[2m · 7.52s total, 53% of tracked time[22m
[2m            [22m [2m~849ms faster with [22m[33misolate: false[39m[2m — shared modules are evaluated once per worker instead of once per file[22m
[2m            [22m [2mlearn more: https://vitest.dev/guide/improving-performance#test-isolation[22m

```
