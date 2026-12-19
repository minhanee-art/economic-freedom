// 로그인은 10분에 몇 번만 허용된다 — 한 번 로그인해 쿠키를 state.json 에 두고 다른 스크립트가 재사용한다.
import { createRequire } from "node:module";
const require = createRequire(`${process.env.PLAYWRIGHT_DIR ?? "/tmp/pension-mobile-e2e-playwright"}/noop.js`);
const { chromium } = require("playwright");
const b = await chromium.launch(); const ctx = await b.newContext(); const page = await ctx.newPage();
for (let i = 0; i < 12; i++) {
  const res = await ctx.request.post("http://127.0.0.1:3461/api/auth/login", { data: { email: "user@example.com", password: "Sample-pass-1234" } });
  if (res.ok()) { await ctx.storageState({ path: "state.json" }); console.log("로그인 저장", i); break; }
  await page.waitForTimeout(60000);
}
await b.close();
