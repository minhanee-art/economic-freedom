// 모바일 앱(Expo web 타깃) 종단 간 스모크 테스트 — Playwright(Chromium, 모바일 뷰포트).
//
// 직접 실행하기보다 저장소 루트의 scripts/mobile-e2e/run.sh 를 쓴다(DB·서버·Expo 를 띄우고 정리까지 한다).
// 이 파일만 따로 돌릴 때 필요한 환경변수:
//   E2E_APP_URL         Expo web 주소 (예: http://localhost:8461)
//   E2E_API_URL         앱이 쓰는 API 주소(EXPO_PUBLIC_API_BASE_URL 과 같게, 예: CORS 프록시 http://127.0.0.1:3462)
//   E2E_DIRECT_API_URL  Next 서버 직접 주소(CORS 확인·데이터 준비용, 예: http://127.0.0.1:3461)
//   E2E_OUT             스크린샷·결과 JSON 저장 경로 (기본: mobile/e2e/artifacts — .gitignore 처리됨)
//   PLAYWRIGHT_DIR      playwright 패키지가 설치된 디렉터리(node_modules 의 부모). 저장소에 넣지 않고 임시 설치해 쓴다.
//   E2E_FOREIGN_WRITES  "1" 이면 서버를 외화 입력 플래그 ON 으로 띄운 것으로 보고 다중 통화 외화 단계를 더 돈다(run.sh 가 넘긴다).
//   E2E_DB_URL          외화 단계의 데이터 준비(해외 종목 마스터·환율 한 줄)용 일회용 로컬 DB 주소(run.sh 가 넘긴다, localhost 만).
//
// 결과: 단계별 통과/실패와 콘솔 오류·실패한 요청을 표준 출력과 $E2E_OUT/results.json 에 남긴다.
// 하나라도 실패하면 종료 코드 1.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_URL = (process.env.E2E_APP_URL ?? "http://localhost:8461").replace(/\/+$/, "");
const API_URL = (process.env.E2E_API_URL ?? "http://127.0.0.1:3462").replace(/\/+$/, "");
const DIRECT_API_URL = (process.env.E2E_DIRECT_API_URL ?? "http://127.0.0.1:3461").replace(/\/+$/, "");
const OUT = process.env.E2E_OUT ?? path.join(here, "artifacts");
const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR ?? here, "noop.js"));
const { chromium, devices } = require("playwright");

// 운영 주소로는 어떤 요청도 보내지 않는다.
for (const url of [APP_URL, API_URL, DIRECT_API_URL]) {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1"].includes(host)) throw new Error(`로컬 주소만 허용합니다: ${url}`);
}

mkdirSync(OUT, { recursive: true });

const stamp = Date.now();
const EMAIL = `e2e-${stamp}@example.test`;
const PASSWORD = "E2e-pass-1234";
const NEW_PASSWORD = "E2e-pass-5678";
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul" }).format(new Date());

// ── 관찰 기록 ─────────────────────────────────────────
const results = [];
let current = null;
const apiLog = []; // { step, method, url, accountHeader, status }

function note(kind, detail) {
  if (current) current[kind].push(detail);
}

async function step(name, fn) {
  current = { name, status: "통과", error: null, consoleErrors: [], consoleWarnings: [], pageErrors: [], failedRequests: [], notes: [] };
  results.push(current);
  const started = Date.now();
  try {
    await fn(current);
  } catch (error) {
    current.status = "실패";
    current.error = error instanceof Error ? error.message.split("\n")[0] : String(error);
    await shot(`FAIL-${results.length}`).catch(() => {});
  }
  current.ms = Date.now() - started;
  const mark = current.status === "통과" ? "✔" : "✘";
  console.log(`${mark} ${name}${current.error ? ` — ${current.error}` : ""}`);
  for (const kind of ["consoleErrors", "consoleWarnings", "pageErrors", "failedRequests", "notes"]) {
    for (const item of current[kind]) console.log(`    · ${kind}: ${item}`);
  }
}

