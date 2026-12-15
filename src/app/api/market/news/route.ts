import { NextResponse } from "next/server";

interface NewsItem {
  title: string;
  link: string;
  source: string;
  date: string;
}

// 시도당 제한 시간. 한 번 재시도하므로 가장 늦어도 두 배 안에 응답한다.
const RSS_TIMEOUT_MS = 3000;
const RSS_ATTEMPTS = 2;

// 검색어별 마지막 성공 결과. 서버 인스턴스의 메모리라 재시작·다른 인스턴스에는 없다.
// 검색어는 사용자 입력이라 개수를 제한한다(넘치면 가장 오래 갱신되지 않은 것부터 버린다).
const LAST_NEWS_MAX = 50;
const lastNews = new Map<string, NewsItem[]>();

/** ETF 관련 뉴스 조회 (Google News RSS) */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = searchParams.get("q") || "ETF";

  // 외부 RSS 실패는 이 API 의 오류로 돌려주지 않는다 — 200 으로 마지막 결과나 빈 목록을 준다.
  for (let attempt = 1; attempt <= RSS_ATTEMPTS; attempt++) {
    try {
      const news = await fetchGoogleNews(query);
      remember(query, news);
      return NextResponse.json({ news });
    } catch (err) {
      console.error(`[market/news] Google News RSS 조회 실패 (${attempt}/${RSS_ATTEMPTS})`, err);
    }
  }

  const previous = lastNews.get(query);
  if (previous) return NextResponse.json({ news: previous });
  return NextResponse.json({ news: [], error: "조회 실패" });
}

// 0건도 성공이므로 기록한다 — 그러지 않으면 이후 장애 때 더 오래된 기사가 되살아난다.
function remember(query: string, news: NewsItem[]) {
  lastNews.delete(query);
  lastNews.set(query, news);
  if (lastNews.size > LAST_NEWS_MAX) lastNews.delete(lastNews.keys().next().value!);
}

async function fetchGoogleNews(query: string): Promise<NewsItem[]> {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(
    query + " ETF"
  )}&hl=ko&gl=KR&ceid=KR:ko`;

  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; PensionManager/1.0)",
    },
    signal: AbortSignal.timeout(RSS_TIMEOUT_MS),
  });

  if (!res.ok) throw new Error(`Google News RSS 응답 ${res.status}`);

  const xml = await res.text();
  // 안내 HTML 이나 중간에 끊긴 본문을 '뉴스 0건' 성공으로 보지 않는다
  if (!/<rss[\s>]/.test(xml) || !/<\/rss\s*>/.test(xml)) {
    throw new Error("Google News RSS 형식이 아닌 응답");
  }
  const news: NewsItem[] = [];

  // RSS XML 파싱 (간단한 정규식)
  const itemPattern = /<item>([\s\S]*?)<\/item>/g;
  let itemMatch;

  while (
    (itemMatch = itemPattern.exec(xml)) !== null &&
    news.length < 8
  ) {
    const block = itemMatch[1];

    const title = extractTag(block, "title");
    const link = extractTag(block, "link");
    const pubDate = extractTag(block, "pubDate");
    const source = extractTag(block, "source");

    if (title && link) {
      news.push({
        title: cleanHTML(title),
        link,
        source: source || "",
        date: pubDate ? formatDate(pubDate) : "",
      });
    }
  }

  return news;
}

function extractTag(xml: string, tag: string): string {
  const match = xml.match(
    new RegExp(`<${tag}[^>]*><!\\[CDATA\\[([\\s\\S]*?)\\]\\]><\\/${tag}>`)
  );
  if (match) return match[1].trim();

  const match2 = xml.match(
    new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`)
  );
  return match2 ? match2[1].trim() : "";
}

function cleanHTML(text: string): string {
  return text
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function formatDate(pubDate: string): string {
  try {
    const d = new Date(pubDate);
    const month = d.getMonth() + 1;
    const day = d.getDate();
    const hours = d.getHours();
    const mins = String(d.getMinutes()).padStart(2, "0");
    return `${month}/${day} ${hours}:${mins}`;
  } catch {
    return pubDate;
  }
}
