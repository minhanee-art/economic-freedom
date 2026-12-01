// 앱 아이콘 후보 3안 + 피처 그래픽 + 비교 시트를 SVG/HTML 에서 Playwright 로 렌더링한다(재현용).
//
// 실행(저장소 루트에서):
//   PLAYWRIGHT_DIR=${TMPDIR:-/tmp}/pension-mobile-e2e-playwright \
//   OUT_DIR=/home/minhanee/projects/pension-manager/mobile/store-assets/2026-12-01 \
//   node mobile/design/app-icon/render.mjs
// Playwright 는 scripts/mobile-e2e/run.sh 와 같은 방식(PLAYWRIGHT_DIR 에 따로 설치)으로 쓴다. PNG 알파 채널 처리에 python3 + Pillow 가 필요하다.
//
// 앱에 적용(채택안 a-ledger 를 mobile/assets 에 쓰기):
//   APPLY=a-ledger 를 함께 주면 mobile/assets/ 의 icon.png·android-icon-*.png·splash-icon.png·favicon.png 를 덮어쓰고,
//   그 안의 원본 SVG 를 mobile/design/app-icon/svg/, 미리보기를 mobile/design/app-icon/preview/ 에 쓴다
//   (채택안만 저장소에 둔다. 후보 SVG·PNG 는 OUT_DIR/<안>/ 에만).
//
// 좌표계: 모든 그림은 Android 적응형 아이콘 레이어와 같은 108×108 단위로 그린다.
//   - 보이는 영역(런처가 마스크하기 전): 가운데 72×72 (18..90)
//   - 안전 영역: 가운데 지름 66 원 (반지름 33) — 그림은 모두 이 안에 둔다(스크립트가 검사).
//   - 스토어·iOS 용 정사각 아이콘 = 배경 + 그림을 보이는 영역(18..90)으로 잘라 1024 로 렌더링.
// 색은 mobile/src/styles/theme.ts 에서 읽는다.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR ?? here, "noop.js"));
const { chromium } = require("playwright");

const OUT = process.env.OUT_DIR ?? path.join(here, "out");
const SVG_DIR = path.join(here, "svg");
const APPLY = process.env.APPLY ?? "";
const ASSETS_DIR = path.join(here, "..", "..", "assets");
mkdirSync(OUT, { recursive: true });

const themeSource = readFileSync(path.join(here, "..", "..", "src", "styles", "theme.ts"), "utf8");
const color = (name) => {
  const m = themeSource.match(new RegExp(`\\b${name}:\\s*"(#[0-9a-fA-F]{6})"`));
  if (!m) throw new Error(`theme.ts 에서 ${name} 색을 찾지 못함`);
  return m[1];
};
const C = {
  brandDark: color("brandDark"),
  primary: color("primary"),
  primarySoft: color("primarySoft"),
  surface: color("surface"),
  canvas: color("canvas"),
  ink: color("ink"),
  inkMuted: color("inkMuted"),
  line: color("line"),
};
const FONT = `"Noto Sans CJK KR","Noto Sans KR","Pretendard","Apple SD Gothic Neo",sans-serif`;