let page;
let shotIndex = 0;
async function shot(label) {
  shotIndex += 1;
  const file = path.join(OUT, `${String(shotIndex).padStart(2, "0")}-${label}.png`);
  await page.screenshot({ path: file, fullPage: true });
  note("notes", `screenshot ${path.relative(process.cwd(), file)}`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// ── 화면 조작 도우미 ────────────────────────────────────
// 스택 화면은 웹에서도 이전 화면을 DOM 에 남겨 두므로 보이는 요소만 대상으로 한다.
const visible = (locator) => locator.filter({ visible: true });
const text = (value, exact = false) => visible(page.getByText(value, { exact })).first();
const button = (name, exact = true) => visible(page.getByRole("button", { name, exact })).first();
// 계좌 칩·기록 화면의 종목 선택은 라디오 묶음(accessibilityRole="radio")이다.
const radio = (name, exact = false) => visible(page.getByRole("radio", { name, exact })).first();

async function expectText(value, timeout = 30000, exact = false) {
  await text(value, exact).waitFor({ state: "visible", timeout });
}

async function openTab(label) {
  // 새로고침 직후에는 탭바가 아직 없을 수 있어 나타날 때까지 기다린 뒤 고른다(없는 채로 링크를 찾다 시간 초과되지 않게).
  await visible(page.getByRole("tab")).first().waitFor({ state: "visible", timeout: 60000 });
  const tab = visible(page.getByRole("tab", { name: label })).first();
  if (await tab.count()) await tab.click();
  else await visible(page.getByRole("link", { name: label })).first().click();
}

/** 조건 대기: 화면에 보이는 입력란이 n 개 이상이고 모두 수정 가능해질 때까지(고정 sleep 대신). */
async function waitInputsReady(n, timeout = 30000) {
  await page.waitForFunction(
    (count) => {
      const inputs = [...document.querySelectorAll("input")].filter((el) => el.offsetParent !== null);
      return inputs.length >= count && inputs.every((el) => !el.disabled && !el.readOnly);
    },
    n,
    { timeout }
  );
}

/** 조건 대기: 요소의 속성이 기대값이 될 때까지(클릭 직후 한 번 읽어 비교하면 부하가 높을 때 상태 반영 전일 수 있다). */
async function waitAttr(locator, name, expected, timeout = 15000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    // 다시 그려지며 요소가 바뀔 수 있으므로 매번 로케이터로 다시 읽는다(핸들 고정 X).
    const value = await locator.getAttribute(name, { timeout: 2000 }).catch(() => null);
    if (value === expected) return;
    if (Date.now() > deadline) throw new Error(`${name} 가 ${expected} 가 되지 않음(현재 ${value})`);
    await page.waitForTimeout(100);
  }
}

async function fillInputs(values) {
  await waitInputsReady(values.length);
  const inputs = visible(page.locator("input"));
  for (const [index, value] of values.entries()) {
    if (value === null) continue;
    await inputs.nth(index).fill(value);
  }
}

/** 화면이 보내는 다음 API 요청(경로 포함 일치)을 기다린다. */
// 단계가 먼저 실패하면 기다리던 약속이 나중에 거부되므로, 처리되지 않은 거부로 프로세스가 죽지 않게 한다.
function quiet(promise) {
  promise.catch(() => {});
  return promise;
}

function waitApi(pathPart, method = "GET") {
  return quiet(page.waitForResponse((res) => res.url().includes(pathPart) && res.request().method() === method, { timeout: 45000 }));
}

async function apiDirect(pathname, { method = "GET", token, accountId, body } = {}) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (accountId) headers["x-portfolio-account-id"] = accountId;
  const res = await fetch(`${DIRECT_API_URL}${pathname}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

/** 웹 폴백 저장소(localStorage)에서 세션을 읽는다 — 테스트 검증용. */
async function storedSession() {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem("economic-freedom-session");
    return raw ? JSON.parse(raw) : null;
  });
}

// ── 실행 ──────────────────────────────────────────────
const browser = await chromium.launch();
const context = await browser.newContext({ ...devices["Pixel 7"], locale: "ko-KR", timezoneId: "Asia/Seoul" });
page = await context.newPage();

page.on("console", (msg) => {
  if (msg.type() === "error") note("consoleErrors", msg.text().slice(0, 300));
  // 경고는 실패로 보지 않고, 같은 문구는 한 번만 남긴다.
  if (msg.type() === "warning" && !results.some((r) => r.consoleWarnings.includes(msg.text().slice(0, 300)))) {
    note("consoleWarnings", msg.text().slice(0, 300));
  }
});
page.on("pageerror", (error) => note("pageErrors", String(error.message).slice(0, 300)));
page.on("requestfailed", (req) => note("failedRequests", `${req.method()} ${req.url()} — ${req.failure()?.errorText}`));
page.on("response", (res) => {
  const req = res.request();
  if (!res.url().startsWith(API_URL) && !res.url().startsWith(DIRECT_API_URL)) return;
  const entry = {
    step: current?.name,
    method: req.method(),
    url: res.url().replace(API_URL, ""),
    accountHeader: req.headers()["x-portfolio-account-id"] ?? null,
    status: res.status(),
  };
  apiLog.push(entry);
  if (res.status() >= 400 && req.method() !== "OPTIONS") note("failedRequests", `${entry.method} ${entry.url} → HTTP ${entry.status}`);
});
// Alert.alert 의 웹 폴백(window.confirm)은 항상 확인으로 답한다. 메시지는 기록한다.
page.on("dialog", async (dialog) => {
  note("notes", `dialog(${dialog.type()}): ${dialog.message().slice(0, 120)}`);
  await dialog.accept();
});

let token = null;
let firstAccountId = null;
let spouseAccountId = null;

await step("앱 첫 화면(로그인 전) 렌더링", async () => {
  // 첫 요청은 Metro 가 번들을 처음 만드는 시간이 걸려 부하가 높으면 30초를 넘는다 → 로드 완료 대신 화면 문구를 조건으로 기다린다.
  await page.goto(APP_URL, { waitUntil: "domcontentloaded", timeout: 180000 });
  await expectText("로그인하면 내 포트폴리오", 120000);
  await shot("login");
});

await step("CORS: 앱 출처에서 Next 서버 직접 호출(웹 타깃 한정 확인)", async (s) => {
  const outcome = await page.evaluate(async (url) => {
    try {
      const res = await fetch(`${url}/api/accounts`, { headers: { Authorization: "Bearer x" } });
      return `응답 ${res.status}`;
    } catch (error) {
      return `차단: ${error}`;
    }
  }, DIRECT_API_URL);
  // 브라우저 콘솔의 CORS 오류는 예상된 것이므로 이 단계의 기록에서 분리한다.
  s.notes.push(`직접 호출 결과: ${outcome} (서버가 Access-Control-Allow-Origin 을 보내지 않음 → 웹 타깃은 프록시 필요, 네이티브는 영향 없음)`);
  s.consoleErrors.length = 0;
  s.failedRequests.length = 0;
  assert(outcome.startsWith("차단"), `예상과 달리 직접 호출이 통과했습니다: ${outcome}`);
});

await step("회원가입", async () => {
  await page.goto(`${APP_URL}/signup`, { waitUntil: "networkidle" });
  await expectText("이메일과 비밀번호로 계정을 만듭니다");
  await fillInputs([EMAIL, PASSWORD, PASSWORD]);
  const signup = waitApi("/api/mobile/auth/signup", "POST");
  await button("회원가입").click();
  const res = await signup;
  assert(res.status() === 201, `가입 응답 ${res.status()}`);
  // 새 계정은 종목 없이 시작한다 — 홈은 0원 요약 대신 빈 상태
  await expectText("아직 종목이 없습니다");
  const session = await storedSession();
  assert(session?.token, "세션이 저장되지 않았습니다");
  token = session.token;
  await shot("home-after-signup");
});

// ── 신규 계정(종목 없이 시작) ────────────────────────────
// 가입 직후 계정에는 종목이 없다. 앱에서 종목 2개를 추가하고 그중 하나를 매수 기록해, 0주 종목 접기까지 확인한다.
// 이후 단계가 API 로 10주짜리 종목을 시드하므로, 그 전에 확인한다.
const FRESH_HOLDINGS = [
  { name: "신규테스트주식ETF", code: "E2E101" },
  { name: "신규테스트채권ETF", code: "E2E102" },
];
let freshHoldingCount = 0;
let freshPickedName = "";

/** 기록 화면의 종목 선택 목록 상태: 0주 종목 버튼 수, 접기/보기 토글 문구, 보유 종목 버튼 이름. */
async function pickerState() {
  // 계좌 배너는 요약 응답이 도착한 뒤에 그려진다 — 종목 목록도 같은 응답이므로 이를 조건으로 기다린다(요약을 받기 전에는 종목 목록을 그리지 않는다).
  await expectText("기록할 계좌");
  // 계좌 바꾸기 안내는 배너의 ⓘ 말풍선으로 옮겼다 — 버튼(접근성 이름)이 그려졌는지로 배너 렌더를 확인한다.
  await visible(page.getByRole("button", { name: "계좌 바꾸기 안내", exact: true })).first().waitFor({ state: "visible", timeout: 30000 });
  return page.evaluate(() => {
    const shown = (el) => el.offsetParent !== null;
    const buttons = [...document.querySelectorAll('[role="button"], [role="radio"]')].filter(shown);
    const notHeld = buttons.filter((b) => b.textContent.includes("보유 0주"));
    const toggle = buttons.find((b) => /보유하지 않은 종목 \d+개 (보기|접기)/.test(b.textContent));
    return { notHeld: notHeld.map((b) => b.textContent), toggle: toggle ? toggle.textContent : null };
  });
}

await step("레이아웃: 탭바 다섯 라벨이 뷰포트·탭바 안에 온전히 들어옴(잘림 없음)", async (s) => {
  const boxes = await page.evaluate((labels) => {
    const shown = (el) => el.offsetParent !== null || getComputedStyle(el).position === "fixed";
    const tabs = [...document.querySelectorAll('[role="tab"]')].filter(shown);
    return labels.map((label) => {
      const tab = tabs.find((t) => t.textContent.trim().endsWith(label) || t.textContent.includes(label));
      if (!tab) return { label, error: "탭 요소 없음" };
      // 라벨 글자만 가진 가장 안쪽 요소
      const walker = [...tab.querySelectorAll("*")].filter((el) => el.children.length === 0 && el.textContent.trim() === label);
      const el = walker.at(-1);
      if (!el) return { label, error: "라벨 요소 없음" };
      const r = el.getBoundingClientRect();
      const t = tab.getBoundingClientRect();
      const bar = (tab.closest('[role="tablist"]') ?? tab.parentElement).getBoundingClientRect();
      return {
        label,
        label_box: [r.left, r.top, r.right, r.bottom],
        tab_box: [t.left, t.top, t.right, t.bottom],
        bar_box: [bar.left, bar.top, bar.right, bar.bottom],
        viewport: [window.innerWidth, window.innerHeight],
        // 라벨 글자 높이만큼 실제로 그려지는지(요소 내부가 잘려 있으면 scrollHeight 가 더 크다)
        clipped_inside: el.scrollHeight > el.clientHeight + 1,
        font_size: parseFloat(getComputedStyle(el).fontSize),
      };
    });
  }, ["홈", "자산", "배당", "연금", "설정"]);
  const eps = 0.5;
  const problems = [];
  for (const b of boxes) {
    if (b.error) {
      problems.push(`${b.label}: ${b.error}`);
      continue;
    }
    const [l, t, r, bt] = b.label_box;
    const [w, h] = b.viewport;
    s.notes.push(`${b.label}: 글자 ${b.font_size}px, 라벨 ${b.label_box.map((n) => n.toFixed(1)).join(",")} / 탭 ${b.tab_box.map((n) => n.toFixed(1)).join(",")} / 뷰포트 ${w}x${h}`);
    if (l < -eps || r > w + eps || bt > h + eps) problems.push(`${b.label}: 라벨이 뷰포트를 벗어남`);
    if (t < b.bar_box[1] - eps || bt > b.bar_box[3] + eps) problems.push(`${b.label}: 라벨이 탭바 영역을 벗어남`);
    if (bt > b.tab_box[3] + eps) problems.push(`${b.label}: 라벨 아래가 탭 영역 밖으로 ${(bt - b.tab_box[3]).toFixed(1)}px 넘침(잘림)`);
    if (b.clipped_inside) problems.push(`${b.label}: 라벨 요소 안쪽이 잘림`);
    if (!(b.font_size >= 12)) problems.push(`${b.label}: 라벨 글자 ${b.font_size}px(12px 미만)`);
  }
  assert(problems.length === 0, problems.join("; "));
  await shot("tabbar-layout");
});

await step("신규 계정: 홈은 빈 상태(종목 0개, 가짜 손익·추세 표시 없음)", async (s) => {
  await openTab("홈");
  await expectText("아직 종목이 없습니다");
  const res = await apiDirect("/api/holdings", { token });
  assert(res.status === 200 && Array.isArray(res.data), `종목 조회 ${res.status}`);
  assert(res.data.length === 0, `새 계정인데 종목이 ${res.data.length}개 있음(가입 시 예시 종목이 만들어짐)`);
  for (const fake of ["+0.00%", "목표 대비 0%", "총 평가금액"]) {
    assert((await visible(page.getByText(fake)).count()) === 0, `빈 계정 홈에 '${fake}'가 보임`);
  }
  // 첫 사용 안내: 앱에서 할 수 있는 '종목 추가'(3단계 안내 안의 주 버튼)가 '웹에서 …' 버튼들보다 먼저 온다.
  await expectText("처음 시작하기");
  const order = await page.evaluate(() => {
    const names = [...document.querySelectorAll('[role="button"],[role="link"],button,a')]
      .filter((el) => el.offsetParent !== null)
      .map((el) => (el.getAttribute("aria-label") || el.textContent || "").trim());
    return { add: names.indexOf("종목 추가"), web: names.findIndex((n) => n.startsWith("웹에서")) };
  });
  assert(order.add >= 0 && (order.web < 0 || order.add < order.web), `빈 홈에서 '종목 추가'(${order.add})가 '웹에서 …'(${order.web})보다 뒤에 있음`);
  s.notes.push("종목 0개, 홈에 '처음 시작하기' 3단계 안내와 '종목 추가'가 웹 안내보다 먼저");
  await shot("fresh-home-empty");
});

/** 기록·종목 추가 화면(스택)에서 이전 탭 화면으로 돌아온다. 단계가 중간에 실패해도 다음 단계가 탭바에서 시작하도록 실패 시에도 호출한다. */
async function leaveRecordScreen() {
  const pathname = new URL(page.url()).pathname;
  if (pathname.includes("record-") || pathname.includes("add-holding")) await page.goBack().catch(() => {});
  await visible(page.getByRole("tab")).first().waitFor({ state: "visible", timeout: 30000 });
}

await step("신규 계정: 배당·매수 기록 화면의 종목 목록은 '종목 추가'로 가는 빈 상태", async (s) => {
  for (const [tabLabel, openLabel, marker] of [
    ["배당", "배당 수령 기록 추가", "이미 받은 배당을 기록합니다"],
    ["자산", null, "이미 한 거래를 기록합니다"],
  ]) {
    await leaveRecordScreen();
    await openTab(tabLabel);
    if (openLabel) {
      await button(openLabel).click();
    } else {
      // 종목이 없으면 자산 탭은 '매수 기록 추가' 대신 빈 상태의 '종목 추가'만 보인다 — 매수 기록 화면은 주소로 연다
      await expectText("아직 종목이 없습니다");
      assert((await visible(page.getByRole("button", { name: "매수 기록 추가", exact: true })).count()) === 0, "빈 계정 자산 탭에 '매수 기록 추가'가 보임");
      await page.goto(`${APP_URL}/record-purchase`, { waitUntil: "domcontentloaded" });
    }
    await expectText(marker);
    await expectText("기록할 계좌");
    await expectText("종목을 먼저 추가하면 여기서 골라 기록할 수 있습니다");
    assert((await visible(page.getByRole("button", { name: "종목 추가", exact: true })).count()) >= 1, `${tabLabel}: 빈 상태에 '종목 추가'가 없음`);
    // 고를 종목이 없으면 입력칸·저장 버튼은 숨긴다(빈 상태만).
    assert((await visible(page.getByRole("button", { name: "기록 저장", exact: true })).count()) === 0, `${tabLabel}: 종목이 없는데 '기록 저장'이 보임`);
    assert((await visible(page.locator("input")).count()) === 0, `${tabLabel}: 종목이 없는데 입력칸이 보임`);
    s.notes.push(`${tabLabel}: 종목 목록 빈 상태 확인`);
    await shot(`fresh-${tabLabel === "자산" ? "purchase" : "dividend"}-picker-empty`);
  }
  await leaveRecordScreen();
});

await step("신규 계정: 자산 탭 빈 상태 → 종목 추가 화면에서 검증 오류 후 종목 2개 추가(Bearer·계좌 헤더)", async (s) => {
  await openTab("자산");
  await expectText("아직 종목이 없습니다");
  await shot("fresh-holdings-empty");
  // 홈 탭의 빈 상태에도 '종목 추가'가 있고(탭 화면은 DOM 에 남는다) 그 버튼은 자산 탭 아래에 가려져 있다 — 자산 탭 것(문서 순서상 뒤)을 누른다.
  await visible(page.getByRole("button", { name: "종목 추가", exact: true })).last().click();
  await expectText("추가할 계좌");
  await expectText("검색에 없으면 이름과 종목코드 직접 입력");
  await shot("add-holding");

  // 종목 검색(/api/market/search-stocks — 국내 ETF·개별 주식): 결과를 고르면 종목명·종목코드 칸이 채워진다.
  // 실제 목록은 외부(네이버)에서 오므로 응답만 가짜로 바꿔 화면 동작을 본다. 해외 종목 거르기는 서버 단위 테스트(market.test.ts)가 맡는다.
  const searchRoute = "**/api/market/search-stocks**";
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,OPTIONS" };
  let searchAuth = null;
  await page.route(searchRoute, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    searchAuth = req.headers()["authorization"] ?? "";
    const q = new URL(req.url()).searchParams.get("q");
    const items =
      q === "없는종목"
        ? []
        : [
            { code: "999001", name: "검색된배당ETF", market: "KOSPI", kind: "etf", price: 12345, category: "배당" },
            // 개별 주식 — 시세를 못 받은 경우(price: null)도 목록이 깨지지 않아야 한다
            { code: "005930", name: "삼성전자", market: "KOSPI", kind: "stock", price: null, category: "코스피" },
          ];
    return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ items }) });
  });
  await fillInputs(["없는종목"]);
  await expectText("'없는종목' 검색 결과가 없습니다");
  await fillInputs(["검색된"]);
  // ETF·주식 구분이 보이고, 가격이 없는 주식 결과는 코드만 보인다
  await expectText("ETF · 999001 · 12,345원");
  await expectText("주식 · 005930");
  await shot("add-holding-search-results");
  await button("검색된배당ETF, ETF, 999001 선택").click();
  assert(searchAuth?.startsWith("Bearer "), "검색 요청에 Bearer 토큰이 없음");
  const filled = await visible(page.locator("input")).evaluateAll((els) => els.map((el) => el.value));
  assert(JSON.stringify(filled) === JSON.stringify(["", "검색된배당ETF", "999001"]), `검색 결과 선택 뒤 입력란 ${JSON.stringify(filled)}`);
  assert((await visible(page.getByRole("button", { name: /999001 선택$/ })).count()) === 0, "결과를 고른 뒤에도 검색 목록이 남음");
  await shot("add-holding-search-picked");

  // 국내 개별 주식을 고르면 칸이 채워지고, 추가 요청에 kind: "stock" 이 실린다(서버가 이름 키워드로 채권·원자재로 오분류하지 않게).
  // 저장까지 하면 뒤 단계의 종목 수가 달라지므로 이 한 번의 추가 요청만 가짜 201로 받는다(id 가 없으면 앱은 시세 조회를 건너뛴다).
  await fillInputs(["삼성"]);
  await button("삼성전자, 주식, 005930 선택").click();
  const stockFilled = await visible(page.locator("input")).evaluateAll((els) => els.map((el) => el.value));
  assert(JSON.stringify(stockFilled) === JSON.stringify(["", "삼성전자", "005930"]), `주식 선택 뒤 입력란 ${JSON.stringify(stockFilled)}`);
  const holdingsRoute = "**/api/holdings**";
  let stockPostBody = null;
  await page.route(holdingsRoute, async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...cors, "access-control-allow-methods": "GET,POST,OPTIONS" } });
    if (req.method() !== "POST") return route.fallback();
    stockPostBody = req.postDataJSON();
    return route.fulfill({ status: 201, headers: cors, contentType: "application/json", body: JSON.stringify({ holding: {} }) });
  });
  await visible(page.getByRole("button", { name: "종목 추가", exact: true })).last().click();
  await expectText("삼성전자(005930)을(를) 0주로 추가했습니다.");
  assert(
    JSON.stringify(stockPostBody) === JSON.stringify({ code: "005930", name: "삼성전자", kind: "stock" }),
    `주식 추가 요청 본문 ${JSON.stringify(stockPostBody)}`
  );
  await page.unroute(holdingsRoute);
  await page.unroute(searchRoute);
  s.notes.push("종목 검색: ETF·국내 주식 구분 표시, 가격 없는 주식 결과 표시, 주식 선택 시 kind: stock 전송");

  // 형식이 틀린 종목코드는 요청 전에 막는다
  // 입력란 순서: 종목 검색, 종목명, 종목코드 — 검색은 외부 시세 목록에 의존하므로 여기서는 직접 입력만 쓴다.
  await fillInputs([null, "테스트", "30-50"]);
  await visible(page.getByRole("button", { name: "종목 추가", exact: true })).last().click();
  await expectText("종목코드는 숫자와 영문 12자 이하로 입력해주세요.");
  await shot("add-holding-invalid");

  const accounts = await apiDirect("/api/accounts", { token });
  const mainId = accounts.data.accounts[0].id;
  for (const [index, h] of FRESH_HOLDINGS.entries()) {
    await fillInputs([null, h.name, h.code]);
    const post = quiet(page.waitForRequest((req) => req.url().includes("/api/holdings") && req.method() === "POST", { timeout: 15000 }));
    const done = waitApi("/api/holdings", "POST");
    await visible(page.getByRole("button", { name: "종목 추가", exact: true })).last().click();
    const req = await post;
    assert(req.headers()["authorization"]?.startsWith("Bearer "), "종목 추가 요청에 Bearer 토큰이 없음");
    assert(req.headers()["x-portfolio-account-id"] === mainId, `종목 추가 요청 계좌 헤더 ${req.headers()["x-portfolio-account-id"]} (기대 ${mainId})`);
    const res = await done;
    assert(res.status() === 201, `종목 추가 응답 ${res.status()}`);
    await expectText(`${h.name}(${h.code})을(를) 0주로 추가했습니다.`);
    if (index === 0) {
      // 같은 계좌에 같은 종목코드는 다시 넣지 않는다(앱 사전 확인 또는 서버 409 — 문구는 같다).
      // 새 입력을 시작하면 직전 성공 문구와 '이 종목의 매수 기록 추가' 버튼은 사라져 새 오류와 섞이지 않는다.
      await fillInputs([null, "중복", h.code]);
      await visible(page.getByRole("button", { name: "종목 추가", exact: true })).last().click();
      await expectText("이 계좌에 이미 있는 종목코드입니다.");
      assert((await visible(page.getByText("0주로 추가했습니다")).count()) === 0, "중복 오류와 직전 성공 문구가 함께 보임");
      assert(
        (await visible(page.getByRole("button", { name: "이 종목의 매수 기록 추가", exact: true })).count()) === 0,
        "중복 오류와 직전 '이 종목의 매수 기록 추가' 버튼이 함께 보임"
      );
      await shot("add-holding-duplicate");
    }
  }

  const list = await apiDirect("/api/holdings", { token, accountId: mainId });
  const codes = list.data.map((h) => h.code).sort();
  assert(JSON.stringify(codes) === JSON.stringify(FRESH_HOLDINGS.map((h) => h.code).sort()), `서버 종목 ${codes.join(",")}`);
  assert(list.data.every((h) => Number(h.shares) === 0), "앱에서 추가한 종목이 0주가 아님");
  freshHoldingCount = list.data.length;
  s.notes.push(`앱에서 종목 ${freshHoldingCount}개 추가(${codes.join(", ")}), 중복 코드 거절`);
  await shot("add-holding-done");
});

await step("신규 계정: '이 종목의 매수 기록 추가' → 방금 추가한 종목이 골라진 채 열리고 저장 성공", async (s) => {
  const last = FRESH_HOLDINGS.at(-1);
  await visible(page.getByRole("button", { name: "이 종목의 매수 기록 추가", exact: true })).first().click();
  await expectText("이미 한 거래를 기록합니다");
  await pickerState();
  const picked = visible(page.getByRole("radio", { name: new RegExp(last.name) })).first();
  await waitAttr(picked, "aria-selected", "true");
  freshPickedName = last.name;
  s.notes.push(`미리 골라진 종목: ${freshPickedName}`);
  await shot("fresh-purchase-preselected");
  await fillInputs(["2", "5000", today]);
  const post = waitApi("/api/purchases", "POST");
  await button("기록 저장").click();
  const res = await post;
  assert(res.ok(), `매수 기록 저장 실패: HTTP ${res.status()}`);
  await expectText("2주 매수 기록을 추가했습니다");
  // 현재가를 모르던 종목은 기록 단가로 현재가가 채워져 평가금액이 0원(-100%)으로 보이지 않는다
  const list = await apiDirect("/api/holdings", { token });
  const bought = list.data.find((h) => h.code === last.code);
  assert(Number(bought?.shares) === 2 && Number(bought?.current_price) === 5000, `매수 후 종목 ${JSON.stringify(bought)}`);
  await shot("fresh-purchase-saved");
});

await step("신규 계정: 다시 열면 그 종목만 보이고 '보유하지 않은 종목 N개 보기'가 접힘 → 펼침/접기 동작", async (s) => {
  const rest = freshHoldingCount - 1;
  await leaveRecordScreen();
  await openTab("홈");
  await expectText("총 평가금액"); // 매수 기록 뒤 홈이 빈 상태에서 계좌 요약으로 바뀜
  for (const [tabLabel, openLabel, marker] of [
    ["자산", "매수 기록 추가", "이미 한 거래를 기록합니다"],
    ["배당", "배당 수령 기록 추가", "이미 받은 배당을 기록합니다"],
  ]) {
    await openTab(tabLabel);
    await button(openLabel).click();
    await expectText(marker);
    await visible(page.getByRole("button", { name: /보유하지 않은 종목 \d+개/ })).first().waitFor({ state: "visible", timeout: 30000 });
    const collapsed = await pickerState();
    s.notes.push(`${tabLabel}: 접힌 상태 0주 ${collapsed.notHeld.length}개, 토글=${collapsed.toggle}`);
    assert(collapsed.notHeld.length === 0, `${tabLabel}: 접힌 상태인데 0주 종목 ${collapsed.notHeld.length}개가 보임`);
    assert(collapsed.toggle === `보유하지 않은 종목 ${rest}개 보기`, `${tabLabel}: 토글 문구 '${collapsed.toggle}'`);
    assert((await visible(page.getByRole("radio", { name: new RegExp(freshPickedName) })).count()) >= 1, `${tabLabel}: 매수한 종목이 목록에 없음`);
    await button(`보유하지 않은 종목 ${rest}개 보기`).click();
    await button(`보유하지 않은 종목 ${rest}개 접기`).waitFor({ state: "visible", timeout: 15000 });
    const expanded = await pickerState();
    assert(expanded.notHeld.length === rest, `${tabLabel}: 펼친 뒤 0주 종목 ${expanded.notHeld.length}개(기대 ${rest})`);
    await shot(`fresh-${tabLabel === "자산" ? "purchase" : "dividend"}-picker-expanded`);
    await button(`보유하지 않은 종목 ${rest}개 접기`).click();
    await button(`보유하지 않은 종목 ${rest}개 보기`).waitFor({ state: "visible", timeout: 15000 });
    await leaveRecordScreen();
  }
});

await step("데이터 준비(API): 배우자 계좌 추가, 계좌별 보유 종목 등록", async (s) => {
  assert(token, "로그인 토큰 없음");
  const accounts = await apiDirect("/api/accounts", { token });
  firstAccountId = accounts.data.accounts[0].id;
  const created = await apiDirect("/api/accounts", { method: "POST", token, body: { name: "배우자 계좌", ownerType: "spouse" } });
  assert(created.status === 201, `계좌 추가 ${created.status} ${JSON.stringify(created.data)}`);
  spouseAccountId = created.data.account.id;
  const h1 = await apiDirect("/api/holdings", {
    method: "POST",
    token,
    accountId: firstAccountId,
    body: { code: "E2E001", name: "테스트배당ETF", category: "배당", current_price: 12000, shares: 10, avg_price: 10000, target_pct: 50 },
  });
  const h2 = await apiDirect("/api/holdings", {
    method: "POST",
    token,
    accountId: spouseAccountId,
    body: { code: "E2E002", name: "배우자성장ETF", category: "성장", current_price: 20000, shares: 5, avg_price: 18000, target_pct: 50 },
  });
  assert(h1.status === 201 && h2.status === 201, `보유 종목 등록 ${h1.status}/${h2.status} ${JSON.stringify(h1.data ?? h2.data)}`);
  s.notes.push(`계좌: 내 계좌=${firstAccountId}, 배우자 계좌=${spouseAccountId}`);
});

await step("로그인(새로 띄운 화면에서 이메일·비밀번호)", async () => {
  await page.evaluate(() => window.localStorage.clear());
  await page.goto(`${APP_URL}/login`, { waitUntil: "networkidle" });
  await fillInputs([EMAIL, PASSWORD]);
  const login = waitApi("/api/mobile/auth/login", "POST");
  await button("로그인").click();
  assert((await login).status() === 200, "로그인 응답이 200 이 아님");
  await expectText("총 평가금액");
  token = (await storedSession())?.token;
  assert(token, "로그인 후 세션이 저장되지 않았습니다");
});

for (const [label, marker] of [
  ["홈", "총 평가금액"],
  ["자산", /^종목 \d+개$/], // 화면 제목 '자산'은 탭 이름과 같아 표지로 쓰지 않는다
  ["배당", "예상 연 배당"],
  ["연금", "연금 설계"],
  ["설정", "약관 및 안내"],
]) {
  await step(`탭 렌더링: ${label}`, async () => {
    await openTab(label);
    await expectText(marker);
    await visible(page.getByText("데이터를 불러오지 못했습니다")).first().waitFor({ state: "detached", timeout: 1500 }).catch(() => {
      throw new Error("오류 카드가 표시됨");
    });
    await shot(`tab-${label}`);
  });
}

await step("계좌 전환: 배우자 계좌 선택 → 요청 헤더 반영, 다른 탭·새로고침 후에도 유지", async (s) => {
  await openTab("홈");
  await expectText("총 평가금액");
  const chip = radio(/배우자 계좌/);
  await chip.waitFor({ state: "visible", timeout: 10000 });
  const summaryReq = quiet(page.waitForRequest(
    (req) => req.url().includes("/api/mobile/portfolio-summary") && req.headers()["x-portfolio-account-id"] === spouseAccountId,
    { timeout: 15000 }
  ));
  await chip.click();
  await summaryReq;
  await expectText("배우자 계좌"); // 홈 상단 계좌 이름
  await waitAttr(chip, "aria-selected", "true").catch(() => {
    throw new Error("선택된 칩이 aria-selected 로 표시되지 않음");
  });
  await openTab("자산");
  await expectText("배우자성장ETF");
  assert((await text("테스트배당ETF").count()) === 0, "자산 탭에 다른 계좌 종목이 보임");
  await page.reload({ waitUntil: "networkidle" });
  await expectText("배우자성장ETF");
  const after = apiLog.filter((e) => e.step === s.name && e.url.includes("/api/mobile/portfolio-summary"));
  const wrong = after.filter((e) => e.accountHeader !== spouseAccountId);
  s.notes.push(`portfolio-summary 요청 ${after.length}건 중 배우자 계좌 헤더 아님 ${wrong.length}건(전환 직전 요청 포함)`);
  assert(after.at(-1)?.accountHeader === spouseAccountId, "새로고침 후 요청이 배우자 계좌 헤더를 쓰지 않음");
  await shot("account-switched-holdings");
  // 이후 기록 단계는 첫 계좌에서 진행한다.
  await openTab("홈");
  await radio(/내 계좌/).click();
  await expectText("테스트배당ETF").catch(() => {});
});

await step("매수 기록 추가 → 목록 표시(내 계좌)", async (s) => {
  await openTab("자산");
  // 앞 단계가 중간에 실패해도 이 단계는 내 계좌에서 시작한다.
  const mine = radio(/내 계좌/);
  if ((await mine.getAttribute("aria-selected")) !== "true") await mine.click();
  await expectText("테스트배당ETF");
  await button("매수 기록 추가").click();
  await expectText("이미 한 거래를 기록합니다");
  await expectText("기록할 계좌");
  await expectText("내 계좌 · 본인");
  await radio(/테스트배당ETF/).click();
  await fillInputs(["3", "11000", today]); // 수량, 단가, 거래일
  const post = quiet(page.waitForRequest((req) => req.url().includes("/api/purchases") && req.method() === "POST", { timeout: 15000 }));
  await button("기록 저장").click();
  const req = await post;
  s.notes.push(`POST 헤더 계좌=${req.headers()["x-portfolio-account-id"]}`);
  assert(req.headers()["x-portfolio-account-id"] === firstAccountId, "매수 기록 요청이 선택한 계좌 헤더를 쓰지 않음");
  await expectText("3주 매수 기록을 추가했습니다");
  await expectText("테스트배당ETF 3주 × 11,000원");
  // 입력한 거래일이 그대로 돌아오는지(시간대 때문에 하루 밀리지 않는지) 함께 본다.
  await expectText(`${today} · 33,000원`);
  await shot("purchase-added");
});

await step("매수 기록 삭제", async () => {
  const del = waitApi("/api/purchases/", "DELETE");
  // 목록의 삭제 버튼은 대상을 이름에 담는다("2026-11-27 33,000원 매수 기록 삭제") — 날짜·금액으로 이 기록만 고른다.
  await button(`${today} 33,000원 매수 기록 삭제`).click();
  const res = await del;
  assert(res.status() === 200, `삭제 응답 ${res.status()}`);
  await expectText("매수 기록을 삭제했습니다");
  // 보유 종목 등록 때 생긴 초기 매수 기록은 남고, 방금 추가한 기록만 사라져야 한다.
  await text(`${today} · 33,000원`).waitFor({ state: "detached", timeout: 10000 });
  await expectText("테스트배당ETF 10주 × 10,000원");
  await shot("purchase-deleted");
  await page.goBack();
});

await step("배당 기록 추가 → 목록 표시 → 삭제", async () => {
  await openTab("배당");
  await expectText("예상 연 배당");
  await button("배당 수령 기록 추가").click();
  await expectText("이미 받은 배당을 기록합니다");
  await radio(/테스트배당ETF/).click();

  // 분배금 자동 조회: 이력은 외부(네이버)에서 오므로 응답만 가짜로 바꾸고, 저장은 실제 서버(/api/dividends/batch)로 보낸다.
  const shift = (days) => new Date(new Date(`${today}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
  const [past1, past2, future] = [shift(-30), shift(-60), shift(10)];
  const distRoute = "**/api/market/etf-dividend**";
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,OPTIONS" };
  await page.route(distRoute, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const distributions = [future, past1, past2].map((date) => ({ date, perShareAmount: 50 }));
    return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ distributions }) });
  });
  await button("테스트배당ETF 분배금 조회").click();
  await expectText("고른 2건 저장");
  const basis = await text(/보유 [\d,]+주 기준/).innerText();
  const shares = Number(basis.match(/보유 ([\d,]+)주/)[1].replace(/,/g, ""));
  const each = `${(shares * 50).toLocaleString("ko-KR")}원`;
  assert((await visible(page.getByRole("checkbox")).count()) === 2, "기준일이 지나지 않은 분배금이 목록에 보임");
  assert((await visible(page.getByText(future)).count()) === 0, `미래 기준일 ${future} 가 목록에 보임`);
  await visible(page.getByRole("checkbox", { name: new RegExp(`^${past2} `) })).first().click();
  const batch = waitApi("/api/dividends/batch", "POST");
  await button("고른 1건 저장").click();
  const batchRes = await batch;
  assert(batchRes.ok(), `분배금 일괄 저장 응답 ${batchRes.status()}`);
  assert(batchRes.request().headers()["x-portfolio-account-id"] === firstAccountId, "분배금 일괄 저장이 선택한 계좌 헤더를 쓰지 않음");
  await expectText("분배금 1건을 저장했습니다");
  await expectText(`${past1} · ${each}`);
  assert((await visible(page.getByText(`${past2} · ${each}`)).count()) === 0, "고르지 않은 분배금이 저장됨");
  await shot("dividend-auto-saved");
  // 다시 조회하면 방금 저장한 날짜는 '이미 기록 있음'으로 표시되고 기본 선택에서 빠진다.
  await button("테스트배당ETF 분배금 조회").click();
  await expectText("이미 기록 있음");
  await expectText("고른 1건 저장");
  await shot("dividend-auto-recorded");
  await page.unroute(distRoute);
  const autoDel = waitApi("/api/dividends", "DELETE");
  await visible(page.getByRole("button", { name: new RegExp(`^${past1} .* 배당 기록 삭제$`) })).first().click();
  assert((await autoDel).ok(), "자동 조회로 저장한 배당 기록 삭제 실패");
  await expectText("아직 기록이 없습니다.");

  await fillInputs(["4321", today]);
  const post = waitApi("/api/dividends", "POST");
  await button("기록 저장").click();
  assert((await post).ok(), "배당 기록 저장 실패");
  await expectText("배당 수령");
  await expectText(`${today} · 4,321원`);
  await shot("dividend-added");
  const del = waitApi("/api/dividends", "DELETE");
  await visible(page.getByRole("button", { name: new RegExp(`^${today} .* 배당 기록 삭제$`) })).first().click();
  assert((await del).ok(), "배당 기록 삭제 실패");
  await expectText("아직 기록이 없습니다.");
  await shot("dividend-deleted");
  await page.goBack();
});

