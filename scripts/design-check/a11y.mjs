// 렌더된 화면에서 글자 대비·컨트롤 테두리 대비·라벨 없는 컨트롤·제목 순서를 잰다.
import { createRequire } from "node:module";
const require = createRequire(`${process.env.PLAYWRIGHT_DIR ?? "/tmp/pension-mobile-e2e-playwright"}/noop.js`);
const { chromium } = require("playwright");
const b = await chromium.launch();
for (const scheme of ["light", "dark"]) {
  const ctx = await b.newContext({ storageState: "state.json", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  for (const p of ["", "/pnl", "/dividend", "/retirement", "/settings", "/buy", "/history", "/market", "/compare", "/children"]) {
    await page.goto(`http://127.0.0.1:3461/dashboard${p}`, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle").catch(() => {});
    if (scheme === "dark") await page.evaluate(() => document.documentElement.classList.add("dark"));
    await page.waitForTimeout(1500);
    const r = await page.evaluate(() => {
      const cv = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const rgb = (c) => { cv.clearRect(0, 0, 1, 1); cv.fillStyle = c; cv.fillRect(0, 0, 1, 1); const d = cv.getImageData(0, 0, 1, 1).data; return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 }; };
      const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const cr = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const bgOf = (el) => { let acc = null; for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.a > 0) { if (!acc) acc = { ...c }; else { acc = { r: acc.r * acc.a + c.r * (1 - acc.a), g: acc.g * acc.a + c.g * (1 - acc.a), b: acc.b * acc.a + c.b * (1 - acc.a), a: acc.a + c.a * (1 - acc.a) }; } if (acc.a >= 0.99) return acc; } } const base = rgb(getComputedStyle(document.body).backgroundColor); return acc ? { r: acc.r * acc.a + base.r * (1 - acc.a), g: acc.g * acc.a + base.g * (1 - acc.a), b: acc.b * acc.a + base.b * (1 - acc.a) } : base; };
      const low = new Map();
      const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (tw.nextNode()) {
        const t = tw.currentNode.textContent.trim(); const el = tw.currentNode.parentElement; if (!t || !el) continue;
        const rect = el.getBoundingClientRect(); const cs = getComputedStyle(el);
        if (!rect.width || cs.visibility === "hidden" || el.closest("[hidden],.sr-only,svg,[data-heat-tile],nextjs-portal,option")) continue;
        const fg = rgb(cs.color); const ratio = cr(fg, bgOf(el)); const size = parseFloat(cs.fontSize); const big = size >= 24 || (size >= 18.66 && +cs.fontWeight >= 700);
        if (ratio < (big ? 3 : 4.5)) low.set(`${ratio.toFixed(2)} ${size}px "${t.slice(0, 14)}"${el.closest(":disabled") ? " (비활성)" : ""}`, 1);
      }
      const edges = new Map();
      for (const el of document.querySelectorAll("#main-content :is(input,select,textarea,button)")) {
        const rect = el.getBoundingClientRect(); if (!rect.width || el.type === "checkbox" || el.type === "radio" || el.matches("[data-heat-tile],:disabled")) continue;
        const cs = getComputedStyle(el); const own = rgb(cs.backgroundColor); const outer = bgOf(el.parentElement);
        const border = parseFloat(cs.borderTopWidth) > 0 ? rgb(cs.borderTopColor) : null;
        const fillC = own.a > 0.5 ? cr(own, outer) : 1; const borderC = border && border.a > 0.3 ? cr(border, outer) : 1;
        if (Math.max(fillC, borderC) < 3 && cs.borderTopStyle !== "none" && parseFloat(cs.borderTopWidth) > 0) edges.set(`${Math.max(fillC, borderC).toFixed(2)} ${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || el.placeholder || "").trim().slice(0, 12)}"`, 1);
      }
      const unnamed = [...document.querySelectorAll("button,a,input:not([type=hidden]),select,textarea")].filter((el) => el.getBoundingClientRect().width && !(el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.textContent.trim() || el.labels?.length || el.title)).map((el) => el.outerHTML.slice(0, 70));
      const hs = [...document.querySelectorAll("h1,h2,h3,h4")].filter((h) => h.getBoundingClientRect().width).map((h) => +h.tagName[1]); let skip = 0; for (let i = 1; i < hs.length; i++) if (hs[i] - hs[i - 1] > 1) skip++;
      return { low: [...low.keys()].slice(0, 10), lowN: low.size, edges: [...edges.keys()].slice(0, 8), edgeN: edges.size, unnamed: unnamed.slice(0, 5), h1: hs.filter((x) => x === 1).length, skip };
    });
    console.log(`[${scheme}] ${p || "/"}: 낮은 대비 글자 ${r.lowN}, 경계 3:1 미만 컨트롤 ${r.edgeN}, 이름 없는 컨트롤 ${r.unnamed.length}, h1 ${r.h1}개, 제목 건너뜀 ${r.skip}`);
    for (const x of r.low) console.log("    글자", x); for (const x of r.edges) console.log("    경계", x); for (const x of r.unnamed) console.log("    이름없음", x);
  }
  await ctx.close();
}
await b.close();
