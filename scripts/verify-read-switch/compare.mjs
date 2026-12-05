// 동등성 비교(다중 통화 PR4) — 기준 코드 출력에 있는 키만 비교한다(새 코드가 더한 키는 추가로만 센다). 값은 출력하지 않는다.
// 리포트: 모든 계좌의 계좌별 메시지는 같아야 하고, 계좌 하나인 사용자의 실제 메시지도 같아야 한다. 계좌가 여럿이면
// 허용 목록(ALLOWED_MULTI_ACCOUNT: 전체 합계 + 계좌별 구간)에 맞을 때만 차이를 허용한다. 차이가 있으면 종료 코드 1.
import { readFileSync } from "node:fs";
const [oldPath, newPath] = process.argv.slice(2);
const oldData = JSON.parse(readFileSync(oldPath, "utf8"));
const newData = JSON.parse(readFileSync(newPath, "utf8"));
const IGNORE = new Set(["asOf"]); // 호출 시각
const diffs = []; let leaves = 0; const added = new Set(); const orderOnly = [];
function cmp(a, b, path) {
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return diffs.push(`${path} (배열 길이)`);
    const before = diffs.length;
    const leavesBefore = leaves;
    a.forEach((x, i) => cmp(x, b[i], `${path}[${i}]`));
    if (diffs.length === before) return;
    // 같은 원소가 순서만 다른가(ORDER BY 동률 — 예: 같은 날 배당). 기존 키만 남겨 정렬해 비교한다.
    const pick = (x, y) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).filter((k) => !IGNORE.has(k)).map((k) => [k, y?.[k]])) : y);
    const sa = a.map((x) => JSON.stringify(pick(x, x))).sort();
    const sb = b.map((y) => JSON.stringify(pick(a[0], y))).sort();
    if (JSON.stringify(sa) === JSON.stringify(sb)) {
      diffs.length = before;
      leaves = leavesBefore + a.length;
      orderOnly.push(path);
    }
    return;
  }
  if (a && typeof a === "object") {
    if (!b || typeof b !== "object") return diffs.push(`${path} (형식)`);
    for (const k of Object.keys(a)) {
      if (IGNORE.has(k)) continue;
      if (!(k in b)) { diffs.push(`${path}.${k} (없음)`); continue; }
      cmp(a[k], b[k], `${path}.${k}`);
    }
    for (const k of Object.keys(b)) if (!(k in a)) added.add(`${path.replace(/\[\d+\]/g, "[]").replace(/^u\d+\.a\d+/, "계좌").replace(/^u\d+/, "사용자")}.${k}`);
    return;
  }
  leaves++;
  if (!Object.is(a, b)) diffs.push(`${path} (값)`);
}
const users = Object.keys(oldData);
let calls = 0;
const report = { perAccountSame: 0, singleSame: 0, multiAllowed: 0 };
// 계좌가 여럿인 사용자의 새 메시지에 허용하는 차이(의도된 변경): 전체 합계 줄과 계좌 수만큼의 계좌 구간
const ALLOWED_MULTI_ACCOUNT = {
  monthly: (text, count) => text.includes(`총 평가금액(계좌 ${count}개 합계)`) && (text.match(/^🏦 /gm) ?? []).length === count,
  weekly: (text, count) => text.includes(`총 평가금액(계좌 ${count}개 합계)`) && (text.match(/^🏦 /gm) ?? []).length === count,
  reminder: (text, count) => text.includes(`현재 총 평가금액(계좌 ${count}개 합계)`),
};
users.forEach((uid, ui) => {
  const o = oldData[uid], n = newData[uid];
  const accs = Object.keys(o.accounts);
  accs.forEach((aid, ai) => {
    for (const key of Object.keys(o.accounts[aid])) { calls++; cmp(o.accounts[aid][key], n.accounts[aid][key], `u${ui}.a${ai}.${key}`); }
  });
  calls++; cmp(o.pension, n.pension, `u${ui}.pension`);
  if (o.childHoldings) { calls++; cmp(o.childHoldings, n.childHoldings, `u${ui}.childHoldings`); }
  const multi = o.reports.accountCount > 1;
  for (const type of ["monthly", "weekly", "reminder"]) {
    // 1) 계좌마다 만든 메시지는 모든 사용자·모든 계좌에서 같아야 한다
    const oldEach = o.reports.perAccountMessages[type];
    const newEach = n.reports.perAccountMessages[type];
    calls++;
    if (oldEach.length !== newEach.length) diffs.push(`u${ui}.reports.${type}.perAccount (개수 ${newEach.length}/${oldEach.length})`);
    else oldEach.forEach((text, ai) => {
      if (text === newEach[ai]) report.perAccountSame++;
      else diffs.push(`u${ui}.reports.${type}.perAccount[${ai}] (텍스트)`);
    });
    // 2) 실제로 보내는 메시지: 종류마다 한 통
    calls++;
    const newMsgs = n.reports.messages[type];
    if (newMsgs.length !== 1) { diffs.push(`u${ui}.reports.${type} (메시지 수 ${newMsgs.length})`); continue; }
    if (!multi) {
      if (newMsgs[0] === o.reports.messages[type][0]) report.singleSame++;
      else diffs.push(`u${ui}.reports.${type} (텍스트)`);
      continue;
    }
    // 3) 계좌가 여럿: 허용된 차이만 — 전체 합계 줄 + 계좌별 구간(계좌 수만큼). 그 밖의 모양이면 diff
    const allowed = ALLOWED_MULTI_ACCOUNT[type](newMsgs[0], o.reports.accountCount);
    if (allowed) report.multiAllowed++;
    else diffs.push(`u${ui}.reports.${type} (계좌 여럿 — 허용 목록 밖 차이)`);
  }
});
console.log(JSON.stringify({ users: users.length, comparedCalls: calls, comparedLeafValues: leaves, diffCount: diffs.length, orderOnlyArrays: orderOnly.length, reports: report }, null, 1));
console.log("diffs:", diffs.slice(0, 40));
console.log("orderOnly(동률 정렬 순서만 다른 배열):", [...new Set(orderOnly.map((p) => p.replace(/^u\d+\.a\d+\./, "").replace(/^u\d+\./, "")))]);
if (process.env.DIFF_GROUPS) { const g = {}; for (const d of diffs) { const k = d.replace(/^u\d+\.a\d+\./, "").replace(/\[\d+\]/g, "[]").replace(/^u\d+\./, ""); g[k] = (g[k] ?? 0) + 1; } console.log(g); }
console.log("added fields:", [...added].slice(0, 80));
if (diffs.length > 0) {
  console.error(`기존 필드·리포트 차이 ${diffs.length}건 — 실패`);
  process.exit(1);
}