await step("연금 탭: 요약 표시와 입력 없음 안내", async () => {
  await openTab("연금");
  await expectText(/명의 계좌 \d+개를 합산한 값입니다/);
  await expectText("세액공제 납입");
  await expectText("연금저축·IRP·DC·ISA 계좌가 없어 계산하지 않았습니다");
  await expectText("은퇴 목표가 모두 입력되지 않아 계산하지 않았습니다");
  await expectText("입력이 필요한 항목");
  await expectText("국민연금·퇴직연금·연금보험 예상액을 추가하세요");
  assert((await visible(page.getByRole("link", { name: /^웹에서/ })).count()) === 0, "연금 탭에 '웹에서 …' 버튼이 남아 있음");
  await shot("retirement");
});

await step("연금 탭: 앱에서 은퇴 목표 → 소득원 추가·수정·삭제 → 계좌 유형·납입액·새 계좌 입력", async (s) => {
  // 은퇴 목표: 입력란 순서는 목표 월 생활비, 은퇴 나이, 출생연도, 기대수익률(배우자 계좌가 있어 배우자 출생연도가 뒤에 더 있다).
  await button("은퇴 목표 입력").click();
  await expectText("목표 생활비·은퇴 나이·출생연도를 넣으면");
  await fillInputs(["abc", "60", "1980", "4"]);
  await button("목표 저장").click();
  await expectText("목표 월 생활비는 0 이상의 정수(원)로 입력해주세요.");
  await fillInputs(["3000000"]);
  await radio("본인 총급여 구간 5,500만원 이하").click();
  const patchGoal = waitApi("/api/pension/goal", "PATCH");
  await button("목표 저장").click();
  const goalRes = await patchGoal;
  assert(goalRes.ok(), `은퇴 목표 저장 응답 ${goalRes.status()}`);
  assert(goalRes.request().headers()["authorization"]?.startsWith("Bearer "), "은퇴 목표 저장에 Bearer 토큰이 없음");
  await expectText("은퇴 목표를 저장했습니다.");
  await shot("pension-goal-saved");
  const savedGoal = (await apiDirect("/api/pension/goal", { token })).data.goal;
  assert(
    savedGoal.targetMonthly === 3_000_000 && savedGoal.retirementAge === 60 && savedGoal.birthYear === 1980 && savedGoal.expectedReturnPct === 4 && savedGoal.salaryBracket === "low",
    `서버에 저장된 은퇴 목표 ${JSON.stringify(savedGoal)}`
  );
  await page.goBack();
  // 저장하면 연금 탭이 다시 불러와 목표와 현금흐름이 보인다(새로고침 없이).
  await expectText("60세 은퇴");
  await expectText("은퇴 목표 수정");
  await expectText("목표 대비 충족률");

  // 소득원: 입력란 순서는 이름(선택), 예상 월 수령액, 수령 개시 나이, 수령 종료 나이(선택).
  await button("소득원 추가").click();
  await expectText("예상 수령액을 옮겨 적습니다");
  await button("소득원 추가").click();
  await expectText("예상 월 수령액을 입력해주세요.");
  await fillInputs([null, "1200000", "65"]);
  const postSource = waitApi("/api/pension/income-sources", "POST");
  await button("소득원 추가").click();
  assert((await postSource).status() === 201, "소득원 추가 실패");
  await expectText("월 1,200,000원");
  await expectText("본인 · 국민연금 · 65세부터");
  await button("국민연금 소득원 수정").click();
  await expectText("연금 소득원 수정");
  // 제목은 바로 보이지만 입력란은 저장된 값을 불러온 뒤에 그려진다.
  await button("수정 저장").waitFor({ state: "visible", timeout: 30000 });
  const prefilled = await visible(page.locator("input")).evaluateAll((els) => els.map((el) => el.value));
  assert(JSON.stringify(prefilled) === JSON.stringify(["", "1200000", "65", ""]), `수정 화면 입력란 ${JSON.stringify(prefilled)}`);
  await fillInputs([null, "1300000", null, "90"]);
  const patchSource = waitApi("/api/pension/income-sources/", "PATCH");
  await button("수정 저장").click();
  assert((await patchSource).ok(), "소득원 수정 실패");
  await expectText("월 1,300,000원");
  await expectText("본인 · 국민연금 · 65~90세");
  await shot("pension-source-edited");
  await button("국민연금 소득원 수정").click();
  await button("이 소득원 삭제").waitFor({ state: "visible", timeout: 30000 });
  const delSource = waitApi("/api/pension/income-sources/", "DELETE");
  await button("이 소득원 삭제").click();
  assert((await delSource).ok(), "소득원 삭제 실패");
  await expectText("국민연금·퇴직연금·연금보험 예상액을 추가하세요");

  // 계좌 유형·납입액·새 계좌
  await button("연금 계좌 등록").click();
  await expectText("새 계좌 추가");
  const patchType = waitApi("/api/accounts/", "PATCH");
  await radio("내 계좌 세제 유형 연금저축").click();
  assert((await patchType).ok(), "계좌 유형 저장 실패");
  await expectText("내 계좌 계좌의 세제 유형을 연금저축(으)로 저장했습니다.");
  const paidInput = visible(page.getByLabel(/^내 계좌 \d{4}년 납입액\(원\)$/)).first();
  await paidInput.fill("1000000");
  const putPaid = waitApi("/api/pension/contributions", "PUT");
  await button("내 계좌 납입액 저장").click();
  assert((await putPaid).ok(), "납입액 저장 실패");
  await expectText("납입액 1,000,000원을 저장했습니다.");
  await visible(page.getByLabel("새 계좌 이름", { exact: true })).first().fill("내 계좌");
  await button("계좌 추가").click();
  await expectText("같은 이름의 계좌가 이미 있습니다.");
  await visible(page.getByLabel("새 계좌 이름", { exact: true })).first().fill("앱에서 만든 IRP");
  await radio("새 계좌 세제 유형 IRP").click();
  const postAccount = waitApi("/api/accounts", "POST");
  await button("계좌 추가").click();
  assert((await postAccount).status() === 201, "계좌 추가 실패");
  await expectText("앱에서 만든 IRP 계좌를 추가했습니다.");
  await shot("pension-accounts-saved");
  const list = (await apiDirect("/api/accounts", { token })).data.accounts;
  const made = list.find((a) => a.name === "앱에서 만든 IRP");
  assert(made && made.account_type === "irp" && made.owner_type === "self", `서버의 새 계좌 ${JSON.stringify(made)}`);
  assert(list.find((a) => a.name === "내 계좌")?.account_type === "pension_savings", "내 계좌 유형이 서버에 저장되지 않음");
  await page.goBack();
  // 연금 탭: 세액공제가 계산되고 납입액과 새 계좌가 보인다.
  await expectText("남은 공제 한도");
  await expectText("1,000,000원");
  await expectText("앱에서 만든 IRP");
  // 다른 탭의 계좌 선택 칩에도 새 계좌가 보인다.
  await openTab("홈");
  await radio("앱에서 만든 IRP").waitFor({ state: "visible", timeout: 30000 });
  s.notes.push("은퇴 목표·소득원·계좌 유형·납입액·새 계좌를 앱에서 입력하고 서버 값과 대조");
  await shot("pension-input-home");
});

