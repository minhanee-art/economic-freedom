// 동등성 비교(다중 통화 PR4) — 기준 코드 출력에 있는 키만 비교한다(새 코드가 더한 키는 추가로만 센다). 값은 출력하지 않는다.
// 리포트: 새 코드는 종류마다 한 통. 계좌가 하나인 사용자는 문구가 같아야 하고, 여럿이면 전체 합계 + 계좌별 구간이라 다를 수 있다(multiCombined).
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
const report = { singleSame: 0, multiSame: 0, multiCombined: 0, other: 0 };
users.forEach((uid, ui) => {
  const o = oldData[uid], n = newData[uid];
  const accs = Object.keys(o.accounts);
  accs.forEach((aid, ai) => {
    for (const key of Object.keys(o.accounts[aid])) { calls++; cmp(o.accounts[aid][key], n.accounts[aid][key], `u${ui}.a${ai}.${key}`); }
  });
  calls++; cmp(o.pension, n.pension, `u${ui}.pension`);
  const multi = o.reports.accountCount > 1;
  for (const type of ["monthly", "weekly", "reminder"]) {
    calls++;
    const newMsgs = n.reports.messages[type];
    if (newMsgs.length !== 1) { report.other++; diffs.push(`u${ui}.reports.${type} (메시지 수 ${newMsgs.length})`); continue; }
    if (newMsgs[0] === o.reports.messages[type][0]) {
      if (multi) report.multiSame++;
      else report.singleSame++;
    } else if (multi) {
      report.multiCombined++; // 계좌 여럿: 전체 합계 + 계좌별 구간(설계상 다름)
    } else {
      report.other++;
      diffs.push(`u${ui}.reports.${type} (텍스트)`);
    }
  }
});
console.log(JSON.stringify({ users: users.length, comparedCalls: calls, comparedLeafValues: leaves, diffCount: diffs.length, orderOnlyArrays: orderOnly.length, reports: report }, null, 1));
console.log("diffs:", diffs.slice(0, 40));
console.log("orderOnly(동률 정렬 순서만 다른 배열):", [...new Set(orderOnly.map((p) => p.replace(/^u\d+\.a\d+\./, "").replace(/^u\d+\./, "")))]);
if (process.env.DIFF_GROUPS) { const g = {}; for (const d of diffs) { const k = d.replace(/^u\d+\.a\d+\./, "").replace(/\[\d+\]/g, "[]").replace(/^u\d+\./, ""); g[k] = (g[k] ?? 0) + 1; } console.log(g); }
console.log("added fields:", [...added].slice(0, 80));
