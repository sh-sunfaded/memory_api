// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
// P5 (2026-11-28): unit 層 (vitest.unit.config.ts) 用の setupFiles。
// この層は DB も埋め込みも使わない (*.db.test.ts だけが使う) ので、
// DATABASE_URL の検査も埋め込みモックの起動も行わない。server本体は
// module scope で env を読まない (lazy proxy) ので整備なしで import できる。

export {};