await step("연금 탭: 명의자별 세액공제 블록과 '제외된 계좌' 안내(서버 요약 API 와 대조)", async (s) => {
  // 연금 유형 계좌: 본인 연금저축, 배우자 IRP, 자녀 연금저축(자녀 명의는 세액공제에서 제외되는 대상).
  const make = async (name, ownerType, accountType) => {
    const res = await apiDirect("/api/accounts", { method: "POST", token, body: { name, ownerType, accountType } });
    assert(res.status === 201, `${name} 계좌 추가 ${res.status} ${JSON.stringify(res.data)}`);
    return res.data.account.id;
  };
  const selfId = await make("본인 연금저축 E2E", "self", "pension_savings");
  const spouseId = await make("배우자 IRP E2E", "spouse", "irp");
  const childId = await make("자녀 연금저축 E2E", "child", "pension_savings");
  // 연도는 서버 요약이 쓰는 올해(서버 시각 기준)에 맞춘다: 계좌를 만든 뒤 요약 연도를 읽어 납입을 넣는다.
  const before = await apiDirect("/api/pension/summary", { token });
  assert(before.status === 200, `요약 API ${before.status}`);
  const year = before.data.year;
  for (const [accountId, amount] of [[selfId, 3_000_000], [spouseId, 2_000_000], [childId, 1_000_000]]) {
    const put = await apiDirect("/api/pension/contributions", { method: "PUT", token, body: { accountId, year, amount } });
    assert(put.status === 200, `납입 기록 ${put.status} ${JSON.stringify(put.data)}`);
  }
  const res = await apiDirect("/api/pension/summary", { token });
  const summary = res.data;
  const credit = summary.taxCredit;
  assert(credit, `세액공제 값이 없음(사유 ${summary.taxCreditUnavailableReason})`);
  const owners = credit.byOwner.map((o) => o.ownerType);
  assert(owners.includes("self") && owners.includes("spouse"), `서버 요약의 명의자: ${owners.join(",")}`);
  assert(credit.excludedAccounts.some((e) => e.id === childId), "서버 요약에 자녀 계좌가 제외 목록에 없음");

  // 앱 목록 표기(DESIGN.md Money: 전체 표기 "162,890,500원")
  const krw = (n) => `${Math.round(n).toLocaleString("ko-KR")}원`;
  const limit = summary.rules.taxCredit.combinedLimit;
  await page.reload({ waitUntil: "domcontentloaded" });
  await openTab("연금");
  await expectText(/명의 계좌 \d+개를 합산한 값입니다/);
  await expectText("연금계좌 납입액");
  const ownerLabel = { self: "본인", spouse: "배우자" };
  for (const owner of credit.byOwner) {
    const label = ownerLabel[owner.ownerType];
    const block = visible(page.locator("div"))
      .filter({ has: page.getByText(label, { exact: true }) })
      .filter({ hasText: "연금계좌 납입액" })
      .last();
    await block.waitFor({ state: "visible", timeout: 30000 });
    const body = (await block.innerText()).replace(/\s+/g, " ");
    const expected = [krw(owner.progress.pensionPaid), `${krw(owner.progress.creditableTotal)} / ${krw(limit)}`, krw(owner.progress.estimatedCredit)];
    for (const want of expected) assert(body.includes(want), `${label} 블록에 '${want}' 없음: ${body.slice(0, 200)}`);
    s.notes.push(`${label}: 납입 ${krw(owner.progress.pensionPaid)}, 한도 ${krw(limit)}, 예상 공제액 ${krw(owner.progress.estimatedCredit)} (화면=서버 일치)`);
  }
  await expectText(krw(credit.progress.estimatedCredit));
  await expectText(`자녀·기타 명의 계좌 ${credit.excludedAccounts.length}개`, 30000);
  for (const ex of credit.excludedAccounts) {
    await expectText(`${ex.name} (자녀 명의`);
    await expectText(`납입 ${krw(ex.paid)}`);
  }
  await shot("retirement-owner-credit");
});

