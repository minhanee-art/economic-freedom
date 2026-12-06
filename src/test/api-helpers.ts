// API 라우트 테스트용 스텁 — node:test의 module mock과 함께 쓴다.
export type SqlHandler = (query: string, values: unknown[]) => unknown;

export type SqlCall = { query: string; values: unknown[] };

type FakeSql = {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
  transaction: (queries: unknown[]) => Promise<unknown>;
};

export function createFakeSql(initialHandler: SqlHandler = () => []) {
  const calls: SqlCall[] = [];
  let handler = initialHandler;

  // 실제 Neon sql 처럼 sql`…` 조각을 다른 sql`…` 의 값으로 넣을 수 있다(src/lib/legacy-contract.ts 의 legacyInt).
  // 조각은 바깥 문장의 query 에 펼쳐 넣고(값 자리는 "?"), 조각 자신의 호출 기록은 지우며 handler 도 부르지 않는다.
  type FakeQuery = Promise<unknown> & { fakeSql?: { text: string; values: unknown[]; call: SqlCall; embedded: boolean } };
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = "";
    const flatValues: unknown[] = [];
    strings.forEach((chunk, index) => {
      text += chunk;
      if (index >= values.length) return;
      const nested = (values[index] as FakeQuery | null)?.fakeSql;
      if (nested) {
        nested.embedded = true;
        const at = calls.indexOf(nested.call);
        if (at >= 0) calls.splice(at, 1);
        text += nested.text;
        flatValues.push(...nested.values);
      } else {
        text += "?";
        flatValues.push(values[index]);
      }
    });
    const query = text.replace(/\s+/g, " ").trim();
    const call = { query, values: flatValues };
    calls.push(call);
    const meta = { text, values: flatValues, call, embedded: false };
    const promise = Promise.resolve().then(() => (meta.embedded ? undefined : handler(query, flatValues))) as FakeQuery;
    promise.fakeSql = meta;
    return promise;
  }) as FakeSql;

  sql.transaction = async (queries: unknown[]) => {
    calls.push({ query: "<transaction>", values: queries });
    return queries;
  };

  return {
    sql,
    calls,
    setHandler(next: SqlHandler) {
      handler = next;
    },
    reset() {
      calls.length = 0;
      handler = initialHandler;
    },
    /** 특정 SQL만 골라 호출 값을 돌려준다 */
    find(fragment: string) {
      return calls.filter((call) => call.query.includes(fragment));
    },
  };
}

export function createSessionState(userId: string | null = "user-1") {
  const state = { userId };
  return {
    state,
    namedExports: {
      getSession: async () => (state.userId ? { userId: state.userId } : null),
      getBearerSession: async () => (state.userId ? { userId: state.userId } : null),
      getRequestSession: async () => (state.userId ? { userId: state.userId, source: "cookie" as const } : null),
    },
  };
}

export type FakeAccount = { id: string; name: string; ownerType: string; accountType?: string };

export function createAccountsState(
  accounts: FakeAccount[] = [{ id: "acc-1", name: "기본 계좌", ownerType: "self" }],
  activeAccountId = "acc-1"
) {
  const state = {
    accounts,
    activeAccountId,
    created: [] as FakeAccount[],
    failCreate: null as Error | null,
  };

  return {
    state,
    namedExports: {
      ACCOUNT_COOKIE: "pension-account",
      ACCOUNT_MAX_AGE: 60,
      getActivePortfolioAccountId: async () => state.activeAccountId,
      getPortfolioAccounts: async () => state.accounts,
      createPortfolioAccount: async (_userId: string, name: string, ownerType: string, accountType?: string) => {
        if (state.failCreate) throw state.failCreate;
        const account = { id: `acc-${state.created.length + 2}`, name, ownerType, accountType };
        state.created.push(account);
        return account;
      },
      updatePortfolioAccount: async (
        _userId: string,
        accountId: string,
        changes: { name?: string; ownerType?: string; accountType?: string }
      ) => {
        const account = state.accounts.find((item) => item.id === accountId);
        if (!account) return null;
        if (changes.name !== undefined && !changes.name.trim()) throw new Error("계좌 이름이 필요합니다.");
        Object.assign(account, {
          ...(changes.name !== undefined ? { name: changes.name.trim() } : {}),
          ...(changes.ownerType ? { ownerType: changes.ownerType } : {}),
          ...(changes.accountType ? { accountType: changes.accountType } : {}),
        });
        return account;
      },
    },
  };
}

export function jsonRequest(method: string, body?: unknown): Request {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  return new Request("https://pension.test/api/route", init);
}

export function rawRequest(method: string, body: string): Request {
  return new Request("https://pension.test/api/route", {
    method,
    headers: { "content-type": "application/json" },
    body,
  });
}

export async function readJson<T = Record<string, unknown>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

export type AuthOptions = {
  body?: unknown;
  /** 세션 쿠키 토큰 (pension-session) */
  cookie?: string;
  /** Authorization: Bearer 토큰 */
  bearer?: string;
  url?: string;
  /** 추가 헤더 (예: X-Portfolio-Account-Id) */
  headers?: Record<string, string>;
};

/** 쿠키 또는 Bearer 인증 헤더를 붙인 요청 */
export function authRequest(method: string, options: AuthOptions = {}): Request {
  const headers: Record<string, string> = { ...options.headers };
  if (options.cookie) headers.cookie = `pension-session=${options.cookie}`;
  if (options.bearer) headers.authorization = `Bearer ${options.bearer}`;
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  return new Request(options.url ?? "https://pension.test/api/route", init);
}

/**
 * 실제 세션 모듈(@/lib/session)을 쓰는 테스트용 — 토큰 검증 때 나가는
 * `SELECT session_version FROM users WHERE id = ?`에 가짜 버전 표로 답한다.
 * 그 쿼리가 아니면 undefined를 돌려주므로 핸들러 맨 앞에서 `?? 나머지 처리`로 쓴다.
 * 표에 없는 사용자는 삭제된 사용자로 본다(빈 결과).
 */
export function answerSessionVersion(
  query: string,
  values: unknown[],
  versions: Map<string, number>
): unknown[] | undefined {
  if (!query.startsWith("SELECT session_version FROM users WHERE id =")) return undefined;
  const version = versions.get(values[0] as string);
  return version === undefined ? [] : [{ session_version: version }];
}
