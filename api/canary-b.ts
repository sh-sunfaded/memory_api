// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//
// 案C実験 (ADR-0015, 2026-11-28): 動的リテラル import 側の canary。
// branch preview 専用で、main には混ぜない。

export const canaryValue = (): string => "canary-b-ok";