// ── 다중 통화(앱 화면 2) ──────────────────────────────────
// (1) 원화만 있는 계정: 위의 기존 단계가 그대로 통과하고, 다중 통화 표시(표시 통화 전환·손익 3분할)가 보이지 않는다.
// (2)~(4) 외화: 서버를 FOREIGN_WRITES_ENABLED=1 로 띄웠을 때만(E2E_FOREIGN_WRITES=1). 네이버·환율 응답은 page.route 로 가짜,
//         저장은 실제 로컬 서버. 해외 종목 마스터·환율 한 줄은 DB 에 직접 넣는다(E2E_DB_URL — run.sh 가 일회용 컨테이너 주소를 준다).
const FOREIGN_ON = process.env.E2E_FOREIGN_WRITES === "1";
const corsHeaders = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,OPTIONS" };
const field = (label) => visible(page.getByLabel(label, { exact: true })).first();
const krwFull = (n) => `${n < 0 ? "-" : ""}${Math.round(Math.abs(n)).toLocaleString("ko-KR")}원`;
const krwSigned = (n) => (n == null ? "알 수 없음" : `${n > 0 ? "+" : ""}${krwFull(n)}`);
const usd2 = (dec) => `$${Number(dec).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
let mcAccountId = null;
let mcInstrumentId = null;
const MC = { ticker: "E2EUS", quoteCode: "E2EUS.O", name: "E2E미국배당ETF", saved: "E2E미국배당ETF 내이름" };

async function summaryFor(accountId) {
  const res = await apiDirect(`/api/mobile/portfolio-summary?accountId=${accountId}`, { token, accountId });
  assert(res.status === 200, `요약 ${res.status}`);
  return res.data;
}

await step("다중 통화(1): 원화만 있는 계정은 표시 통화 전환·손익 3분할이 보이지 않음", async (s) => {
  const summary = await summaryFor(firstAccountId);
  s.notes.push(`서버 foreignWritesEnabled=${summary.foreignWritesEnabled}, baseCurrency=${summary.baseCurrency}, 통화 ${JSON.stringify(summary.currencies)}`);
  assert(summary.holdings.every((h) => (h.currencyCode ?? summary.baseCurrency) === summary.baseCurrency), "원화 계정에 외화 보유가 있음");
  await openTab("자산");
  const mine = radio(/내 계좌/);
  if ((await mine.getAttribute("aria-selected")) !== "true") await mine.click();
  await expectText("테스트배당ETF");
  for (const hidden of ["표시 통화", "환율 손익", "수수료·기타", "일부 자산 환율 없음"]) {
    assert((await visible(page.getByText(hidden)).count()) === 0, `원화 계정 자산 탭에 '${hidden}'가 보임`);
  }
  await openTab("홈");
  await expectText("총 평가금액");
  for (const hidden of ["주가 손익", "환율 손익"]) {
    assert((await visible(page.getByText(hidden)).count()) === 0, `원화 계정 홈에 '${hidden}'가 보임`);
  }
  await shot("mc-krw-only-home");
});

if (FOREIGN_ON) {
  await step("다중 통화 데이터 준비: 해외 종목 마스터·환율(DB), 해외 계좌(API)", async (s) => {
    assert(process.env.E2E_DB_URL, "E2E_DB_URL 없음");
    const dbHost = new URL(process.env.E2E_DB_URL).hostname;
    assert(["localhost", "127.0.0.1"].includes(dbHost), `로컬 DB 만 허용: ${dbHost}`);
    const pg = createRequire(path.join(here, "..", "..", "package.json"))("pg");
    const client = new pg.Client({ connectionString: process.env.E2E_DB_URL });
    await client.connect();
    try {
      const inst = await client.query(
        `INSERT INTO instruments (ticker, quote_source, quote_code, market, nation_code, currency_code, name, asset_type)
         VALUES ($1, 'naver', $2, 'NASDAQ', 'USA', 'USD', $3, 'etf')
         ON CONFLICT (quote_source, quote_code) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [MC.ticker, MC.quoteCode, MC.name]
      );
      mcInstrumentId = inst.rows[0].id;
      // 환율 조회가 막혀 있어도 평가할 수 있게 저장된 고시 한 줄(3일 전)을 둔다. 네트워크가 되면 서버가 최신 값을 쓴다.
      await client.query(
        `INSERT INTO fx_rates (base_currency, quote_currency, rate, quoted_rate, quoted_unit, rate_kind, source, rate_date)
         VALUES ('USD', 'KRW', 1350, 1350, 1, 'base_rate', 'naver_hana', (now() AT TIME ZONE 'Asia/Seoul')::date - 3)
         ON CONFLICT DO NOTHING`
      );
    } finally {
      await client.end();
    }
    const created = await apiDirect("/api/accounts", { method: "POST", token, body: { name: "해외 계좌", ownerType: "self" } });
    assert(created.status === 201, `계좌 추가 ${created.status}`);
    mcAccountId = created.data.account.id;
    const cfg = await apiDirect("/api/config", { token });
    assert(cfg.data?.foreign_writes_enabled === true, `서버 플래그가 꺼져 있음: ${JSON.stringify(cfg.data)}`);
    s.notes.push(`instrument=${mcInstrumentId}, 해외 계좌=${mcAccountId}`);
  });

  await step("다중 통화: 해외 종목 추가(검색 include=foreign → 등록 → 0주)", async () => {
    await page.reload({ waitUntil: "networkidle" });
    await openTab("자산");
    await radio(/해외 계좌/).click();
    await expectText("아직 종목이 없습니다");
    let searchUrl = "";
    await page.route("**/api/market/search-stocks**", async (route) => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders });
      searchUrl = route.request().url();
      const items = [{ code: MC.ticker, name: MC.name, market: "NASDAQ", kind: "etf", price: null, category: "", quoteCode: MC.quoteCode, nationCode: "USA" }];
      return route.fulfill({ status: 200, headers: corsHeaders, contentType: "application/json", body: JSON.stringify({ items }) });
    });
    // 등록 API 는 서버가 네이버로 다시 확인한다 — 그 응답만 가짜로(시드한 종목 마스터 id 를 돌려준다). 보유 생성은 실제 서버.
    await page.route("**/api/instruments", async (route) => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders });
      const body = { instrument: { id: mcInstrumentId, ticker: MC.ticker, quoteSource: "naver", quoteCode: MC.quoteCode, market: "NASDAQ", nationCode: "USA", currency: "USD", name: MC.name, assetType: "etf" } };
      return route.fulfill({ status: 201, headers: corsHeaders, contentType: "application/json", body: JSON.stringify(body) });
    });
    await button("종목 추가").click();
    await expectText("추가할 계좌");
    await field("종목 검색").fill("E2E미국");
    await visible(page.getByRole("button", { name: new RegExp(`${MC.name}.*선택`) })).first().click();
    assert(searchUrl.includes("include=foreign"), `검색 요청에 include=foreign 없음: ${searchUrl}`);
    // 종목명만 고쳐도 해외 선택이 풀리지 않는다(국내 경로로 원화 보유가 되지 않게) — 고친 이름은 서버에 함께 보낸다.
    await field("종목명").fill(MC.saved);
    const post = waitApi("/api/holdings", "POST");
    await button("종목 추가").click();
    const res = await post;
    assert(res.status() === 201, `해외 보유 생성 ${res.status()}`);
    const body = JSON.parse(res.request().postData() ?? "{}");
    assert(body.instrument_id === mcInstrumentId && body.code === undefined && body.name === MC.saved, `보유 생성 본문 ${JSON.stringify(body)}`);
    await expectText(`${MC.saved}(${MC.ticker}, USD)을(를) 0주로 추가했습니다`);
    const listed = await apiDirect(`/api/holdings?accountId=${mcAccountId}`, { token, accountId: mcAccountId });
    const row = listed.data.find((h) => h.code === MC.ticker);
    assert(row?.instrument_id === mcInstrumentId && row?.currency === "USD", `해외 보유가 원화·instrument 없이 저장됨: ${JSON.stringify(row)}`);
    await page.unroute("**/api/market/search-stocks**");
    await page.unroute("**/api/instruments");
    await shot("mc-foreign-added");
  });

  await step("다중 통화(3): 외화 매수 — 소수 수량, 그날 고시 404 는 참고만(자동 입력 없음), 불러오기 성공 시 채움", async (s) => {
    await visible(page.getByRole("button", { name: "이 종목의 매수 기록 추가", exact: true })).first().click();
    await expectText("이미 한 거래를 기록합니다");
    await field("단가(USD)").waitFor({ state: "visible", timeout: 30000 });
    assert((await visible(page.getByText("기록 금액")).count()) === 0, "외화 매수에 앱 계산 금액이 보임");
    await field("수량(주)").fill("1.23456789");
    await field("단가(USD)").fill("100.5");
    const prev = new Date(new Date(`${today}T00:00:00Z`).getTime() - 3 * 86_400_000).toISOString().slice(0, 10);
    // 고시 응답: 오늘 → 200, 그 밖의 날짜 → 404(nearest_previous_date 참고). 네이버는 서버가 읽으므로 앱이 부르는 서버 응답만 가짜로.
    let slowFx = false;
    await page.route("**/api/fx/rate**", async (route) => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders });
      if (slowFx) await new Promise((r) => setTimeout(r, 1500));
      const asked = new URL(route.request().url()).searchParams.get("date");
      if (asked !== today) {
        return route.fulfill({ status: 404, headers: corsHeaders, contentType: "application/json",
          body: JSON.stringify({ error: "고시 없음", code: "no_quote", date: asked, nearest_previous_date: prev }) });
      }
      return route.fulfill({ status: 200, headers: corsHeaders, contentType: "application/json",
        body: JSON.stringify({ base: "USD", quote: "KRW", rate: "1300.5", rate_date: today, status: "historical", provisional: false }) });
    });
    const fxInput = () => field("거래 당시 환율(원)");
    // 오늘 고시를 불러와 채움 → 날짜를 바꾸면 불러온 값·출처가 지워짐(이전 날짜 값이 남지 않음)
    await button("그날 고시 불러오기").click();
    await expectText(`${today} 고시 값을 넣었습니다`);
    assert((await fxInput().inputValue()) === "1300.5", "불러온 환율이 칸에 없음");
    await visible(page.getByRole("radio", { name: "어제", exact: true })).first().click();
    await page.waitForFunction(() => {
      const el = [...document.querySelectorAll('input[aria-label="거래 당시 환율(원)"]')].find((e) => e.offsetParent !== null);
      return el && el.value === "";
    }, null, { timeout: 15000 });
    assert((await visible(page.getByText("고시 값을 넣었습니다")).count()) === 0, "날짜를 바꿨는데 이전 날짜의 불러오기 안내가 남음");
    // 어제는 고시 없음(404): 이전 고시일은 참고로만, 칸은 비어 있음
    await button("그날 고시 불러오기").click();
    await expectText(`가장 가까운 이전 고시일은 ${prev}입니다`);
    assert((await fxInput().inputValue()) === "", "404 인데 환율 칸이 채워짐(자동 입력 금지)");
    await shot("mc-fx-404-reference");
    // 다시 오늘로 → 불러와 채움
    await visible(page.getByRole("radio", { name: "오늘", exact: true })).first().click();
    await button("그날 고시 불러오기").click();
    await expectText(`${today} 고시 값을 넣었습니다`);
    assert((await fxInput().inputValue()) === "1300.5", "다시 불러온 환율이 칸에 없음");
    // 조회 중에 직접 고치면 늦게 온 응답이 덮어쓰지 않고 출처는 직접 입력(user)
    slowFx = true;
    await button("그날 고시 불러오기").click();
    await fxInput().fill("1290");
    await page.waitForTimeout(2500);
    assert((await fxInput().inputValue()) === "1290", "조회 중 직접 고친 환율이 늦은 응답에 덮어써짐");
    slowFx = false;
    await page.unroute("**/api/fx/rate**");
    const post = waitApi("/api/purchases", "POST");
    await button("기록 저장").click();
    const res = await post;
    const body = JSON.parse(res.request().postData() ?? "{}");
    s.notes.push(`POST 본문 ${JSON.stringify(body)} → HTTP ${res.status()}`);
    assert(res.status() === 201, `외화 매수 저장 ${res.status()}`);
    const item = body.items?.[0] ?? {};
    assert(body.currency === "USD" && item.quantity === "1.23456789" && item.price === "100.5" && item.fxRate === "1290" && item.fxSource === "user", "외화 매수 본문이 기대와 다름");
    assert(item.cost === undefined && item.settledKrw === undefined, "앱이 체결금액을 계산해 보냈거나 빈 결제액을 보냄");
    await expectText("1.23456789주 매수 기록을 추가했습니다");
    await expectText(`${MC.saved} 1.23456789주 × $100.50`);
    await expectText("원화 결제액 모름");
    await shot("mc-foreign-purchase");
    await leaveRecordScreen();
  });

  await step("다중 통화(2): USD 보유 — 원화 기본 표시, 원본 통화 전환, 손익 3분할(서버 값)·'알 수 없음'", async (s) => {
    const summary = await summaryFor(mcAccountId);
    const h = summary.holdings.find((x) => x.code === MC.ticker);
    assert(h, "요약에 해외 보유 없음");
    s.notes.push(`서버: currency=${h.currencyCode} sharesDec=${h.sharesDec} valueOrig=${h.currentValueOriginal} value=${h.currentValue} price=${h.pricePnL} fx=${h.fxPnL} fee=${h.feeOtherPnL} fxStatus=${h.fxStatus} included=${h.valuationIncluded}`);
    assert(h.currencyCode === "USD" && h.sharesDec === "1.23456789", "보유 원본 값이 기대와 다름");
    assert(h.feeOtherPnL === null, "결제액을 적지 않았는데 수수료·기타가 null 이 아님");
    await openTab("자산");
    await expectText(MC.name);
    await expectText("표시 통화");
    await expectText(h.valuationIncluded ? krwFull(h.currentValue) : "환율 없음");
    await expectText(`주가 ${krwSigned(h.pricePnL)}`);
    await expectText(`환율 ${krwSigned(h.fxPnL)}`);
    await expectText("수수료·기타 알 수 없음");
    await expectText("1.23456789주 · 현재가 $100.50");
    await expectText(/환율 없음|1 USD = [\d,.]+원/);
    await shot("mc-holdings-base");
    await radio("표시 통화 원본 통화").click();
    await expectText(usd2(h.currentValueOriginal));
    const path1 = await page.evaluate(() => globalThis.__MC_MONEY_FORMAT_PATH ?? "unknown");
    await shot("mc-holdings-original");
    // 대체 경로(Intl 통화 형식이 없는 엔진)도 같은 표기인지: 강제로 켜고 다시 그린다.
    await page.evaluate(() => { globalThis.__MC_FORCE_MONEY_FALLBACK = true; });
    await radio("표시 통화 원화").click();
    await radio("표시 통화 원본 통화").click();
    await expectText(usd2(h.currentValueOriginal));
    await expectText("1.23456789주 · 현재가 $100.50");
    await page.evaluate(() => { globalThis.__MC_FORCE_MONEY_FALLBACK = false; });
    s.notes.push(`금액 표기 경로: 기본=${path1}, 강제 대체 경로에서도 같은 표기 확인`);
    await radio("표시 통화 원화").click();
    // 홈: 손익 3분할(합계)
    await openTab("홈");
    await expectText("주가 손익");
    await expectText("환율 손익");
    await expectText(krwSigned(summary.totalPricePnL));
    await expectText("알 수 없음"); // 수수료·기타 합계(결제액 모름)
    assert(summary.totalFeeOtherPnL === null, `수수료·기타 합계가 null 이 아님: ${summary.totalFeeOtherPnL}`);
    await shot("mc-home-breakdown");
  });

  await step("다중 통화: 환율이 없으면 '환율 없음'·'일부 자산 환율 없음'(요약 응답을 바꿔 확인)", async () => {
    const pattern = "**/api/mobile/portfolio-summary**";
    await page.route(pattern, async (route) => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders });
      const res = await route.fetch();
      const data = await res.json();
      for (const h of data.holdings ?? []) {
        if (h.currencyCode && h.currencyCode !== data.baseCurrency) Object.assign(h, { fxStatus: "unavailable", fxRate: null, valuationIncluded: false, currentValue: 0, pricePnL: null, fxPnL: null });
      }
      Object.assign(data, { valuationIncomplete: true, excludedHoldingCount: 1, totalPricePnL: null, totalFxPnL: null });
      return route.fulfill({ response: res, headers: { ...res.headers(), ...corsHeaders }, body: JSON.stringify(data) });
    });
    await page.reload({ waitUntil: "networkidle" });
    await openTab("자산");
    await expectText(MC.name);
    await expectText("일부 자산 환율 없음");
    await expectText("환율 없음", 30000, true);
    await expectText("주가 알 수 없음");
    await expectText("손익 알 수 없음"); // 수익률을 0% 로 그리지 않는다
    const rowText = await page.evaluate((name) => {
      const el = [...document.querySelectorAll("div")].filter((d) => d.offsetParent !== null && d.textContent.startsWith(name)).at(-1);
      return el ? el.textContent : "";
    }, MC.name);
    assert(!/[+-]?0\.00%/.test(rowText), `환율 없는 보유에 0.00% 가 보임: ${rowText.slice(0, 160)}`);
    await shot("mc-fx-unavailable");
    await page.unroute(pattern);
    await page.reload({ waitUntil: "networkidle" });
  });

  await step("다중 통화(4): 배당 세전/세후 — 세후만 적으면 세전은 비움, 같은 날 '새 기록으로 추가'(mode add + requestKey)", async (s) => {
    await openTab("배당");
    await expectText("예상 연 배당");
    await button("배당 수령 기록 추가").click();
    await expectText("이미 받은 배당을 기록합니다");
    await radio(new RegExp(MC.name)).click();
    await field("세후 배당금(USD)").waitFor({ state: "visible", timeout: 30000 });
    assert((await visible(page.getByText("분배금 자동 조회")).count()) === 0, "해외 종목에 국내 분배금 자동 조회가 보임");
    await field("세후 배당금(USD)").fill("3.21");
    const post1 = waitApi("/api/dividends", "POST");
    await button("기록 저장").click();
    const r1 = await post1;
    const b1 = JSON.parse(r1.request().postData() ?? "{}");
    s.notes.push(`1차 본문 ${JSON.stringify(b1)} → HTTP ${r1.status()}`);
    assert(r1.status() === 201, `배당 저장 ${r1.status()}`);
    assert(b1.currency === "USD" && b1.netAmount === "3.21" && b1.grossAmount === undefined && b1.mode === undefined, "세후만 적었는데 본문이 다름");
    await expectText(`${today} · $3.21`);
    await expectText(/세후 · (원화 약 [\d,]+원|원화 금액 알 수 없음)/);
    // 같은 날 한 번 더: '새 기록으로 추가'
    await radio("같은 날 기록이 이미 있음 새 기록으로 추가").click();
    await field("세전 배당금(USD)").fill("4");
    // 요청 키 규칙: 연결 실패 뒤 같은 입력으로 다시 보내면 같은 키, 입력을 고치면 새 키(고친 값이 재전송으로 묻히지 않게).
    const aborted = [];
    await page.route("**/api/dividends**", async (route) => {
      const req = route.request();
      if (req.method() === "POST" && aborted.length < 2) {
        aborted.push(JSON.parse(req.postData() ?? "{}"));
        return route.abort("connectionfailed");
      }
      return route.fallback();
    });
    await button("기록 저장").click();
    await expectText("서버에 연결하지 못했습니다");
    // 모드를 한 번 바꿨다 되돌려도 입력이 같으면 키는 그대로
    await radio("같은 날 기록이 이미 있음 덮어쓰기").click();
    await radio("같은 날 기록이 이미 있음 새 기록으로 추가").click();
    await button("기록 저장").click();
    for (let i = 0; i < 150 && aborted.length < 2; i++) await page.waitForTimeout(100);
    await expectText("서버에 연결하지 못했습니다");
    await button("기록 저장").waitFor({ state: "visible", timeout: 15000 });
    assert(aborted.length === 2 && aborted[0].requestKey && aborted[0].requestKey === aborted[1].requestKey, `같은 입력 재시도에서 키가 바뀜: ${JSON.stringify(aborted.map((a) => a.requestKey))}`);
    await field("세전 배당금(USD)").fill("4.5");
    const post2 = waitApi("/api/dividends", "POST");
    await button("기록 저장").click();
    const r2 = await post2;
    await page.unroute("**/api/dividends**");
    const b2 = JSON.parse(r2.request().postData() ?? "{}");
    assert(b2.requestKey && b2.requestKey !== aborted[0].requestKey, "입력을 고쳤는데 같은 requestKey 를 다시 씀");
    assert(b2.mode === "add" && /^[A-Za-z0-9._:-]{1,100}$/.test(b2.requestKey ?? "") && b2.grossAmount === "4.5" && b2.netAmount === undefined, "같은 날 추가 본문이 다름");
    await expectText(`${today} · $4.50`);
    await expectText(`${today} · $3.21`);
    const list = await apiDirect(`/api/dividends?accountId=${mcAccountId}`, { token, accountId: mcAccountId });
    const mine = list.data.filter((d) => d.date === today);
    assert(mine.length === 2, `같은 날 배당 ${mine.length}건(기대 2)`);
    const grossRow = mine.find((d) => d.basis === "gross");
    assert(grossRow && grossRow.gross_amount === "4.5" && grossRow.net_amount === null, `세전만 적은 행의 세후가 채워짐: ${JSON.stringify(grossRow)}`);
    await shot("mc-dividend-breakdown");
    await leaveRecordScreen();
  });

  await step("다중 통화: 서버 플래그가 꺼지면 외화 입력이 보이지 않음(요약 응답의 플래그만 바꿔 확인)", async () => {
    const pattern = "**/api/mobile/portfolio-summary**";
    await page.route(pattern, async (route) => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders });
      const res = await route.fetch();
      const data = await res.json();
      data.foreignWritesEnabled = false;
      return route.fulfill({ response: res, headers: { ...res.headers(), ...corsHeaders }, body: JSON.stringify(data) });
    });
    await page.reload({ waitUntil: "networkidle" });
    await openTab("자산");
    await expectText(MC.name);
    await button("매수 기록 추가").click();
    await expectText("이미 한 거래를 기록합니다");
    await radio(new RegExp(MC.name)).click();
    await expectText("해외 종목 입력이 아직 열리지 않았습니다");
    assert((await visible(page.getByLabel("단가(USD)", { exact: true })).count()) === 0, "플래그가 꺼졌는데 외화 단가 칸이 보임");
    assert((await visible(page.getByRole("button", { name: "기록 저장", exact: true })).count()) === 0, "플래그가 꺼졌는데 저장 버튼이 보임");
    await shot("mc-flag-off");
    await leaveRecordScreen();
    await page.unroute(pattern);
    // 다음 단계는 내 계좌에서
    await page.reload({ waitUntil: "networkidle" });
    await openTab("홈");
    await radio(/내 계좌/).click();
    await expectText("총 평가금액");
  });
}

