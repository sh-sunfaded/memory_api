# ci report 68ba3e42ab3dfc04841e9f6bcb9b62adafd22bd5
- run: 48069073288 (attempt 1)
- install: success
- typecheck: success
- lint: success
- unit: success
- db: success
- tests exit: 0

## install tail
```
npm warn deprecated @esbuild-kit/core-utils@3.3.2: Merged into tsx: https://tsx.hirok.io
npm warn deprecated @esbuild-kit/esm-loader@2.6.5: Merged into tsx: https://tsx.hirok.io
npm warn deprecated eslint@9.39.5: This version is no longer supported. Please see https://eslint.org/version-support for other options.

added 191 packages in 5s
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

 [32m✓[39m src/test/ingest.test.ts [2m([22m[2m21 tests[22m[2m)[22m[32m 19[2mms[22m[39m
 [32m✓[39m src/test/schema-ads.test.ts [2m([22m[2m5 tests[22m[2m)[22m[32m 18[2mms[22m[39m
 [32m✓[39m src/test/normalize-query.test.ts [2m([22m[2m6 tests[22m[2m)[22m[32m 23[2mms[22m[39m
 [32m✓[39m src/test/input-dates.test.ts [2m([22m[2m2 tests[22m[2m)[22m[32m 12[2mms[22m[39m

[2m Test Files [22m [1m[32m4 passed[39m[22m[90m (4)[39m
[2m      Tests [22m [1m[32m34 passed[39m[22m[90m (34)[39m
[2m   Start at [22m 13:21:05
[2m   Duration [22m 2.27s[2m (import 81%, transform 13%, tests 4%, setup 1%, worker 1%)[22m

[2m    Isolate [22m [33m4 workers spawned[39m[2m · ~104ms startup each (spawn + environment, per file)[22m
[2m            [22m [2mat least ~313ms faster with [22m[33misolate: false[39m[2m — reuses workers across files instead of one per file[22m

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
apply-indexes: applied 4 statements
```
## vitest tail
```

[1m[30m[46m RUN [49m[39m[22m [36mv5.1.1 [39m[90m/home/runner/work/memory_api/memory_api[39m

 [32m✓[39m src/test/mcp.db.test.ts [2m([22m[2m26 tests[22m[2m)[22m[33m 335[2mms[22m[39m
 [32m✓[39m src/test/api.db.test.ts [2m([22m[2m21 tests[22m[2m)[22m[33m 427[2mms[22m[39m
 [32m✓[39m src/test/report1-high.db.test.ts [2m([22m[2m14 tests[22m[2m)[22m[33m 354[2mms[22m[39m
 [32m✓[39m src/test/read-apis.db.test.ts [2m([22m[2m7 tests[22m[2m)[22m[33m 436[2mms[22m[39m
 [32m✓[39m src/test/report1-mid.db.test.ts [2m([22m[2m11 tests[22m[2m)[22m[33m 427[2mms[22m[39m
 [32m✓[39m src/test/ingest.test.ts [2m([22m[2m21 tests[22m[2m)[22m[32m 28[2mms[22m[39m
 [32m✓[39m src/test/transitions.db.test.ts [2m([22m[2m8 tests[22m[2m)[22m[33m 433[2mms[22m[39m
 [32m✓[39m src/test/correct-rules.db.test.ts [2m([22m[2m9 tests[22m[2m)[22m[33m 363[2mms[22m[39m
[90mstdout[2m | src/test/hardening.db.test.ts[2m > [22m[2mP7: audit-export 応答は6週判定の3指標を載せる[2m > [22m[2mmetrics は writes_7d / reads_7d / zero_rate_7d を直近7日窓で返す
[22m[39m{"memoryId":"2de9426a-7706-4028-9cd8-1cdb721a537b","revision":2,"event":"correct","changedBy":"token:test-tpikiao-writer","changedAt":"2026-12-08T13:21:10.609Z"}
{"memoryId":"7ba4aff6-45a7-4632-93b2-9d198d6df8ac","revision":2,"event":"correct","changedBy":"token:test-t1dbx98-writer","changedAt":"2026-12-08T13:21:11.599Z"}
{"memoryId":"03bc626d-1099-45e0-afcb-27faae83178c","revision":2,"event":"delete","changedBy":"token:test-t1dbx98-admin","changedAt":"2026-12-08T13:21:11.645Z"}
{"memoryId":"86e86726-23a0-4f83-9d41-fd1d5cdf7d85","revision":2,"event":"expire","changedBy":"cron:ttl-sweep","changedAt":"2026-12-08T13:21:11.694Z"}
{"memoryId":"de000a55-15e2-4ea1-8d12-290ac2d22fe2","revision":2,"event":"correct","changedBy":"github:testuser","changedAt":"2026-12-08T13:21:12.784Z"}
{"memoryId":"0b5c7d40-cc2c-4fd1-9389-f84dd0146fd4","revision":2,"event":"supersede","changedBy":"token:test-t73udz0-writer","changedAt":"2026-12-08T13:21:13.672Z"}
{"memoryId":"7fa88216-46e9-4f0a-bc18-07bd54a724b4","revision":2,"event":"correct","changedBy":"token:test-t73udz0-writer","changedAt":"2026-12-08T13:21:13.749Z"}
{"memoryId":"7fa88216-46e9-4f0a-bc18-07bd54a724b4","revision":3,"event":"delete","changedBy":"token:test-t73udz0-admin","changedAt":"2026-12-08T13:21:13.772Z"}
{"memoryId":"7326b1b3-4fa2-4e08-bfb6-e540cbcf884c","revision":2,"event":"delete","changedBy":"token:test-t73udz0-admin","changedAt":"2026-12-08T13:21:13.804Z"}
{"memoryId":"7326b1b3-4fa2-4e08-bfb6-e540cbcf884c","revision":3,"event":"restore","changedBy":"token:test-t73udz0-admin","changedAt":"2026-12-08T13:21:13.810Z"}
{"memoryId":"4b0b52e4-fe10-41cb-a5a5-d616a5c8fff0","revision":2,"event":"supersede","changedBy":"token:test-t73udz0-writer","changedAt":"2026-12-08T13:21:13.846Z"}
{"memoryId":"e60e49bf-c1d4-49ae-816f-b20d8635c3d1","revision":2,"event":"delete","changedBy":"token:test-t73udz0-admin","changedAt":"2026-12-08T13:21:13.869Z"}
{"memoryId":"4b0b52e4-fe10-41cb-a5a5-d616a5c8fff0","revision":3,"event":"restore","changedBy":"token:test-t73udz0-admin","changedAt":"2026-12-08T13:21:13.874Z"}
{"memoryId":"79b9ea1b-42b3-41b4-a079-3b14805d2dfb","revision":2,"event":"supersede","changedBy":"token:test-tymuyv0-writer","changedAt":"2026-12-08T13:21:14.778Z"}
{"memoryId":"4c0be890-8607-4cb8-a5b8-bfecc13bcba7","revision":2,"event":"supersede","changedBy":"token:test-tymuyv0-writer","changedAt":"2026-12-08T13:21:14.806Z"}
{"memoryId":"b141a02c-a353-4ea2-82b9-c66924521574","revision":2,"event":"delete","changedBy":"token:test-tymuyv0-admin","changedAt":"2026-12-08T13:21:14.893Z"}
{"memoryId":"35594b68-438f-47a0-9746-5047c7b0d289","revision":2,"event":"delete","changedBy":"token:test-tymuyv0-admin","changedAt":"2026-12-08T13:21:14.922Z"}
{"memoryId":"35594b68-438f-47a0-9746-5047c7b0d289","revision":3,"event":"restore","changedBy":"token:test-tymuyv0-admin","changedAt":"2026-12-08T13:21:14.925Z"}
{"memoryId":"5e7853a7-e5c7-46f9-a74e-04a13fb5673b","revision":2,"event":"delete","changedBy":"token:test-tymuyv0-admin","changedAt":"2026-12-08T13:21:15.015Z"}
{"memoryId":"3b3451f6-ba20-4639-b499-580da891767b","revision":2,"event":"delete","changedBy":"token:test-t38s6pd-admin","changedAt":"2026-12-08T13:21:16.063Z"}
{"memoryId":"ca01288c-fbdc-4c8a-87b6-b50c41d3964d","revision":2,"event":"correct","changedBy":"token:test-t38s6pd-writer","changedAt":"2026-12-08T13:21:16.096Z"}
{"memoryId":"ca01288c-fbdc-4c8a-87b6-b50c41d3964d","revision":3,"event":"delete","changedBy":"token:test-t38s6pd-admin","changedAt":"2026-12-08T13:21:16.126Z"}
{"memoryId":"a1eff174-ce1f-4391-837f-172eb863583c","revision":2,"event":"expire","changedBy":"cron:ttl-sweep","changedAt":"2026-12-08T13:21:16.165Z"}
{"memoryId":"a1eff174-ce1f-4391-837f-172eb863583c","revision":3,"event":"delete","changedBy":"token:test-t38s6pd-admin","changedAt":"2026-12-08T13:21:16.184Z"}
{"memoryId":"230fe902-80ba-4562-8f51-1862b18f613f","revision":2,"event":"supersede","changedBy":"token:test-t38s6pd-writer","changedAt":"2026-12-08T13:21:16.216Z"}
{"memoryId":"230fe902-80ba-4562-8f51-1862b18f613f","revision":3,"event":"delete","changedBy":"token:test-t38s6pd-admin","changedAt":"2026-12-08T13:21:16.241Z"}
{"memoryId":"a252ad5c-7f6a-4ea9-a317-568b819b351f","revision":2,"event":"supersede","changedBy":"token:test-t38s6pd-writer","changedAt":"2026-12-08T13:21:16.268Z"}
{"memoryId":"759a4a29-f25f-4431-934d-a59789493ec9","revision":2,"event":"correct","changedBy":"token:test-t38s6pd-writer","changedAt":"2026-12-08T13:21:16.297Z"}
{"memoryId":"759a4a29-f25f-4431-934d-a59789493ec9","revision":3,"event":"correct","changedBy":"token:test-t38s6pd-writer","changedAt":"2026-12-08T13:21:16.314Z"}
{"memoryId":"faa3a836-e06d-4a50-9c63-23373efd6142","revision":2,"event":"delete","changedBy":"token:test-t38s6pd-admin","changedAt":"2026-12-08T13:21:16.349Z"}
{"memoryId":"65c3b8ee-a300-4584-9804-5083c1cae75c","revision":2,"event":"expire","changedBy":"cron:ttl-sweep","changedAt":"2026-12-08T13:21:16.376Z"}
{"memoryId":"ad9ac3f8-b734-4d72-8a04-baa730fe21ca","revision":2,"event":"correct","changedBy":"token:test-ti1ko54-writer","changedAt":"2026-12-08T13:21:17.229Z"}
{"memoryId":"5ebf9525-631b-4261-8a37-0b9985af3bc1","revision":2,"event":"correct","changedBy":"token:test-ti1ko54-writer","changedAt":"2026-12-08T13:21:17.319Z"}
{"memoryId":"5f28532d-e727-4e1b-86ae-d5108590f694","revision":2,"event":"correct","changedBy":"token:test-ti1ko54-writer","changedAt":"2026-12-08T13:21:17.428Z"}
{"memoryId":"6cbeeb13-2e48-49c5-8f08-e986bbb825e8","revision":2,"event":"correct","changedBy":"token:test-ti1ko54-writer","changedAt":"2026-12-08T13:21:17.469Z"}

 [32m✓[39m src/test/hardening.db.test.ts [2m([22m[2m6 tests[22m[2m)[22m[32m 232[2mms[22m[39m
 [32m✓[39m src/test/normalize-query.test.ts [2m([22m[2m6 tests[22m[2m)[22m[32m 6[2mms[22m[39m
 [32m✓[39m src/test/schema-ads.test.ts [2m([22m[2m5 tests[22m[2m)[22m[32m 38[2mms[22m[39m
 [32m✓[39m src/test/input-dates.test.ts [2m([22m[2m2 tests[22m[2m)[22m[32m 12[2mms[22m[39m

[2m Test Files [22m [1m[32m12 passed[39m[22m[90m (12)[39m
[2m      Tests [22m [1m[32m136 passed[39m[22m[90m (136)[39m
[2m   Start at [22m 13:21:09
[2m   Duration [22m 11.18s[2m (import 58%, tests 32%, transform 5%, setup 4%, worker 1%)[22m

[2m     Import [22m [33m30 modules were evaluated 58 times[39m[2m · 5.64s total, 58% of tracked time[22m
[2m            [22m [2m~2.72s faster with [22m[33misolate: false[39m[2m — shared modules are evaluated once per worker instead of once per file[22m
[2m            [22m [2mlearn more: https://vitest.dev/guide/improving-performance#test-isolation[22m

```
