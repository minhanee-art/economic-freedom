// 실제 Postgres에 붙는 태그드 템플릿 sql — DB 통합 테스트 전용.
import { bootstrapSchema } from "../../scripts/schema/bootstrap.mjs";

// 앱의 db.ts(Neon 서버리스)와 같은 호출 모양(sql`...`)을 유지한다.
export type PgSql = {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<Record<string, unknown>[]>;
  transaction: (queries: unknown[]) => Promise<unknown>;
};

type PgQueryable = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

export type PgTestPool = PgQueryable & {
  connect: () => Promise<PgQueryable & { release: () => void }>;
  end: () => Promise<void>;
};

export type PgTestDb = {
  sql: PgSql;
  pool: PgTestPool;
};

/** sql`…` 호출 하나의 원래 조각(중첩 조각을 펼치기 전) */
export type SqlParts = { strings: readonly string[]; values: unknown[] };

/** 중첩된 sql`…` 조각을 펼쳐 $1, $2 … 자리표시자 SQL 과 값 목록을 만든다. */
export function flattenSql(parts: SqlParts): { text: string; values: unknown[]; rawValues: unknown[] } {
  const acc = { text: "", values: [] as unknown[] };
  const walk = (p: SqlParts) => {
    p.strings.forEach((chunk, index) => {
      acc.text += chunk;
      if (index < p.values.length) {
        const value = p.values[index];
        const nested = (value as { sqlParts?: SqlParts } | null)?.sqlParts;
        if (nested) {
          walk(nested);
        } else {
          acc.values.push(value);
          acc.text += `$${acc.values.length}`;
        }
      }
    });
  };
  walk(parts);
  return { ...acc, rawValues: parts.values };
}

/** `pg`는 통합 테스트에서만 쓰므로 동적 import 한다 (일반 테스트 실행에서는 이 경로를 타지 않음). */
export async function createPgTestDb(connectionString: string): Promise<PgTestDb> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString, max: 4 });

  type Rows = Record<string, unknown>[];
  type QueryClient = { query: (text: string, values?: unknown[]) => Promise<{ rows: Rows }> };
  type LazyQuery = PromiseLike<Rows> & {
    catch: Promise<Rows>["catch"];
    finally: Promise<Rows>["finally"];
    runOn: (client: QueryClient) => Promise<Rows>;
    sqlParts: SqlParts;
  };

  // Neon의 sql``처럼 await(then) 될 때 실행되는 지연 쿼리 — transaction([...])이 같은 연결에서 순서대로,
  // BEGIN/COMMIT 안에서 실행할 수 있게 한다 (즉시 실행하면 풀의 다른 연결에서 병렬로 돌아 원자성이 깨진다).
  // Neon 처럼 sql`…` 조각을 다른 sql`…` 의 값으로 넣으면 그 자리에 조각의 SQL 을 이어 붙인다.
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const flat = flattenSql({ strings, values });
    const text = flat.text;
    values = flat.values;
    let started: Promise<Rows> | null = null;
    const run = () => (started ??= pool.query(text, values).then((result) => result.rows));
    const query: LazyQuery = {
      sqlParts: { strings, values: flat.rawValues },
      runOn: (client) => client.query(text, values).then((result) => result.rows),
      then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
      catch: (onRejected) => run().catch(onRejected),
      finally: (onFinally) => run().finally(onFinally),
    };
    return query;
  }) as unknown as PgSql;

  sql.transaction = async (queries: unknown[]) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const results: unknown[] = [];
      for (const query of queries) {
        if (query && typeof (query as LazyQuery).runOn === "function") {
          results.push(await (query as LazyQuery).runOn(client));
        } else if (typeof query === "function") {
          results.push(await (query as (tx: unknown) => Promise<unknown>)(sql));
        }
      }
      await client.query("COMMIT");
      return results;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  };

  return { sql, pool };
}