await step("비밀번호 변경 후에도 로그인 상태 유지", async (s) => {
  await openTab("설정");
  await button("로그아웃", false).waitFor({ state: "visible", timeout: 30000 });
  await button("비밀번호 변경").click();
  await waitInputsReady(3); // 폼이 열리고 입력란이 활성화될 때까지 조건 대기
  await fillInputs([PASSWORD, NEW_PASSWORD, NEW_PASSWORD]);
  const before = (await storedSession())?.token;
  const change = waitApi("/api/auth/password", "POST");
  await visible(page.getByRole("button", { name: "비밀번호 변경", exact: true })).last().click();
  assert((await change).ok(), "비밀번호 변경 응답 실패");
  await expectText("비밀번호를 변경했습니다.");
  const after = (await storedSession())?.token;
  s.notes.push(after && after !== before ? "새 토큰으로 세션 교체됨" : "토큰이 교체되지 않음(서버가 새 토큰을 주지 않음)");
  const oldTokenCheck = await apiDirect("/api/accounts", { token: before });
  s.notes.push(`이전 토큰으로 /api/accounts → HTTP ${oldTokenCheck.status}`);
  await page.reload({ waitUntil: "networkidle" });
  await openTab("홈");
  await expectText("총 평가금액");
  await openTab("설정");
  await button("로그아웃", false).waitFor({ state: "visible", timeout: 30000 });
  token = after;
  await shot("password-changed");
});