// ── 후보 정의 ─────────────────────────────────────────────
// fg: 108 단위 SVG 조각. bounds: 안전 영역 검사용 점(그림의 바깥 모서리·끝점, 선 두께 포함).
const CANDIDATES = [
  {
    id: "a-ledger",
    name: "A안 · 장부",
    intent: "남색 바탕 위 흰 장부 한 장과 인디고 책갈피 — '내가 적는 기록장'이라는 앱의 성격을 그대로 보여 준다.",
    bg: C.brandDark,
    fg: `
      <rect x="37" y="30" width="34" height="48" fill="${C.surface}"/>
      <rect x="43" y="37" width="12" height="4.4" fill="${C.brandDark}"/>
      <rect x="43" y="50" width="22" height="3.4" fill="${C.brandDark}"/>
      <rect x="43" y="58.5" width="22" height="3.4" fill="${C.brandDark}"/>
      <rect x="43" y="67" width="14" height="3.4" fill="${C.brandDark}"/>
      <polygon points="59.5,30 66.5,30 66.5,46 63,42.5 59.5,46" fill="${C.primary}"/>`,
    mono: `
      <path fill-rule="evenodd" d="M37 30h34v48h-34z M43 37h12v4.4h-12z M43 50h22v3.4h-22z M43 58.5h22v3.4h-22z M43 67h14v3.4h-14z M60.5 31h5v13.2l-2.5 -2.5l-2.5 2.5z" fill="#000"/>`,
    bounds: [[37, 30], [71, 30], [37, 78], [71, 78]],
  },
  {
    id: "b-family-roof",
    name: "B안 · 한 지붕 가족",
    intent: "인디고 바탕에 지붕 하나와 세 사람(어른 둘·아이 하나) — 가족 계좌를 한곳에서 본다는 '가족'을 앞세운다.",
    bg: C.primary,
    fg: `
      <polyline points="29,51 54,29 79,51" fill="none" stroke="${C.surface}" stroke-width="6.5" stroke-linejoin="miter" stroke-linecap="butt"/>
      <circle cx="40" cy="58" r="4.6" fill="${C.surface}"/>
      <path d="M32.5 76 a7.5 7.5 0 0 1 15 0 z" fill="${C.surface}"/>
      <circle cx="68" cy="58" r="4.6" fill="${C.surface}"/>
      <path d="M60.5 76 a7.5 7.5 0 0 1 15 0 z" fill="${C.surface}"/>
      <circle cx="54" cy="64.5" r="3.2" fill="${C.surface}"/>
      <path d="M49.5 76 a4.5 4.5 0 0 1 9 0 z" fill="${C.surface}"/>`,
    mono: null, // fg 를 검정으로 바꿔 쓴다
    bounds: [[27, 51], [81, 51], [54, 24], [32.5, 76], [75.5, 76]],
  },
  {
    id: "c-twelve-months",
    name: "C안 · 열두 달 표",
    intent: "흰 바탕에 남색 머리띠와 4×3 칸(열두 달) — 앱 화면의 '남색 머리띠·흰 면·각진 표' 인상을 그대로 옮겨 월별 현금흐름 기록을 나타낸다.",
    bg: C.surface,
    fg: `
      <rect x="32" y="31" width="44" height="8" fill="${C.brandDark}"/>
      ${[0, 1, 2]
        .flatMap((r) => [0, 1, 2, 3].map((c) => `<rect x="${32 + c * 12}" y="${43 + r * 12}" width="8" height="8" fill="${C.primary}"/>`))
        .join("\n      ")}`,
    mono: null,
    bounds: [[32, 31], [76, 31], [32, 75], [76, 75]],
  },
];

for (const c of CANDIDATES) {
  for (const [x, y] of c.bounds) {
    const d = Math.hypot(x - 54, y - 54);
    if (d > 33) throw new Error(`${c.id}: (${x},${y}) 가 안전 영역 밖 (중심에서 ${d.toFixed(1)} > 33)`);
  }
}

// ── SVG 생성 ─────────────────────────────────────────────
const svgFull = (c) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72" width="1024" height="1024"><rect x="0" y="0" width="108" height="108" fill="${c.bg}"/>${c.fg}</svg>`;
const svgFg = (c) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="1024" height="1024">${c.fg}</svg>`;
const svgBg = (c) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="1024" height="1024"><rect width="108" height="108" fill="${c.bg}"/></svg>`;
const svgMono = (c) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="1024" height="1024">${
    c.mono ?? c.fg.replace(/fill="#[0-9a-fA-F]{6}"/g, 'fill="#000"').replace(/stroke="#[0-9a-fA-F]{6}"/g, 'stroke="#000"')
  }</svg>`;
// 가이드: 전체 레이어 + 보이는 영역(72) + 안전 영역(지름 66)
const svgGuide = (c) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="100%" height="100%"><rect width="108" height="108" fill="${c.bg}"/>${c.fg}
   <rect x="18" y="18" width="72" height="72" fill="none" stroke="#ff2d55" stroke-width="0.5" stroke-dasharray="2 1.5"/>
   <circle cx="54" cy="54" r="33" fill="none" stroke="#00c2a8" stroke-width="0.5" stroke-dasharray="2 1.5"/></svg>`;

const browser = await chromium.launch();
const ctx = await browser.newContext({ deviceScaleFactor: 1, locale: "ko-KR" });
const page = await ctx.newPage();

