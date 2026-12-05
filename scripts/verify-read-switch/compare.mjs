// 동등성 비교(다중 통화 PR4) — 기준 코드 출력에 있는 키만 비교한다(새 코드가 더한 키는 추가로만 센다). 값은 출력하지 않는다.
// 리포트: 단일 계좌는 같아야 한다. 계좌가 여럿이면 새 코드는 계좌마다 보내고 제목 줄에 계좌 이름을 붙이며(첫 계좌 메시지를 이름 뺀 뒤 비교), 투자알림은 전체 합계라 다를 수 있다.
import { readFileSync } from "node:fs";
const [oldPath, newPath] = process.argv.slice(2);
const oldData = JSON.parse(readFileSync(oldPath, "utf8"));
const newData = JSON.parse(readFileSync(newPath, "utf8"));
const IGNORE = new Set(["asOf"]); // 호출 시각
const diffs = []; let leaves = 0; const added = new Set();
function cmp(a, b, path) {
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return diffs.push(`${path} (배열 길이)`);
    a.forEach((x, i) => cmp(x, b[i], `${path}[${i}]`));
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
const report = { singleSame: 0, multiRawSame: 0, multiLabelOnly: 0, other: 0, reminderDiffMulti: 0, reminderDiffSingle: 0 };
users.forEach((uid, ui) => {
  const o = oldData[uid], n = newData[uid];
  const accs = Object.keys(o.accounts);
  accs.forEach((aid, ai) => {
    for (const key of Object.keys(o.accounts[aid])) { calls++; cmp(o.accounts[aid][key], n.accounts[aid][key], `u${ui}.a${ai}.${key}`); }
  });
  calls++; cmp(o.pension, n.pension, `u${ui}.pension`);
  const multi = o.reports.accountCount > 1;
  for (const type of ["monthly", "weekly"]) {
    calls++;
    const oldMsg = o.reports.messages[type][0];
    const newMsgs = n.reports.messages[type];
    const first = newMsgs[0];
    if (newMsgs.length !== o.reports.accountCount) { report.other++; diffs.push(`u${ui}.reports.${type} (메시지 수 ${newMsgs.length}/${o.reports.accountCount})`); continue; }
    if (first === oldMsg) { multi ? report.multiRawSame++ : report.singleSame++; continue; }
    const stripped = first.split("\n").map((line, i) => (i === 1 ? line.replace(/ · .*$/, "") : line)).join("\n");
    if (multi && stripped === oldMsg) report.multiLabelOnly++;
    else { report.other++; diffs.push(`u${ui}.reports.${type} (텍스트)`); }
  }
  calls++;
  if (o.reports.messages.reminder[0] !== n.reports.messages.reminder[0]) multi ? report.reminderDiffMulti++ : (report.reminderDiffSingle++, diffs.push(`u${ui}.reports.reminder (텍스트)`));
  else if (multi) report.multiRawSame++;
});
console.log(JSON.stringify({ users: users.length, comparedCalls: calls, comparedLeafValues: leaves, diffCount: diffs.length, reports: report }, null, 1));
console.log("diffs:", diffs.slice(0, 40));
console.log("added fields:", [...added].slice(0, 80));
