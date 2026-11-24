# ci report dbfa03b2d0afcd3c1f69215efd09e0e7e0016ada
- run: 45212989917 (attempt 1)
- install: success
- typecheck: success
- db: success
- tests exit: 1

## install tail
```
npm warn deprecated @esbuild-kit/esm-loader@2.6.5: Merged into tsx: https://tsx.hirok.io
npm warn deprecated @esbuild-kit/core-utils@3.3.2: Merged into tsx: https://tsx.hirok.io

added 84 packages in 21s
```
## typecheck tail
```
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

[1m[46m RUN [49m[22m [36mv3.2.7 [39m[90m/home/runner/work/memory_api/memory_api[39m

 [32m✓[39m src/test/api.test.ts [2m([22m[2m21 tests[22m[2m)[22m[33m 370[2mms[22m[39m
 [32m✓[39m src/test/read-apis.test.ts [2m([22m[2m7 tests[22m[2m)[22m[33m 921[2mms[22m[39m
   [33m[2m✓[22m[39m #3 GET /memory 一覧[2m > [22mscope/type/status で絞り込み、total とページ送りが正しい [33m 710[2mms[22m[39m
 [32m✓[39m src/test/transitions.test.ts [2m([22m[2m8 tests[22m[2m)[22m[33m 412[2mms[22m[39m
 [31m❯[39m src/test/correct-rules.test.ts [2m([22m[2m9 tests[22m[2m | [22m[31m1 failed[39m[2m)[22m[33m 344[2mms[22m[39m
[31m   [31m×[31m M03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mtitle だけ変えても再埋め込みされる (旧: content変更時のみ)[39m[32m 135[2mms[22m[39m
[31m     → expected NaN to be less than 0.85[39m
   [32m✓[39m M03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mnote だけの PATCH は 400「訂正文が空」(superRefineの既存仕様の確認)[32m 22[2mms[22m[39m
   [32m✓[39m M03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22m同一内容への PATCH は自分自身に衝突しない (除外の検査)[32m 48[2mms[22m[39m
   [32m✓[39m M03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22m他の active 記憶と同じ姿になろうとした PATCH は 409 (旧: 素通り)[32m 37[2mms[22m[39m
   [32m✓[39m M03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mdecision から PATCH で evidence を空にできなくなる (旧: 抜けた)[32m 15[2mms[22m[39m
   [32m✓[39m M03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mdecision の reason は PATCH で null / 空白にできなくなる (旧: 抜けた)[32m 17[2mms[22m[39m
   [32m✓[39m M03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mdecision の evidence は別の妥当な証拠に差し替えられる (正規経路は塞がない)[32m 23[2mms[22m[39m
   [32m✓[39m M03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mconstraint に PATCH で ttl_days を付けられなくなる (旧: 付いた)[32m 15[2mms[22m[39m
   [32m✓[39m M03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mtodo の ttl_days は PATCH で null にできず、延長はできる (旧: null化が通った)[32m 31[2mms[22m[39m
 [32m✓[39m src/test/hardening.test.ts [2m([22m[2m5 tests[22m[2m)[22m[32m 216[2mms[22m[39m

[31m⎯⎯⎯⎯⎯⎯⎯[39m[1m[41m Failed Tests 1 [49m[22m[31m⎯⎯⎯⎯⎯⎯⎯[39m

[41m[1m FAIL [22m[49m src/test/correct-rules.test.ts[2m > [22mM03: PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰)[2m > [22mtitle だけ変えても再埋め込みされる (旧: content変更時のみ)
[31m[1mAssertionError[22m: expected NaN to be less than 0.85[39m
[36m [2m❯[22m src/test/correct-rules.test.ts:[2m39:58[22m[39m
    [90m 37| [39m      body: { scope: scope("m03-title"), q: "旧件名の記憶\n" + content, limi…
    [90m 38| [39m    })[33m;[39m
    [90m 39| [39m    expect(Number(stale.json?.results?.[0]?.similarity)).toBeLessThan(…
    [90m   | [39m                                                         [31m^[39m
    [90m 40| [39m  })[33m;[39m
    [90m 41| [39m

[31m[2m⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯[22m[39m


[2m Test Files [22m [1m[31m1 failed[39m[22m[2m | [22m[1m[32m4 passed[39m[22m[90m (5)[39m
[2m      Tests [22m [1m[31m1 failed[39m[22m[2m | [22m[1m[32m49 passed[39m[22m[90m (50)[39m
[2m   Start at [22m 16:08:45
[2m   Duration [22m 5.77s[2m (transform 373ms, setup 132ms, collect 2.08s, tests 2.26s, environment 1ms, prepare 483ms)[22m


::error file=/home/runner/work/memory_api/memory_api/src/test/correct-rules.test.ts,title=src/test/correct-rules.test.ts > M03%3A PATCH (correct) の再ガード・再埋め込み・規則再適用 (バグ2回帰) > title だけ変えても再埋め込みされる (旧%3A content変更時のみ),line=39,column=58::AssertionError: expected NaN to be less than 0.85%0A ❯ src/test/correct-rules.test.ts:39:58%0A%0A
```