function pngSize(file) {
  const b = readFileSync(file);
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}
async function shoot(html, w, h, file, { transparent = false } = {}) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(
    `<!doctype html><html lang="ko"><meta charset="utf-8"><style>html,body{margin:0;width:${w}px;height:${h}px;overflow:hidden;background:${transparent ? "transparent" : "#fff"}}svg{display:block}</style>${html}</html>`,
    { waitUntil: "load" },
  );
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: file, omitBackground: transparent, clip: { x: 0, y: 0, width: w, height: h } });
  const s = pngSize(file);
  if (s.width !== w || s.height !== h) throw new Error(`${file} 크기 ${s.width}×${s.height} ≠ ${w}×${h}`);
  return file;
}
const sized = (svg, n) => svg.replace('width="1024" height="1024"', `width="${n}" height="${n}"`);
const dataUrl = (file) => `data:image/png;base64,${readFileSync(file).toString("base64")}`;

const files = {};
for (const c of CANDIDATES) {
  const dir = path.join(OUT, c.id);
  mkdirSync(dir, { recursive: true });
  const svgDirs = [path.join(dir, "svg"), ...(c.id === APPLY ? [SVG_DIR] : [])];
  for (const d of svgDirs) {
    mkdirSync(d, { recursive: true });
    writeFileSync(path.join(d, `${c.id}-icon.svg`), svgFull(c));
    writeFileSync(path.join(d, `${c.id}-adaptive-foreground.svg`), svgFg(c));
    writeFileSync(path.join(d, `${c.id}-adaptive-background.svg`), svgBg(c));
    writeFileSync(path.join(d, `${c.id}-adaptive-monochrome.svg`), svgMono(c));
  }
  const f = {
    icon1024: await shoot(svgFull(c), 1024, 1024, path.join(dir, "icon-1024.png"), { transparent: true }),
    icon512: await shoot(sized(svgFull(c), 512), 512, 512, path.join(dir, "icon-512-store.png"), { transparent: true }),
    icon48: await shoot(sized(svgFull(c), 48), 48, 48, path.join(dir, "icon-48.png"), { transparent: true }),
    fg: await shoot(svgFg(c), 1024, 1024, path.join(dir, "adaptive-foreground-1024.png"), { transparent: true }),
    bg: await shoot(svgBg(c), 1024, 1024, path.join(dir, "adaptive-background-1024.png")),
    mono: await shoot(svgMono(c), 1024, 1024, path.join(dir, "adaptive-monochrome-1024.png"), { transparent: true }),
  };
  // Play 스토어 아이콘은 32비트(RGBA) PNG. Chromium 은 불투명 화면을 RGB 로 저장하므로 PIL 로 알파 채널(완전 불투명)을 붙인다.
  for (const file of [f.icon1024, f.icon512, f.icon48]) {
    execFileSync("python3", ["-I", "-c", "import sys;from PIL import Image;p=sys.argv[1];Image.open(p).convert('RGBA').save(p)", file]);
  }
  files[c.id] = f;
  console.log(`✔ ${c.id} 아이콘`);
}

// ── 적응형 마스크 미리보기 ─────────────────────────────────
// 런처 마스크: 보이는 영역(가운데 72/108)을 원형·둥근 사각형으로 자른다. 배경 레이어 + 전경 레이어 PNG 를 겹쳐 실제 파일로 확인.
const masked = (c, f, px, radius) => {
  const layer = (px * 108) / 72;
  const off = -(layer - px) / 2;
  return `<div style="width:${px}px;height:${px}px;border-radius:${radius};overflow:hidden;position:relative;flex:none">
    <img src="${dataUrl(f.bg)}" style="position:absolute;left:${off}px;top:${off}px;width:${layer}px;height:${layer}px">
    <img src="${dataUrl(f.fg)}" style="position:absolute;left:${off}px;top:${off}px;width:${layer}px;height:${layer}px"></div>`;
};
const css = `body{font-family:${FONT};color:${C.ink};background:${C.canvas}}
  .lbl{font-size:15px;color:${C.inkMuted};margin-top:10px;text-align:center;line-height:1.4}
  .cell{display:flex;flex-direction:column;align-items:center}`;
