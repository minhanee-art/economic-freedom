import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View, type TextInput } from "react-native";
import { Text } from "@/components/AppText";
import { ApiError } from "@/api/client";
import { createForeignHolding, createHolding, normalizeHoldingInput } from "@/api/holdings";
import { searchStocks, type StockSearchResult } from "@/api/market";
import { fetchAndSavePrice } from "@/api/prices";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/Button";
import { TextField } from "@/components/Field";
import { EmojiLine, EmojiList } from "@/components/InfoTip";
import { FormError, StatusMessage } from "@/components/Parts";
import { RecordAccountBanner } from "@/components/RecordParts";
import { usePortfolioSummary } from "@/hooks/usePortfolioSummary";
import { clearSelectedAccountId, notifyPortfolioChanged } from "@/storage/account";
import { handleUnauthorized } from "@/storage/session";
import { colors, radius, spacing, touchTarget, type } from "@/styles/theme";
import { formatKRWFull } from "@/utils/format";

type Errors = { name?: string; code?: string };

const SEARCH_DELAY_MS = 300;

type SearchState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "done"; query: string; results: StockSearchResult[] }
  | { status: "error"; message: string };

/**
 * 종목 추가 — 종목명과 종목코드만 받아 현재 선택한 계좌에 0주로 넣는다.
 * 국내 상장 ETF·개별 주식은 이름·코드로 검색해 고르면 두 칸이 채워진다(웹과 같은 /api/market/search-stocks — 해외 종목은 나오지 않는다).
 * 검색에 없는 종목은 두 칸에 직접 적는다. 추가한 직후 웹과 같은 시세 API(/api/prices)로 현재가를 한 번 조회해 저장한다
 * — 웹에서 추가한 종목(검색 시세를 현재가로 넣음)과 평가금액이 같게. 조회하지 못하면 첫 매수 기록 단가가 임시 현재가가 된다.
 * 수량과 단가는 이어서 매수 기록으로 남긴다.
 */
