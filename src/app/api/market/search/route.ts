import { NextResponse } from "next/server";
import { getETFList } from "@/lib/naver-etf-list";

export type { SearchETF } from "@/lib/naver-etf-list";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const query = searchParams.get("q") || "";
  const sort = searchParams.get("sort") || "volume"; // volume | value | name
  const theme = searchParams.get("theme") || ""; // 테마 필터

  try {
    const allETFs = await getETFList();

    // 5분 캐시 배열을 정렬로 in-place 변형하지 않도록 복사
    let filtered = [...allETFs];

    // 이름/코드 검색
    if (query) {
      const q = query.toLowerCase();
      filtered = filtered.filter(
        (e) =>
          e.name.toLowerCase().includes(q) ||
          e.code.includes(q)
      );
    }

    // 테마 필터
    if (theme) {
      const t = theme.toLowerCase();
      filtered = filtered.filter((e) =>
        e.name.toLowerCase().includes(t) ||
        e.category.toLowerCase().includes(t)
      );
    }

    // 정렬
    if (sort === "volume") {
      filtered.sort((a, b) => b.volume - a.volume);
    } else if (sort === "value") {
      filtered.sort((a, b) => b.tradingValue - a.tradingValue);
    } else if (sort === "name") {
      filtered.sort((a, b) => a.name.localeCompare(b.name));
    }

    return NextResponse.json({ etfs: filtered.slice(0, 30) });
  } catch (err) {
    return NextResponse.json(
      { etfs: [], error: (err as Error).message },
      { status: 500 }
    );
  }
}