for (const c of CANDIDATES) {
  const f = files[c.id];
  const html = `<style>${css}</style>
  <div style="padding:32px 40px;box-sizing:border-box;height:100%">
    <div style="font-size:26px;font-weight:700">${c.name} — 적응형 아이콘 미리보기</div>
    <div style="font-size:15px;color:${C.inkMuted};margin-top:6px">${c.intent}</div>
    <div style="display:flex;gap:36px;align-items:flex-end;margin-top:28px">
      <div class="cell"><div style="width:260px;height:260px">${svgGuide(c)}</div><div class="lbl">전체 레이어 108dp<br>빨강 점선: 보이는 영역 72dp · 초록 점선: 안전 영역 66dp</div></div>
      <div class="cell"><img src="${dataUrl(f.icon512)}" width="220" height="220"><div class="lbl">스토어 512 (정사각, 마스크 없음)</div></div>
      <div class="cell">${masked(c, f, 220, "50%")}<div class="lbl">원형 마스크</div></div>
      <div class="cell">${masked(c, f, 220, "24%")}<div class="lbl">둥근 사각형 마스크</div></div>
      <div class="cell">
        <div style="display:flex;gap:14px;align-items:center;background:${C.ink};padding:16px;border-radius:12px">
          ${masked(c, f, 48, "50%")}${masked(c, f, 48, "24%")}${masked(c, f, 72, "50%")}
        </div>
        <div style="display:flex;gap:14px;align-items:center;background:${C.surface};padding:16px;border-radius:12px;margin-top:10px;border:1px solid ${C.line}">
          ${masked(c, f, 48, "50%")}${masked(c, f, 48, "24%")}${masked(c, f, 72, "50%")}
        </div>
        <div class="lbl">48px(원·사각) · 72px<br>어두운/밝은 배경화면</div></div>
    </div>
  </div>`;
  const file = await shoot(html, 1560, 470, path.join(OUT, c.id, "adaptive-preview.png"));
  files[c.id].preview = file;
  console.log(`✔ ${c.id} 미리보기`);
}

// ── 피처 그래픽 1024×500 (후보별) ────────────────────────────
// 문구: 앱 이름 + docs/store/screenshots.md 1번 캡션 톤의 한 줄. 금지 표현(수익·보장·추천·권유·명령형) 없음.
const TITLE = "가족연금계획";
const TAGLINE = "내가 입력한 연금·배당 자산을 한눈에";
const SUB = "직접 적은 숫자로 계산해 보는 기록장";
for (const c of CANDIDATES) {
  const f = files[c.id];
  const html = `<style>body{font-family:${FONT};background:${C.brandDark};color:${C.surface}}</style>
  <div id="fg" style="position:relative;width:1024px;height:500px;overflow:hidden">
    <div style="position:absolute;right:0;top:0;bottom:0;width:300px;opacity:.07;background:repeating-linear-gradient(${C.surface} 0 2px,transparent 2px 46px)"></div>
    <div style="position:absolute;left:88px;top:140px;width:220px;height:220px;border-radius:50px;overflow:hidden;box-shadow:0 0 0 2px rgba(255,255,255,.12)">
      <img src="${dataUrl(f.icon512)}" width="220" height="220" style="display:block"></div>
    <div id="txt" style="position:absolute;left:356px;top:0;bottom:0;right:64px;display:flex;flex-direction:column;justify-content:center">
      <div style="width:56px;height:6px;background:${C.primary};margin-bottom:26px"></div>
      <div id="t1" style="font-size:78px;font-weight:700;letter-spacing:-2px;line-height:1.1;white-space:nowrap">${TITLE}</div>
      <div id="t2" style="font-size:34px;font-weight:700;letter-spacing:-0.5px;margin-top:22px;white-space:nowrap">${TAGLINE}</div>
      <div id="t3" style="font-size:24px;font-weight:400;margin-top:12px;opacity:.72;white-space:nowrap">${SUB}</div>
    </div>
  </div>`;
  await page.setViewportSize({ width: 1024, height: 500 });
  await page.setContent(`<!doctype html><html lang="ko"><meta charset="utf-8"><style>html,body{margin:0;overflow:hidden}</style>${html}</html>`);
  await page.evaluate(() => document.fonts.ready);
  // 글자가 텍스트 영역 밖으로 넘치지 않았는지 검사
  const overflow = await page.evaluate(() => {
    const box = document.getElementById("txt").getBoundingClientRect();
    return ["t1", "t2", "t3"]
      .map((id) => {
        const r = document.getElementById(id);
        const range = document.createRange();
        range.selectNodeContents(r);
        const b = range.getBoundingClientRect();
        return b.right > box.right || b.left < box.left || b.top < 0 || b.bottom > 500 ? `${id}:${Math.round(b.right)}>${Math.round(box.right)}` : null;
      })
      .filter(Boolean);
  });
  if (overflow.length) throw new Error(`${c.id} 피처 그래픽 글자 넘침 ${overflow.join(",")}`);
  const file = path.join(OUT, c.id, "feature-graphic-1024x500.png");
  await page.screenshot({ path: file, clip: { x: 0, y: 0, width: 1024, height: 500 } });
  const s = pngSize(file);
  if (s.width !== 1024 || s.height !== 500) throw new Error(`${file} 크기 ${s.width}×${s.height}`);
  files[c.id].feature = file;
  console.log(`✔ ${c.id} 피처 그래픽`);
}

