// 실제 Postgres에 붙는 태그드 템플릿 sql — DB 통합 테스트 전용.
import { readFileSync } from "node:fs";

// 앱의 db.ts(Neon 서버리스)와 같은 호출 모양(sql`...`)을 유지한다.
export type PgSql = {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<Record<string, unknown>[]>;
  transaction: (queries: unknown[]) => Promise<unknown>;
};

export type PgTestDb = {
  sql: PgSql;
  pool: { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; end: () => Promise<void> };
};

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
  };

  // Neon의 sql``처럼 await(then) 될 때 실행되는 지연 쿼리 — transaction([...])이 같은 연결에서 순서대로,
  // BEGIN/COMMIT 안에서 실행할 수 있게 한다 (즉시 실행하면 풀의 다른 연결에서 병렬로 돌아 원자성이 깨진다).
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.reduce(
      (acc, chunk, index) => `${acc}${chunk}${index < values.length ? `$${index + 1}` : ""}`,
      ""
    );
    let started: Promise<Rows> | null = null;
    const run = () => (started ??= pool.query(text, values).then((result) => result.rows));
    const query: LazyQuery = {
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
 * 스냅샷 테스트용 스키마 — 실제 스키마(neon-schema.sql)를 그대로 적용한다.
 * 예전에는 holdings·cost_basis 등을 여기에 따로 복사해 두었는데, 다중 통화 컬럼·동기화 트리거·통화 FK 가
 * 들어오면서 복사본이 실제 스키마와 어긋나기 쉬워 원본 파일을 쓰도록 바꿨다. 여러 번 실행해도 안전하다.
 */
export async function ensureSnapshotTestSchema(sql: PgSql): Promise<void> {
  const text = readFileSync("neon-schema.sql", "utf8");
  // 값 없는 태그드 템플릿은 pg 의 단순 쿼리 프로토콜로 실행되어 여러 문장을 한 번에 보낼 수 있다.
  const strings = Object.assign([text], { raw: [text] }) as unknown as TemplateStringsArray;
  await sql(strings);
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