export default function AddHoldingScreen() {
  const { summary, session, accounts, selectedAccountId, isLoading, error: loadError, refresh } = usePortfolioSummary();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState("");
  // price: 추가 직후 조회한 현재가(조회하지 못했으면 null)
  // currency: 해외 종목이면 보유 통화(서버가 정함)
  const [added, setAdded] = useState<{ id: string; name: string; code: string; price: number | null; currency?: string } | null>(null);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState<SearchState>({ status: "idle" });
  // 검색에서 고른 종목 — 두 칸을 그대로 두고 추가하면 kind 를 함께 보낸다(개별 주식 분류용)
  const [picked, setPicked] = useState<StockSearchResult | null>(null);
  const submitLock = useRef(false);
  // 검색에서 해외 종목으로 나온 코드 — 이 코드는 국내(원화) 보유로 저장하지 않는다(해외 종목이 instrument_id 없는 원화 보유가 되지 않게).
  const foreignCodes = useRef(new Set<string>());
  const codeRef = useRef<TextInput>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 늦게 도착한 이전 검색 응답을 버리기 위한 번호
  const searchSeq = useRef(0);
  const account = accounts.find((item) => item.id === selectedAccountId);
  const heldCodes = new Set((summary?.holdings ?? []).map((h) => h.code));
  // 서버 플래그가 켜졌을 때만 해외 종목도 검색하고 추가한다(꺼져 있으면 화면에 해외 종목이 나오지 않는다).
  const foreignEnabled = summary?.foreignWritesEnabled === true;

  useEffect(
    () => () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    },
    []
  );

  const runSearch = async (text: string, seq: number) => {
    if (!session) return;
    try {
      const results = await searchStocks(session.token, text, { includeForeign: foreignEnabled });
      for (const item of results) if (item.quoteCode) foreignCodes.current.add(item.code.toUpperCase());
      if (seq === searchSeq.current) setSearch({ status: "done", query: text, results });
    } catch (err) {
      if (seq !== searchSeq.current) return;
      if (err instanceof ApiError && err.status === 401) {
        if (await handleUnauthorized(session.token)) router.replace("/login");
        return;
      }
      setSearch({ status: "error", message: err instanceof Error ? err.message : "종목을 검색하지 못했습니다." });
    }
  };

  // 입력이 멈춘 뒤 한 번만 검색한다(글자마다 요청하지 않는다).
  const changeQuery = (text: string) => {
    setQuery(text);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    const seq = ++searchSeq.current;
    const trimmed = text.trim();
    if (!trimmed) {
      setSearch({ status: "idle" });
      return;
    }
    setSearch({ status: "loading" });
    searchTimer.current = setTimeout(() => void runSearch(trimmed, seq), SEARCH_DELAY_MS);
  };

  // 검색 결과를 고르면 아래 두 칸을 채우고 목록을 닫는다 — 추가는 '종목 추가' 버튼으로 한 번 더 확인한다.
  const pickResult = (item: StockSearchResult) => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchSeq.current++;
    setName(item.name);
    setCode(item.code);
    setPicked(item);
    setAdded(null);
    setErrors({});
    setError("");
    setQuery("");
    setSearch({ status: "idle" });
  };

  // 새 입력을 시작하면 직전 추가 결과(성공 문구·'이 종목의 매수 기록 추가')를 지운다 — 새 오류와 한 화면에 섞이지 않게.
  const changeName = (text: string) => {
    setName(text);
    setAdded(null);
    if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
  };
  const changeCode = (text: string) => {
    setCode(text);
    setAdded(null);
    // 해외 선택 뒤 티커를 고치면 해외 선택을 푼다(고친 코드로 해외 종목을 등록할 수 없다 — 다시 검색해서 고른다).
    if (picked?.quoteCode && text.trim() !== picked.code) setPicked(null);
    if (errors.code) setErrors((prev) => ({ ...prev, code: undefined }));
  };

  // 해외 종목: 검색에서 고른 선택은 종목명을 고쳐도 유지한다(고친 이름은 서버에 함께 보낸다). 티커·통화는 서버가 출처에서 확인해 정한다.
  // 티커 칸을 고치면 선택이 풀린다(changeCode) — 그때 해외 코드는 아래에서 국내 경로로 저장하지 못하게 막는다.
  const pickedForeign = picked?.quoteCode && foreignEnabled && picked.code === code.trim() ? picked : null;

  const submitForeign = async (item: StockSearchResult & { quoteCode: string }) => {
    if (!session || !selectedAccountId) {
      setError("계좌 정보를 아직 불러오지 못했습니다. 잠시 뒤 다시 시도해주세요.");
      return;
    }
    if (heldCodes.has(item.code)) {
      setErrors({ code: "이 계좌에 이미 있는 종목코드입니다." });
      return;
    }
    submitLock.current = true;
    setIsSubmitting(true);
    try {
      const editedName = name.trim() && name.trim() !== item.name ? name.trim() : undefined;
      const created = await createForeignHolding(session.token, selectedAccountId, item.quoteCode, { name: editedName });
      setAdded({ id: created.id, name: created.name || item.name, code: created.ticker || item.code, price: null, currency: created.currency });
      setName("");
      setCode("");
      setPicked(null);
      notifyPortfolioChanged();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        if (await handleUnauthorized(session.token)) router.replace("/login");
        return;
      }
      setError(err instanceof Error ? err.message : "종목을 추가하지 못했습니다.");
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async () => {
    if (submitLock.current) return;
    setAdded(null);
    setError("");
    if (pickedForeign) {
      setErrors({});
      await submitForeign(pickedForeign as StockSearchResult & { quoteCode: string });
      return;
    }
    if (picked?.quoteCode && !foreignEnabled) {
      setError("해외 종목 입력이 아직 열리지 않았습니다.");
      return;
    }
    const checked = normalizeHoldingInput({ name, code });
    if (!checked.ok) {
      setErrors(checked.error.startsWith("종목명") ? { name: checked.error } : { code: checked.error });
      return;
    }
    if (foreignCodes.current.has(checked.value.code.toUpperCase())) {
      setErrors({ code: "해외 종목은 직접 입력으로 추가할 수 없습니다. 검색 결과에서 골라주세요." });
      return;
    }
    if ((summary?.holdings ?? []).some((h) => h.code === checked.value.code)) {
      setErrors({ code: "이 계좌에 이미 있는 종목코드입니다." });
      return;
    }
    setErrors({});
    if (!session || !selectedAccountId) {
      setError("계좌 정보를 아직 불러오지 못했습니다. 잠시 뒤 다시 시도해주세요.");
      return;
    }

    submitLock.current = true;
    setIsSubmitting(true);
    try {
      // 검색에서 개별 주식으로 확인된 종목만 kind 를 보낸다(구분 모름·ETF·직접 입력은 서버가 이름으로 분류)
      const kind = picked?.kind === "stock" && picked.code === checked.value.code && picked.name === checked.value.name ? "stock" : undefined;
      const { id } = await createHolding(session.token, selectedAccountId, checked.value, { kind });
      const price = id ? await fetchAndSavePrice(session.token, selectedAccountId, { id, code: checked.value.code, currentPrice: 0 }) : null;
      setAdded({ id, ...checked.value, price });
      setName("");
      setCode("");
      setPicked(null);
      notifyPortfolioChanged();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        if (await handleUnauthorized(session.token)) router.replace("/login");
        return;
      }
      if (err instanceof ApiError && err.status === 404) {
        await clearSelectedAccountId();
        notifyPortfolioChanged();
        setError("선택한 계좌를 찾을 수 없어 계좌 선택을 초기화했습니다. 계좌를 확인한 뒤 다시 시도해주세요.");
        return;
      }
      if (err instanceof ApiError && err.status === 409) {
        // 서버가 같은 종목코드를 거절했다(요약을 다시 받기 전이라 앱 사전 확인을 지나친 경우) — 종목코드 칸 아래에 보인다.
        setErrors({ code: err.message });
        return;
      }
      setError(err instanceof Error ? err.message : "종목을 추가하지 못했습니다.");
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <AppShell refreshing={isLoading} onRefresh={refresh}>
      <EmojiList>
        <EmojiLine emoji="🔎" size="sm">{foreignEnabled ? "국내·해외 ETF·주식은 검색해서 고르기" : "국내 ETF·주식은 검색해서 고르기"}</EmojiLine>
        <EmojiLine emoji="🗂️" size="sm">검색에 없으면 이름과 종목코드 직접 입력</EmojiLine>
        <EmojiLine emoji="🛒" size="sm">수량·단가는 추가한 뒤 매수 기록으로</EmojiLine>
      </EmojiList>

      <RecordAccountBanner account={account} label="추가할 계좌" />
      {loadError && !summary ? <FormError>{loadError}</FormError> : null}

      <TextField
        label="종목 검색"
        info={
          foreignEnabled
            ? "국내 상장 ETF·개별 주식과 해외 종목이 검색됩니다. 해외 종목은 검색에서 골라야 추가됩니다. 국내 종목이 검색에 없으면 아래 칸에 직접 적어주세요."
            : "국내 상장 ETF와 개별 주식이 검색됩니다. 해외 종목은 아직 지원하지 않습니다. 검색에 없으면 아래 칸에 직접 적어주세요."
        }
        autoCorrect={false}
        autoCapitalize="none"
        maxLength={40}
        onChangeText={changeQuery}
        placeholder="종목명 또는 종목코드 (예: 삼성전자)"
        value={query}
        returnKeyType="search"
      />
      <SearchResults search={search} heldCodes={heldCodes} onPick={pickResult} />

      <TextField
        label="종목명"
        autoCorrect={false}
        maxLength={100}
        onChangeText={changeName}
        placeholder="증권사 앱에 표시된 이름"
        value={name}
        error={errors.name}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => codeRef.current?.focus()}
      />
      <TextField
        ref={codeRef}
        label="종목코드"
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={12}
        onChangeText={changeCode}
        placeholder="숫자·영문 12자 이하"
        value={code}
        error={errors.code}
        info="증권사 앱의 종목 상세나 거래내역에 나오는 코드입니다."
        returnKeyType="done"
        onSubmitEditing={handleSubmit}
      />
      {error ? <FormError>{error}</FormError> : null}
      {/* 추가에 성공하면 다음 단계(매수 기록)가 주 버튼이 되고, 다른 종목 추가는 보조 버튼으로 내려간다. */}
      <Button label="종목 추가" variant={added ? "secondary" : "primary"} busy={isSubmitting} busyLabel="추가 중" onPress={handleSubmit} />

      {added ? (
        <View style={{ gap: spacing.sm }}>
          <StatusMessage>
            {added.currency
              ? `${added.name}(${added.code}, ${added.currency})을(를) 0주로 추가했습니다.`
              : added.price !== null
                ? `${added.name}(${added.code})을(를) 0주로 추가했습니다. 현재가 ${formatKRWFull(added.price)}을 불러왔습니다.`
                : `${added.name}(${added.code})을(를) 0주로 추가했습니다.`}
          </StatusMessage>
          {added.price === null && !added.currency ? (
            <Text style={type.caption}>
              {"현재가를 불러오지 못해 첫 매수 기록의 단가로 평가합니다. 자산 탭의 '시세 새로고침'으로 다시 불러올 수 있습니다."}
            </Text>
          ) : null}
          <Button
            label="이 종목의 매수 기록 추가"
            onPress={() => router.replace({ pathname: "/record-purchase", params: added.id ? { holdingId: added.id } : {} })}
          />
        </View>
      ) : null}
    </AppShell>
  );
}