// ── 비교 시트 ───────────────────────────────────────────
const rows = CANDIDATES.map((c) => {
  const f = files[c.id];
  return `<div style="display:flex;gap:32px;align-items:center;padding:28px 0;border-top:1px solid ${C.line}">
    <div style="width:250px;flex:none"><div style="font-size:24px;font-weight:700">${c.name}</div><div style="font-size:14px;color:${C.inkMuted};margin-top:8px;line-height:1.5">${c.intent}</div></div>
    <div class="cell"><img src="${dataUrl(f.icon512)}" width="200" height="200"><div class="lbl">512 (200으로 축소 표시)</div></div>
    <div class="cell"><div style="display:flex;gap:12px"><div style="background:${C.surface};padding:12px;border:1px solid ${C.line}"><img src="${dataUrl(f.icon48)}" width="48" height="48" style="display:block"></div><div style="background:${C.ink};padding:12px"><img src="${dataUrl(f.icon48)}" width="48" height="48" style="display:block"></div></div><div class="lbl">48px 원본 크기</div></div>
    <div class="cell">${masked(c, f, 140, "50%")}<div class="lbl">원형 마스크</div></div>
    <div class="cell"><img src="${dataUrl(f.feature)}" width="512" height="250" style="display:block"><div class="lbl">피처 그래픽 1024×500 (절반 크기)</div></div>
  </div>`;
}).join("");
const sheet = `<style>${css}</style><div style="padding:36px 48px">
  <div style="font-size:30px;font-weight:700">가족연금계획 · 앱 아이콘 후보 비교 (2026-12-01)</div>
  <div style="font-size:15px;color:${C.inkMuted};margin:8px 0 12px">색: theme.ts brandDark ${C.brandDark} · primary ${C.primary} · surface ${C.surface}. 그림은 모두 적응형 안전 영역(66dp) 안.</div>
  ${rows}</div>`;
await shoot(sheet, 1560, 1110, path.join(OUT, "comparison-sheet.png"));
console.log("✔ 비교 시트");

// ── 채택안을 앱 에셋으로 적용 ─────────────────────────────
// Expo SDK 57 문서 기준: icon 1024 정사각·투명 픽셀 없음(iOS), 적응형 전경·배경은 같은 크기(512 이상) — 1024 로 쓴다,
// 스플래시 이미지는 1024 PNG·투명 배경(expo-splash-screen 플러그인의 image). 스플래시는 전경 레이어와 같은 그림(안전 영역 여백 포함)이라
// Android 12+ 스플래시 아이콘 원형 마스크에서도 잘리지 않는다. 파비콘은 48.
const toMode = (file, mode) =>
  execFileSync("python3", ["-I", "-c", "import sys;from PIL import Image;p,m=sys.argv[1:];Image.open(p).convert(m).save(p)", file, mode]);
