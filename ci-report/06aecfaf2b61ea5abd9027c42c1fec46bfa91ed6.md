# ci report 06aecfaf2b61ea5abd9027c42c1fec46bfa91ed6
- run: 47659614544 (attempt 1)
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

 [32m✓[39m src/test/schema-ads.test.ts [2m([22m[2m5 tests[22m[2m)[22m[32m 13[2mms[22m[39m
 [32m✓[39m src/test/input-dates.test.ts [2m([22m[2m2 tests[22m[2m)[22m[32m 24[2mms[22m[39m

[2m Test Files [22m [1m[32m2 passed[39m[22m[90m (2)[39m
[2m      Tests [22m [1m[32m7 passed[39m[22m[90m (7)[39m
[2m   Start at [22m 14:14:44
[2m   Duration [22m 1.21s[2m (import 77%, transform 17%, tests 4%, setup 1%, worker 1%)[22m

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

 [32m✓[39m src/test/mcp.db.test.ts [2m([22m[2m26 tests[22m[2m)[22m[33m 482[2mms[22m[39m
 [32m✓[39m src/test/api.db.test.ts [2m([22m[2m21 tests[22m[2m)[22m[33m 363[2mms[22m[39m
 [32m✓[39m src/test/report1-high.db.test.ts [2m([22m[2m14 tests[22m[2m)[22m[33m 333[2mms[22m[39m
 [32m✓[39m src/test/read-apis.db.test.ts [2m([22m[2m7 tests[22m[2m)[22m[33m 663[2mms[22m[39m
   [32m✓[39m #3 GET /memory 一覧 [2m(1)[22m
     [33m[2m✓[22m[39m scope/type/status で絞り込み、total とページ送りが正しい[33m 302[2mms[22m[39m
 [32m✓[39m src/test/report1-mid.db.test.ts [2m([22m[2m11 tests[22m[2m)[22m[33m 650[2mms[22m[39m
 [32m✓[39m src/test/transitions.db.test.ts [2m([22m[2m8 tests[22m[2m)[22m[33m 394[2mms[22m[39m
 [32m✓[39m src/test/correct-rules.db.test.ts [2m([22m[2m9 tests[22m[2m)[22m[33m 341[2mms[22m[39m
[90mstdout[2m | src/test/hardening.db.test.ts[2m > [22m[2mP7: audit-export 応答は6週判定の3指標を載せる[2m > [22m[2mmetrics は writes_7d / reads_7d / zero_rate_7d を直近7日窓で返す
[22m[39m{"memoryId":"5a01cd9d-23e6-452f-8b56-9594b394a86f","revision":2,"event":"correct","changedBy":"token:test-tupeii1-writer","changedAt":"2026-12-06T14:14:48.386Z"}
{"memoryId":"ad5afebe-6191-48bc-ba2c-6628549fd70d","revision":2,"event":"correct","changedBy":"token:test-txcn1wn-writer","changedAt":"2026-12-06T14:14:49.393Z"}
{"memoryId":"f3ba8ea5-cb3d-45c0-8404-7bc37eb08a51","revision":2,"event":"delete","changedBy":"token:test-txcn1wn-admin","changedAt":"2026-12-06T14:14:49.433Z"}
{"memoryId":"6ac4c161-28b1-40c9-92f3-12e262c0e6b2","revision":2,"event":"expire","changedBy":"cron:ttl-sweep","changedAt":"2026-12-06T14:14:49.454Z"}
{"memoryId":"dca5a37c-ef1a-44c9-9536-fae929d9ccc2","revision":2,"event":"correct","changedBy":"github:testuser","changedAt":"2026-12-06T14:14:50.348Z"}
{"memoryId":"bf33da74-e5f9-4653-909f-bfb7a77017e4","revision":2,"event":"supersede","changedBy":"token:test-tows06o-writer","changedAt":"2026-12-06T14:14:51.200Z"}
{"memoryId":"f451f7e7-7057-40ad-9123-77a2d2667c2e","revision":2,"event":"correct","changedBy":"token:test-tows06o-writer","changedAt":"2026-12-06T14:14:51.425Z"}
{"memoryId":"f451f7e7-7057-40ad-9123-77a2d2667c2e","revision":3,"event":"delete","changedBy":"token:test-tows06o-admin","changedAt":"2026-12-06T14:14:51.448Z"}
{"memoryId":"60a2eb68-06da-49b0-83a6-ca8f365cee0b","revision":2,"event":"delete","changedBy":"token:test-tows06o-admin","changedAt":"2026-12-06T14:14:51.476Z"}
{"memoryId":"60a2eb68-06da-49b0-83a6-ca8f365cee0b","revision":3,"event":"restore","changedBy":"token:test-tows06o-admin","changedAt":"2026-12-06T14:14:51.481Z"}
{"memoryId":"20805668-f807-4596-af4b-495d2213243c","revision":2,"event":"supersede","changedBy":"token:test-tows06o-writer","changedAt":"2026-12-06T14:14:51.514Z"}
{"memoryId":"be961305-c1a8-450b-863b-11216ba3a84b","revision":2,"event":"delete","changedBy":"token:test-tows06o-admin","changedAt":"2026-12-06T14:14:51.536Z"}
{"memoryId":"20805668-f807-4596-af4b-495d2213243c","revision":3,"event":"restore","changedBy":"token:test-tows06o-admin","changedAt":"2026-12-06T14:14:51.540Z"}
{"memoryId":"a97c9041-cbfa-4181-84c5-5782b505dcaa","revision":2,"event":"supersede","changedBy":"token:test-tnv9rqr-writer","changedAt":"2026-12-06T14:14:52.366Z"}
{"memoryId":"3e49e326-57b8-41de-919a-5fca7c95e448","revision":2,"event":"supersede","changedBy":"token:test-tnv9rqr-writer","changedAt":"2026-12-06T14:14:52.388Z"}
{"memoryId":"7fcfe6b0-c343-40ef-a576-4f314c4aba47","revision":2,"event":"delete","changedBy":"token:test-tnv9rqr-admin","changedAt":"2026-12-06T14:14:52.438Z"}
{"memoryId":"606110f8-d732-4452-b933-de1f88027e40","revision":2,"event":"delete","changedBy":"token:test-tnv9rqr-admin","changedAt":"2026-12-06T14:14:52.599Z"}
{"memoryId":"606110f8-d732-4452-b933-de1f88027e40","revision":3,"event":"restore","changedBy":"token:test-tnv9rqr-admin","changedAt":"2026-12-06T14:14:52.602Z"}
{"memoryId":"543e4c4f-b747-4f37-b73c-5a09e3b86da8","revision":2,"event":"delete","changedBy":"token:test-tnv9rqr-admin","changedAt":"2026-12-06T14:14:52.680Z"}
{"memoryId":"323306c2-193e-40ad-9ae7-926cbc513319","revision":2,"event":"delete","changedBy":"token:test-td534hg-admin","changedAt":"2026-12-06T14:14:53.492Z"}
{"memoryId":"283bc8e4-1ee2-4fc6-b64f-2d0381e036d4","revision":2,"event":"correct","changedBy":"token:test-td534hg-writer","changedAt":"2026-12-06T14:14:53.522Z"}
{"memoryId":"283bc8e4-1ee2-4fc6-b64f-2d0381e036d4","revision":3,"event":"delete","changedBy":"token:test-td534hg-admin","changedAt":"2026-12-06T14:14:53.545Z"}
{"memoryId":"011ef74d-4987-44b6-8d06-5428334e5e2f","revision":2,"event":"expire","changedBy":"cron:ttl-sweep","changedAt":"2026-12-06T14:14:53.577Z"}
{"memoryId":"011ef74d-4987-44b6-8d06-5428334e5e2f","revision":3,"event":"delete","changedBy":"token:test-td534hg-admin","changedAt":"2026-12-06T14:14:53.594Z"}
{"memoryId":"bbac74a9-8c34-4d27-aae3-a4441bf508a3","revision":2,"event":"supersede","changedBy":"token:test-td534hg-writer","changedAt":"2026-12-06T14:14:53.631Z"}
{"memoryId":"bbac74a9-8c34-4d27-aae3-a4441bf508a3","revision":3,"event":"delete","changedBy":"token:test-td534hg-admin","changedAt":"2026-12-06T14:14:53.653Z"}
{"memoryId":"54adbd9f-4f10-4277-a51c-b38adbe0e310","revision":2,"event":"supersede","changedBy":"token:test-td534hg-writer","changedAt":"2026-12-06T14:14:53.679Z"}
{"memoryId":"888f882f-bf18-433b-be78-a5f9304ad20c","revision":2,"event":"correct","changedBy":"token:test-td534hg-writer","changedAt":"2026-12-06T14:14:53.705Z"}
{"memoryId":"888f882f-bf18-433b-be78-a5f9304ad20c","revision":3,"event":"correct","changedBy":"token:test-td534hg-writer","changedAt":"2026-12-06T14:14:53.720Z"}
{"memoryId":"7e1ffbdd-db80-435d-ab83-bcc6271c02ac","revision":2,"event":"delete","changedBy":"token:test-td534hg-admin","changedAt":"2026-12-06T14:14:53.755Z"}
{"memoryId":"b2dbac04-3ada-4512-8e8a-2d63d0fb1a6f","revision":2,"event":"expire","changedBy":"cron:ttl-sweep","changedAt":"2026-12-06T14:14:53.781Z"}
{"memoryId":"30c4f875-333d-4d3e-8c7a-1bceb681922f","revision":2,"event":"correct","changedBy":"token:test-t8m2pyf-writer","changedAt":"2026-12-06T14:14:54.428Z"}
{"memoryId":"287e3719-0550-490c-beb0-389dca7175f8","revision":2,"event":"correct","changedBy":"token:test-t8m2pyf-writer","changedAt":"2026-12-06T14:14:54.529Z"}
{"memoryId":"2a131d4e-af19-4dd5-abb2-a4a3f183579a","revision":2,"event":"correct","changedBy":"token:test-t8m2pyf-writer","changedAt":"2026-12-06T14:14:54.627Z"}
{"memoryId":"88e9dc07-c5cd-407b-ac0a-b85dc60af126","revision":2,"event":"correct","changedBy":"token:test-t8m2pyf-writer","changedAt":"2026-12-06T14:14:54.668Z"}

 [32m✓[39m src/test/hardening.db.test.ts [2m([22m[2m6 tests[22m[2m)[22m[32m 177[2mms[22m[39m
 [32m✓[39m src/test/input-dates.test.ts [2m([22m[2m2 tests[22m[2m)[22m[32m 8[2mms[22m[39m
 [32m✓[39m src/test/schema-ads.test.ts [2m([22m[2m5 tests[22m[2m)[22m[32m 13[2mms[22m[39m

[2m Test Files [22m [1m[32m10 passed[39m[22m[90m (10)[39m
[2m      Tests [22m [1m[32m109 passed[39m[22m[90m (109)[39m
[2m   Start at [22m 14:14:47
[2m   Duration [22m 9.28s[2m (import 50%, tests 42%, transform 5%, setup 3%, worker 1%)[22m

[2m     Import [22m [33m25 modules were evaluated 50 times[39m[2m · 4.11s total, 50% of tracked time[22m
[2m            [22m [2m~2.06s faster with [22m[33misolate: false[39m[2m — shared modules are evaluated once per worker instead of once per file[22m
[2m            [22m [2mlearn more: https://vitest.dev/guide/improving-performance#test-isolation[22m

```
