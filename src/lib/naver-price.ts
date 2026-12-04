// 네이버 국내 종목 현재가 한 건 조회 — /api/prices 와 /api/market/search-stocks 가 함께 쓴다.
// 국내 경로만 본다(통화를 돌려주지 않는다). 조회하지 못하면 null.
export async function fetchSinglePrice(code: string): Promise<number | null> {
  // 방법 1: 네이버 금융 polling API (JSON)
  try {
    const url = `https://polling.finance.naver.com/api/realtime/domestic/stock/${code}`;
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      },
      signal: AbortSignal.timeout(5000),
    });

    if (res.ok) {
      const data = await res.json();
      const raw = data?.datas?.[0]?.closePriceRaw ?? data?.datas?.[0]?.closePrice;
      if (raw) return Number(String(raw).replace(/,/g, ""));
    }
  } catch {
    // 방법 1 실패 → 방법 2로
  }

  // 방법 2: 네이버 금융 시세 조회 API
  try {
    const url = `https://m.stock.naver.com/api/stock/${code}/basic`;
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)",
      },
      signal: AbortSignal.timeout(5000),
    });

    if (res.ok) {
      const data = await res.json();
      const price =
        data?.currentPrice ?? data?.stockEndPrice ?? data?.closePrice;
      if (price) return Number(price);
    }
  } catch {
    // 방법 2도 실패
  }

  // 방법 3: KRX 간접 조회 (ETF 전용)
  try {
    const url = `https://finance.naver.com/item/sise.naver?code=${code}`;
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
      },
      signal: AbortSignal.timeout(5000),
    });

    if (res.ok) {
      const html = await res.text();
      // 현재가 파싱: <strong>57,490</strong> 패턴
      const match = html.match(
        /현재가[^<]*<[^>]*>[^<]*<strong[^>]*>([\d,]+)<\/strong>/
      );
      if (match) {
        return Number(match[1].replace(/,/g, ""));
      }

      // 대체 패턴: id="_nowVal"
      const match2 = html.match(/id="_nowVal"[^>]*>([\d,]+)</);
      if (match2) {
        return Number(match2[1].replace(/,/g, ""));
      }

      // 대체 패턴: 종가 td_close
      const match3 = html.match(
        /class="no_today"[^>]*>[\s\S]*?<span[^>]*>([\d,]+)<\/span>/
      );
      if (match3) {
        return Number(match3[1].replace(/,/g, ""));
      }
    }
  } catch {
    // 모든 방법 실패
  }

  return null;
}