if (APPLY) {
  const c = CANDIDATES.find((x) => x.id === APPLY);
  if (!c) throw new Error(`APPLY=${APPLY} 후보 없음`);
  const a = (n) => path.join(ASSETS_DIR, n);
  await shoot(svgFull(c), 1024, 1024, a("icon.png"));
  toMode(a("icon.png"), "RGB"); // iOS: 투명 픽셀 없이
  await shoot(svgFg(c), 1024, 1024, a("android-icon-foreground.png"), { transparent: true });
  await shoot(svgBg(c), 1024, 1024, a("android-icon-background.png"), { transparent: true });
  toMode(a("android-icon-background.png"), "RGBA");
  await shoot(svgMono(c), 1024, 1024, a("android-icon-monochrome.png"), { transparent: true });
  await shoot(svgFg(c), 1024, 1024, a("splash-icon.png"), { transparent: true });
  await shoot(sized(svgFull(c), 48), 48, 48, a("favicon.png"), { transparent: true });
  toMode(a("favicon.png"), "RGBA");
  // 확인용 미리보기(저장소 밖 OUT_DIR): 모노크롬(테마 아이콘처럼 색을 입힌 원형), 스플래시(배경색 위), 파비콘
  const img = (f) => dataUrl(a(f));
  const html = `<style>body{font-family:${FONT};background:${C.canvas};color:${C.ink}}.lbl{font-size:14px;color:${C.inkMuted};margin-top:8px;text-align:center}</style>
  <div style="display:flex;gap:40px;padding:32px;align-items:flex-end">
    <div><div style="width:240px;height:240px;border-radius:50%;overflow:hidden;background:#dfe3f5;position:relative">
      <div style="position:absolute;left:-60px;top:-60px;width:360px;height:360px;background:${C.brandDark};-webkit-mask:url(${img("android-icon-monochrome.png")}) center/360px 360px no-repeat"></div></div>
      <div class="lbl">모노크롬(테마 아이콘, 원형)</div></div>
    <div><div style="width:240px;height:240px;background:#eee;background-image:repeating-conic-gradient(#ccc 0 25%,#fff 0 50%);background-size:24px 24px"><img src="${img("android-icon-monochrome.png")}" width="240" height="240"></div><div class="lbl">모노크롬 원본(투명 바탕)</div></div>
    <div><div style="width:240px;height:427px;background:${c.bg};display:flex;align-items:center;justify-content:center"><img src="${img("splash-icon.png")}" width="${(200 * 240) / 411}"></div><div class="lbl">스플래시(폰 411dp 폭, imageWidth 200)</div></div>
    <div><div style="display:flex;gap:12px;align-items:center;padding:12px;background:#fff;border:1px solid ${C.line}"><img src="${img("favicon.png")}" width="48" height="48"><img src="${img("favicon.png")}" width="16" height="16"></div><div class="lbl">파비콘 48 · 16</div></div>
  </div>`;
  await shoot(html, 1100, 520, path.join(OUT, c.id, "applied-assets-preview.png"));
  // PR·문서에서 볼 수 있게 채택안 미리보기를 저장소(mobile/design/app-icon/preview/)에도 둔다.
  const PREVIEW_DIR = path.join(here, "preview");
  mkdirSync(PREVIEW_DIR, { recursive: true });
  copyFileSync(path.join(OUT, c.id, "adaptive-preview.png"), path.join(PREVIEW_DIR, `${c.id}-adaptive-preview.png`));
  copyFileSync(path.join(OUT, c.id, "applied-assets-preview.png"), path.join(PREVIEW_DIR, `${c.id}-applied-assets-preview.png`));
  copyFileSync(path.join(OUT, c.id, "feature-graphic-1024x500.png"), path.join(PREVIEW_DIR, `${c.id}-feature-graphic-1024x500.png`));
  console.log(`✔ ${c.id} 를 ${ASSETS_DIR} 에 적용`);
}

await browser.close();
writeFileSync(
  path.join(OUT, "README.txt"),
  `가족연금계획 앱 아이콘 후보 (2026-12-01)\n생성: node mobile/design/app-icon/render.mjs (worktree feat/app-icon)\n\n` +
    CANDIDATES.map((c) => `${c.name} (${c.id}/)\n  ${c.intent}`).join("\n\n") +
    `\n\n각 폴더: icon-1024.png(원본), icon-512-store.png(Play 512), icon-48.png, adaptive-foreground/background/monochrome-1024.png(적용 시 후보), adaptive-preview.png, feature-graphic-1024x500.png\n`,
);
console.log(`완료: ${OUT}`);
