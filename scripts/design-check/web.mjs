// 웹 대시보드 화면을 폭별로 찍고, 가로 넘침·작은 터치 대상·작은 글자를 잰다.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
const require = createRequire(`${process.env.PLAYWRIGHT_DIR ?? "/tmp/pension-mobile-e2e-playwright"}/noop.js`);
const { chromium } = require("playwright");
const BASE = "http://127.0.0.1:3461";
const OUT = process.argv[2] ?? "before";
const widths = (process.argv[3] ?? "320,390,768,1440").split(",").map(Number);
const pages = (process.argv[4] ?? "dashboard,buy,pnl,dividend,retirement,settings,history,market,compare,children").split(",");
const scheme = process.argv[5] ?? "light";
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const report = [];
for (const w of widths) {
  const ctx = await browser.newContext({ storageState: "state.json", viewport: { width: w, height: w < 768 ? 844 : 900 }, deviceScaleFactor: w < 768 ? 2 : 1, hasTouch: w < 768, isMobile: w < 768, colorScheme: scheme });
  const page = await ctx.newPage();
  for (const p of pages) {
    const url = p === "dashboard" ? `${BASE}/dashboard` : p === "login" ? `${BASE}/login` : `${BASE}/dashboard/${p}`;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
    await page.waitForLoadState("networkidle", { timeout: 30000 }).catch(() => {});
    if (scheme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.waitForTimeout(1200);
    const m = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const overflow = document.documentElement.scrollWidth - vw;
      const small = [], tiny = [];
      for (const el of document.querySelectorAll('a,button,select,input,[role=button],[role=tab],summary')) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.display === "inline") continue;
        if (el.matches("[data-heat-tile]") || el.type === "checkbox" || el.type === "radio" || el.type === "hidden") continue;
        if (r.height < 43.5 || r.width < 43.5) small.push(`${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 18)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const seen = new Set();
      while (w.nextNode()) {
        const t = w.currentNode.textContent.trim(); if (!t) continue;
        const el = w.currentNode.parentElement; const r = el.getBoundingClientRect(); if (!r.width) continue;
        const fs = parseFloat(getComputedStyle(el).fontSize);
        if (fs < 12 && !seen.has(t)) { seen.add(t); tiny.push(`${fs}px "${t.slice(0, 16)}"`); }
      }
      return { overflow, small: small.slice(0, 12), smallCount: small.length, tiny: tiny.slice(0, 8), height: document.documentElement.scrollHeight };
    });
    report.push({ w, p, ...m });
    await page.screenshot({ path: `${OUT}/${p}-${w}.png`, fullPage: true });
  }
  await ctx.close();
}
await browser.close();
writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 1));
for (const r of report) console.log(`${r.p}@${r.w}: 넘침 ${r.overflow}px, 높이 ${r.height}, 작은대상 ${r.smallCount}, 작은글자 ${r.tiny.length}${r.smallCount ? "\n   " + r.small.join(" | ") : ""}${r.tiny.length ? "\n   " + r.tiny.join(" | ") : ""}`);
