// legacyColumnWrites(단위 테스트에서 "쿼리가 옛 INTEGER 컬럼에 쓰지 않는다"를 보는 도우미) 자체의 테스트 —
// 빈 배열만 돌려주는 도우미면 위 단언들이 아무것도 지키지 못하므로, 실제로 잡아내는지 본다.
import assert from "node:assert/strict";
import test from "node:test";

import { legacyColumnWrites } from "@/test/api-helpers";

test("INSERT 컬럼 목록·UPDATE SET·ON CONFLICT DO UPDATE SET 의 옛 컬럼 쓰기를 잡는다", () => {
  assert.deepEqual(legacyColumnWrites("INSERT INTO holdings (id, current_price, shares, shares_dec) VALUES (?, ?, ?, ?)"), [
    "holdings.shares (INSERT)",
    "holdings.current_price (INSERT)",
  ]);
  assert.deepEqual(legacyColumnWrites("UPDATE holdings h SET shares = ?, shares_dec = ? WHERE id = ?"), ["holdings.shares (UPDATE)"]);
  assert.deepEqual(
    legacyColumnWrites("INSERT INTO cost_basis (user_id, total_cost_dec) VALUES (?, ?) ON CONFLICT (user_id, holding_id) DO UPDATE SET total_cost = EXCLUDED.total_cost, total_cost_dec = EXCLUDED.total_cost_dec"),
    ["cost_basis.total_cost (ON CONFLICT)"]
  );
  assert.deepEqual(legacyColumnWrites("WITH upd AS ( UPDATE dividends d SET amount = ?::int, amount_dec = ? FROM cand WHERE d.id = cand.id ) SELECT 1"), [
    "dividends.amount (UPDATE)",
  ]);
  assert.deepEqual(legacyColumnWrites("INSERT INTO sell_items (user_id, quantity, price, quantity_dec) SELECT ?, ?, ?, ?"), [
    "sell_items.quantity (INSERT)",
    "sell_items.price (INSERT)",
  ]);
});

test("새 컬럼·별칭·다른 표의 같은 이름·읽기는 세지 않는다", () => {
  assert.deepEqual(legacyColumnWrites("INSERT INTO holdings (id, shares_dec, current_price_dec) VALUES (?, ?, ?)"), []);
  assert.deepEqual(legacyColumnWrites("UPDATE holdings SET shares_dec = h.shares - 1 WHERE id = ?"), []);
  assert.deepEqual(legacyColumnWrites("INSERT INTO child_gifts (child_id, amount) VALUES (?, ?)"), []);
  assert.deepEqual(legacyColumnWrites("SELECT shares, total_cost FROM holdings JOIN cost_basis USING (id)"), []);
});