/**
 * 테스트 DB 스키마 — 새 DB 와 같은 절차(scripts/schema/base.sql + scripts/migrate.mjs 실행기 up)로 최종 스키마를 만든다.
 * schema_migrations 이력이 남으므로, 두 번 불러도 base.sql 은 건너뛰고 실행기는 이미 적용된 버전을 이력으로 건너뛴다.
 * 예전에는 neon-schema.sql(0001~ 본문을 이어 붙인 파일)을 그대로 적용했는데, 이력이 남지 않고 뒤 마이그레이션이
 * 컬럼·제약을 지우면 앞 본문의 사전 검사가 깨져 이 방식으로 바꿨다. neon-schema.sql 은 이제 이 절차의 생성물이다.
 */
export async function applyTestSchema(pool: PgTestPool, { to }: { to?: string } = {}): Promise<void> {
  const client = await pool.connect();
  try {
    // to 를 주면 그 버전에 고정한다(옛 컬럼이 있어야 하는 테스트). 아니면 TEST_SCHEMA_TO, 그것도 없으면 마지막 버전까지.
    await bootstrapSchema(client, { to: to ?? testSchemaTarget() });
  } finally {
    client.release();
  }
}

/**
 * 테스트 스키마를 어디까지 올릴지 — 기본은 마지막 마이그레이션까지. TEST_SCHEMA_TO=NNNN 이면 그 버전까지만 올린다.
 * 옛 컬럼 정리 PR-4: 앱 코드는 0007(옛 컬럼 삭제) 적용 전·후 어느 쪽에서도 돌아야 하므로, 쓰기 경로 테스트는
 * scripts/verify-snapshot-db.sh 에서 TEST_SCHEMA_TO=0006 으로 한 번 더 돈다.
 */
export function testSchemaTarget(): string | null {
  const to = process.env.TEST_SCHEMA_TO?.trim();
  if (!to) return null;
  if (!/^\d{4}$/.test(to)) throw new Error(`TEST_SCHEMA_TO 는 NNNN 형식이다: ${to}`);
  return to;
}

/** 옛 INTEGER(스냅샷은 NUMERIC) 금액·수량 컬럼 16개 [표, 옛 컬럼] — 0007 이 지운다. */
export const LEGACY_AMOUNT_COLUMNS: readonly (readonly [string, string])[] = [
  ["holdings", "shares"], ["holdings", "current_price"],
  ["cost_basis", "total_cost"], ["cost_basis", "total_shares"],
  ["purchase_records", "total_spent"],
  ["purchase_items", "quantity"], ["purchase_items", "price_at_purchase"], ["purchase_items", "cost"],
  ["sell_items", "quantity"], ["sell_items", "price"],
  ["dividends", "amount"],
  ["child_holdings", "shares"], ["child_holdings", "avg_price"], ["child_holdings", "current_price"],
  ["portfolio_value_snapshots", "total_value"], ["portfolio_value_snapshots", "total_cost"],
];

/**
 * 옛 컬럼 16개가 모두 있으면 "present"(0007 전), 모두 없으면 "dropped"(0007 뒤). 일부만 있으면 던진다.
 */
export async function legacyColumnState(db: PgQueryable): Promise<"present" | "dropped"> {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS n FROM information_schema.columns
     WHERE table_schema = 'public' AND (table_name, column_name) IN (${LEGACY_AMOUNT_COLUMNS.map(([t, c]) => `('${t}', '${c}')`).join(", ")})`
  );
  const n = Number(rows[0].n);
  if (n === LEGACY_AMOUNT_COLUMNS.length) return "present";
  if (n === 0) return "dropped";
  throw new Error(`옛 컬럼이 일부만 있다(${n}/${LEGACY_AMOUNT_COLUMNS.length})`);
}

/** 오늘 날짜(KST)를 앱과 같은 방식으로 구한다. */
export function todayKst(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function shiftDate(dateKey: string, days: number): string {
  const date = new Date(`${dateKey}T00:00:00+09:00`);
  date.setDate(date.getDate() + days);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}
