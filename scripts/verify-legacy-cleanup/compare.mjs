// 두 JSON 을 엄격하게 비교한다(키·값·배열 순서까지). 다른 경로를 출력하고 차이가 있으면 종료 코드 1.
//   node compare.mjs <기준.json> <새.json> <이름>
import { readFileSync } from "node:fs";

const [basePath, headPath, name] = process.argv.slice(2);
const base = JSON.parse(readFileSync(basePath, "utf8"));
const head = JSON.parse(readFileSync(headPath, "utf8"));
const diffs = [];
let leaves = 0;
function cmp(a, b, path) {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return diffs.push(`${path} (배열 길이 ${a?.length} ≠ ${b?.length})`);
    return a.forEach((x, i) => cmp(x, b[i], `${path}[${i}]`));
  }
  if (a && typeof a === "object" && b && typeof b === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(k in a)) diffs.push(`${path}.${k} (새 쪽에만)`);
      else if (!(k in b)) diffs.push(`${path}.${k} (기준 쪽에만)`);
      else cmp(a[k], b[k], `${path}.${k}`);
    }
    return;
  }
  leaves++;
  if (!Object.is(a, b)) diffs.push(`${path} (${JSON.stringify(a)} ≠ ${JSON.stringify(b)})`);
}
cmp(base, head, name);
if (diffs.length) {
  console.error(`${name}: 차이 ${diffs.length}건 / 값 ${leaves}개`);
  for (const d of diffs.slice(0, 40)) console.error(`  ${d}`);
  process.exit(1);
}
console.log(`${name}: 차이 0건 / 값 ${leaves}개`);