await step("로그아웃", async () => {
  await openTab("설정");
  await button("로그아웃", false).click();
  await expectText("로그인하면 내 포트폴리오");
  assert((await storedSession()) === null, "로그아웃 후에도 세션이 남아 있음");
});

await step("새 비밀번호로 다시 로그인", async () => {
  await fillInputs([EMAIL, NEW_PASSWORD]);
  const login = waitApi("/api/mobile/auth/login", "POST");
  await button("로그인").click();
  assert((await login).status() === 200, "새 비밀번호 로그인 실패");
  await expectText("총 평가금액");
});

await step("계정 삭제", async () => {
  await openTab("설정");
  await visible(page.getByRole("link", { name: "계정 삭제", exact: true })).first().click();
  await expectText("계정을 삭제하면 저장된 모든 데이터가");
  await visible(page.locator("input")).first().waitFor();
  await page.waitForFunction(() => {
    const input = [...document.querySelectorAll("input")].find((el) => el.offsetParent !== null);
    return input && !input.disabled && !input.readOnly;
  });
  await fillInputs([NEW_PASSWORD]);
  const del = waitApi("/api/me", "DELETE");
  await button("계정 영구 삭제").click();
  assert((await del).ok(), "계정 삭제 응답 실패");
  await expectText("로그인하면 내 포트폴리오");
  const relogin = await apiDirect("/api/mobile/auth/login", { method: "POST", body: { email: EMAIL, password: NEW_PASSWORD } });
  assert(relogin.status === 401, `삭제한 계정으로 로그인 응답 ${relogin.status}`);
  await shot("account-deleted");
});

await browser.close();

writeFileSync(path.join(OUT, "results.json"), JSON.stringify({ email: EMAIL, results, apiLog }, null, 2));
const failed = results.filter((r) => r.status !== "통과");
console.log(`\n${results.length - failed.length}/${results.length} 단계 통과. 결과: ${path.join(OUT, "results.json")}`);
process.exit(failed.length ? 1 : 0);