/** 검색 결과 목록. 고르면 종목명·종목코드 칸이 채워진다. 이 계좌에 이미 있는 종목은 고를 수 없게 표시만 한다. */
function SearchResults({
  search,
  heldCodes,
  onPick,
}: {
  search: SearchState;
  heldCodes: Set<string>;
  onPick: (item: StockSearchResult) => void;
}) {
  if (search.status === "idle") return null;
  if (search.status === "loading") {
    return (
      <Text style={type.caption} accessibilityLiveRegion="polite" aria-live="polite">
        검색 중
      </Text>
    );
  }
  if (search.status === "error") return <FormError>{search.message}</FormError>;
  if (search.results.length === 0) {
    return <Text style={type.caption}>{`'${search.query}' 검색 결과가 없습니다. 아래 칸에 종목명과 종목코드를 직접 적어주세요.`}</Text>;
  }
  return (
    <View style={styles.results} accessibilityLabel="검색 결과">
      {search.results.map((item, index) => {
        const held = heldCodes.has(item.code);
        return (
          <Pressable
            key={item.quoteCode ?? item.code}
            accessibilityRole="button"
            accessibilityLabel={held ? `${item.name}, ${kindLabel(item.kind)}, ${item.code}, 이미 추가됨` : `${item.name}, ${kindLabel(item.kind)}, ${item.code} 선택`}
            accessibilityState={{ disabled: held }}
            disabled={held}
            onPress={() => onPick(item)}
            android_ripple={{ color: colors.ripple }}
            style={({ pressed }) => [styles.result, index > 0 && styles.resultDivider, pressed && styles.resultPressed]}
          >
            <View style={styles.resultMain}>
              <Text style={[type.body, held && styles.resultHeld]}>{item.name}</Text>
              <Text style={[type.caption, styles.tabular]}>
                {item.quoteCode
                  ? `해외 · ${kindLabel(item.kind)} · ${item.code}${item.nationCode ? ` · ${item.nationCode}` : ""}`
                  : item.price !== null
                    ? `${kindLabel(item.kind)} · ${item.code} · ${formatKRWFull(item.price)}`
                    : `${kindLabel(item.kind)} · ${item.code}`}
              </Text>
            </View>
            {held ? <Text style={type.caption}>이미 추가됨</Text> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function kindLabel(kind: StockSearchResult["kind"]): string {
  return kind === "etf" ? "ETF" : kind === "stock" ? "주식" : "구분 모름";
}

const styles = StyleSheet.create({
  results: {
    overflow: "hidden",
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    backgroundColor: colors.surface,
  },
  result: {
    minHeight: touchTarget + 4,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  resultDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  resultPressed: { backgroundColor: colors.surfaceMuted },
  resultMain: { flex: 1, gap: 2 },
  resultHeld: { color: colors.inkMuted },
  tabular: { fontVariant: ["tabular-nums"] },
});
