import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, StyleSheet, View, type ScrollView, type TextInput } from "react-native";
import { Text } from "@/components/AppText";
import { ApiError } from "@/api/client";
import { createDividend, createDividendBreakdown, deleteDividend, listDividends, type UsDividendSuggestion } from "@/api/records";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/Button";
import { Card, Rows } from "@/components/Card";
import { ChoiceGroup } from "@/components/Choice";
import { DividendAutoFetch } from "@/components/DividendAutoFetch";
import { UsDividendSuggest } from "@/components/UsDividendSuggest";
import { DateField, TextField } from "@/components/Field";
import { FxRateField, loadedFxMatches, type FxLoadedFor, type FxSource } from "@/components/FxRateField";
import { EmojiLine, EmojiList } from "@/components/InfoTip";
import { FormError, Notice, StatusMessage } from "@/components/Parts";
import { HoldingPicker, RecordAccountBanner } from "@/components/RecordParts";
import { usePortfolioSummary } from "@/hooks/usePortfolioSummary";
import { clearSelectedAccountId, notifyPortfolioChanged } from "@/storage/account";
import { handleUnauthorized } from "@/storage/session";
import { spacing, type } from "@/styles/theme";
import type { DividendRecord } from "@/types";
import { confirmDestructive } from "@/utils/confirm";
import { formatKRWFull } from "@/utils/format";
import { baseCurrencyOf, findCurrency, formatFxRate, formatMoney, holdingCurrency, isForeignHolding } from "@/utils/money";
import { dateAfterSave, errorsAfterHoldingChange, isFillStale, markUserEdited, newSuggestFill, receiptDateError, resetFilledFields, scrollAfterFill, type SuggestFill } from "@/utils/dividend-suggest";
import { decimalInputError, FX_RATE_DECIMALS, parseDecimalInput, RequestKeyTracker, parsePositiveInt, todayString, validateDate } from "@/utils/records";

type Errors = { holding?: string; amount?: string; gross?: string; net?: string; date?: string; fxRate?: string; received?: string };
type SameDayMode = "replace" | "add";

const BASIS_LABEL: Record<string, string> = { gross: "세전", net: "세후", unknown: "세전·세후 모름" };

const RECENT_LIMIT = 10;

export default function RecordDividendScreen() {
  const { summary, session, accounts, selectedAccountId, isLoading, error: loadError, refresh } = usePortfolioSummary();
  const [holdingId, setHoldingId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayString());
  // 세전·세후 입력(서버 플래그가 켜졌을 때). 외화 보유는 항상 이 방식, 원화 보유는 '세전·세후 나눠 적기'를 눌렀을 때.
  const [splitInput, setSplitInput] = useState(false);
  const [gross, setGross] = useState("");
  const [net, setNet] = useState("");
  const [fxRate, setFxRate] = useState("");
  const [fxSource, setFxSource] = useState<FxSource>("user");
  // 불러온 환율이 어느 (통화, 날짜)의 고시인지 — 저장 직전에 지금 값과 다시 대조한다.
  const [fxLoadedFor, setFxLoadedFor] = useState<FxLoadedFor>(null);
  const setFx = (next: string, source: FxSource, loadedFor: FxLoadedFor) => {
    setFxRate(next);
    setFxSource(source);
    setFxLoadedFor(source === "naver_daily" ? loadedFor : null);
  };
  // 불러온 환율은 그 날짜·그 통화의 값이다 — 날짜가 바뀌면 불러온 값과 출처를 지운다(직접 적은 값은 남긴다).
  // 통화가 바뀌면 직접 적은 환율도 다른 통화 기준이라 지운다.
  const clearLoadedFx = (currencyChanged = false) => {
    if (currencyChanged || fxSource === "naver_daily") setFx("", "user", null);
  };
  const [received, setReceived] = useState("");
  // 같은 종목·같은 날 기록이 있을 때: 덮어쓰기(기존 동작) 또는 새 기록으로 추가(mode "add")
  const [sameDayMode, setSameDayMode] = useState<SameDayMode>("replace");
  // 같은 날 추가(mode "add")의 요청 키: 마지막으로 보낸 입력과 같으면 같은 키(재시도해도 한 번만 저장), 입력이 바뀌면 새 키,
  // 저장에 성공하면 지운다. 화면을 떠나면(언마운트) 함께 사라진다.
  const [keyTracker] = useState(() => new RequestKeyTracker());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [loaded, setLoaded] = useState<{ accountId: string; list: DividendRecord[] } | null>(null);
  const [recordsError, setRecordsError] = useState("");
  const submitLock = useRef(false);
  const dateRef = useRef<TextInput>(null);
  const scrollRef = useRef<ScrollView>(null);
  // 제안 카드의 채움 안내 — 채운 뒤 이 안내가 화면 위쪽에 오게 스크롤한다(그 아래로 세전 칸·수령일 칸이 이어진다)
  const appliedRef = useRef<View>(null);

  // 배당 제안으로 채운 값 — 종목·계좌가 바뀌면 다른 보유의 값이 되므로 지운다(사용자가 고친 칸은 둔다: 기존 화면도 종목을 바꿀 때
  // 사용자가 적은 금액·날짜는 두고 환율만 지운다). 렌더 중 조정(이전 값과 비교)이라 effect 를 쓰지 않는다.
  const [fill, setFill] = useState<SuggestFill | null>(null);
  if (fill && isFillStale(fill, holdingId, selectedAccountId)) {
    const next = resetFilledFields(fill, { gross, date }, todayString());
    setFill(null);
    if (next.gross !== gross) setGross(next.gross);
    if (next.date !== date) {
      setDate(next.date);
      if (fxSource === "naver_daily") setFx("", "user", null);
    }
  }

  const holdings = useMemo(() => summary?.holdings ?? [], [summary]);
  const holding = holdings.find((item) => item.id === holdingId) ?? null;
  const noHoldings = summary != null && holdings.length === 0;
  // 다른 계좌에서 불러온 목록은 보여주지 않는다. 화면에는 최근 10건만 보이고, 전체는 '이미 기록 있음' 판정에 쓴다.
  const allRecords = useMemo(() => (loaded && loaded.accountId === selectedAccountId ? loaded.list : []), [loaded, selectedAccountId]);
  const records = allRecords.slice(0, RECENT_LIMIT);
  const recordedDates = useMemo(
    () => new Set(allRecords.filter((r) => r.holdingId === holdingId).map((r) => r.date)),
    [allRecords, holdingId]
  );
  const account = accounts.find((item) => item.id === selectedAccountId);
  const base = baseCurrencyOf(summary);
  const flagOn = summary?.foreignWritesEnabled === true;
  const foreign = holding != null && isForeignHolding(holding, base);
  const currencyCode = holding ? holdingCurrency(holding, base) : base;
  const currencyInfo = findCurrency(summary?.currencies, currencyCode);
  const foreignBlocked = foreign && !flagOn;
  // 세전·세후 칸을 쓰는지: 외화 보유(플래그 켜짐)는 항상, 원화 보유는 사용자가 펼쳤을 때만(기본 화면은 지금과 같다)
  const breakdownMode = flagOn && (foreign || splitInput);

  const clearError = (key: keyof Errors) => {
    if (errors[key]) setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const handleAuthErrors = useCallback(async (err: unknown, sentToken: string): Promise<boolean> => {
    if (err instanceof ApiError && err.status === 401) {
      // 토큰이 바뀐 뒤 늦게 온 이전 토큰의 401이면 세션을 유지하고 오류만 조용히 넘긴다.
      if (await handleUnauthorized(sentToken)) router.replace("/login");
      return true;
    }
    if (err instanceof ApiError && err.status === 404) {
      await clearSelectedAccountId();
      notifyPortfolioChanged();
      setError("선택한 계좌를 찾을 수 없어 계좌 선택을 초기화했습니다. 계좌를 확인한 뒤 다시 시도해주세요.");
      return true;
    }
    return false;
  }, []);

  const loadRecords = useCallback(async () => {
    if (!session || !selectedAccountId) return;
    try {
      setLoaded({ accountId: selectedAccountId, list: await listDividends(session.token, selectedAccountId) });
      setRecordsError("");
    } catch (err) {
      if (await handleAuthErrors(err, session.token)) return;
      setRecordsError(err instanceof Error ? err.message : "배당 수령 기록을 불러오지 못했습니다.");
    }
  }, [session, selectedAccountId, handleAuthErrors]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  // inputs: 서버로 보낼 입력 전체(종목·날짜·통화·금액·환율·입금액·메모). 이 값의 직렬화 문자열로 키를 고른다.
  const addKey = (inputs: Record<string, unknown>) => {
    if (!(hasSameDay && sameDayMode === "add")) return null;
    return keyTracker.keyFor({ accountId: selectedAccountId, ...inputs });
  };

  // 세전·세후(·지급일 환율·원화 입금액) 저장. 적은 칸만 보낸다 — 한쪽만 알면 다른 쪽은 비워 둔다(앱이 계산해 채우지 않는다).
  const submitBreakdown = async () => {
    if (!holding) return;
    const minor = currencyInfo?.minorUnit ?? (foreign ? null : 0);
    if (minor === null) {
      setError(`${currencyCode} 통화 정보를 서버에서 받지 못했습니다. 잠시 뒤 다시 시도해주세요.`);
      return;
    }
    const g = gross.trim() ? parseDecimalInput(gross, minor) : null;
    const n = net.trim() ? parseDecimalInput(net, minor) : null;
    const r = foreign && fxRate.trim() ? parseDecimalInput(fxRate, FX_RATE_DECIMALS) : null;
    const k = foreign && received.trim() ? parseDecimalInput(received, 0, { allowZero: true }) : null;
    const found: Errors = {};
    if (!g && !n) found.net = "세전 또는 세후 금액 중 하나는 적어주세요.";
    const gErr = g ? decimalInputError("세전 금액", g, minor) : null;
    if (gErr) found.gross = gErr;
    const nErr = n ? decimalInputError("세후 금액", n, minor) : null;
    if (nErr) found.net = nErr;
    const rErr = r ? decimalInputError("지급일 환율", r, FX_RATE_DECIMALS) : null;
    if (rErr) found.fxRate = rErr;
    else if (r && !loadedFxMatches(fxSource, fxLoadedFor, currencyCode, date)) {
      found.fxRate = "불러온 환율이 지금 지급일·통화의 값이 아닙니다. 다시 불러오거나 직접 적어주세요.";
    }
    const kErr = k ? decimalInputError("원화 입금액", k, 0) : null;
    if (kErr) found.received = kErr;
    // 빈 수령일은 빈 값 문구, 형식 오류 문구는 형식이 틀렸을 때만
    const dateError = receiptDateError(date, validateDate);
    if (dateError) found.date = dateError;
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    if (!session || !selectedAccountId) {
      setError("계좌 정보를 아직 불러오지 못했습니다. 잠시 뒤 다시 시도해주세요.");
      return;
    }
    submitLock.current = true;
    setIsSubmitting(true);
    try {
      const inputs = {
        holdingId: holding.id,
        date: date.trim(),
        currency: currencyCode,
        grossAmount: g?.ok ? g.value : null,
        netAmount: n?.ok ? n.value : null,
        payFxRate: r?.ok ? r.value : null,
        receivedKrw: k?.ok ? k.value : null,
      };
      await createDividendBreakdown(session.token, selectedAccountId, { ...inputs, addRequestKey: addKey({ kind: "breakdown", ...inputs }) });
      const shown = n?.ok ? `세후 ${formatMoney(n.value, currencyCode, summary?.currencies, base)}` : g?.ok ? `세전 ${formatMoney(g.value, currencyCode, summary?.currencies, base)}` : "";
      setDone(`${holding.name} 배당 수령 ${shown}을 기록했습니다.`);
      // 제안이 채운 뒤 손대지 않은 수령일은 오늘로(다음 종목에 이전 지급일이 남지 않게), 직접 넣은 날짜는 그대로 — dateAfterSave
      setDate(dateAfterSave(fill, date, todayString()));
      setFill(null);
      setGross("");
      setNet("");
      setFxRate("");
      setFxSource("user");
      setFxLoadedFor(null);
      setReceived("");
      keyTracker.reset();
      notifyPortfolioChanged();
      await loadRecords();
    } catch (err) {
      if (await handleAuthErrors(err, session.token)) return;
      setError(err instanceof Error ? err.message : "배당 수령 기록을 저장하지 못했습니다.");
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async () => {
    if (submitLock.current) return;
    setDone("");
    setError("");
    if (foreignBlocked) {
      setError("해외 종목 입력이 아직 열리지 않았습니다.");
      return;
    }
    if (breakdownMode) {
      await submitBreakdown();
      return;
    }
    const won = parsePositiveInt(amount);
    const found: Errors = {};
    if (!holding) found.holding = "배당을 받은 종목을 골라주세요.";
    if (won === null) found.amount = amount ? "금액은 1원 이상의 정수로 입력해주세요." : "수령 금액을 입력해주세요.";
    // 빈 수령일은 빈 값 문구, 형식 오류 문구는 형식이 틀렸을 때만
    const dateError = receiptDateError(date, validateDate);
    if (dateError) found.date = dateError;
    setErrors(found);
    if (Object.keys(found).length > 0 || !holding || won === null) return;
    if (!session || !selectedAccountId) {
      setError("계좌 정보를 아직 불러오지 못했습니다. 잠시 뒤 다시 시도해주세요.");
      return;
    }

    submitLock.current = true;
    setIsSubmitting(true);
    try {
      const inputs = { holdingId: holding.id, amount: won, date: date.trim() };
      await createDividend(session.token, selectedAccountId, { ...inputs, addRequestKey: addKey({ kind: "amount", ...inputs }) });
      setDone(`${holding.name} 배당 수령 ${formatKRWFull(won)}을 기록했습니다.`);
      setAmount("");
      keyTracker.reset();
      notifyPortfolioChanged();
      await loadRecords();
    } catch (err) {
      if (await handleAuthErrors(err, session.token)) return;
      setError(err instanceof Error ? err.message : "배당 수령 기록을 저장하지 못했습니다.");
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  };

  const performDelete = async (record: DividendRecord) => {
    if (submitLock.current || !session || !selectedAccountId) return;
    submitLock.current = true;
    setDeletingId(record.id);
    setError("");
    setDone("");
    try {
      await deleteDividend(session.token, selectedAccountId, record.id);
      setDone(`${record.date} 배당 수령 기록을 삭제했습니다.`);
      notifyPortfolioChanged();
      await loadRecords();
    } catch (err) {
      if (await handleAuthErrors(err, session.token)) return;
      setError(err instanceof Error ? err.message : "배당 수령 기록을 삭제하지 못했습니다.");
    } finally {
      submitLock.current = false;
      setDeletingId(null);
    }
  };

  const confirmDelete = (record: DividendRecord) => {
    confirmDestructive({
      title: "기록 삭제",
      message: `${record.date} ${record.holdingName ?? ""} ${recordAmount(record)} 기록을 삭제할까요?`,
      confirmText: "삭제",
      onConfirm: () => void performDelete(record),
    });
  };

  const hasSameDay = recordedDates.has(date.trim());

  // 원화 기록은 지금과 같은 "4,321원". 외화 기록은 원본 통화 금액(서버 값)과 세전/세후 구분.
  function recordAmount(record: DividendRecord): string {
    if (record.currency && record.currency !== base && record.amountDec) {
      return formatMoney(record.amountDec, record.currency, summary?.currencies, base);
    }
    return formatKRWFull(record.amount);
  }
  function recordDetail(record: DividendRecord): string | null {
    if (!record.currency || record.currency === base) {
      return record.basis === "gross" ? "세전" : null;
    }
    const parts = [BASIS_LABEL[record.basis ?? "unknown"] ?? null];
    if (record.receivedKrw) parts.push(`입금 ${formatKRWFull(Number(record.receivedKrw))}`);
    else if (record.amountKrw != null) parts.push(`원화 약 ${formatKRWFull(record.amountKrw)}`);
    else parts.push("원화 금액 알 수 없음");
    if (record.payFxRate) parts.push(`지급일 환율 ${formatFxRate(record.payFxRate, record.currency)}`);
    return parts.filter(Boolean).join(" · ");
  }

  // 미국 종목 배당 제안: 세전 배당금과 수령일(지급일)만 채운다. 세후·환율·입금액은 건드리지 않고, 저장하지 않는다.
  // 지급일을 모르면(Yahoo) 수령일을 비운다 — 배당락일을 지급일로 쓰지 않는다(비운 채로는 저장이 막힌다).
  const applySuggestion = (row: UsDividendSuggestion & { grossTotal: string }) => {
    setDone("");
    setGross(row.grossTotal);
    clearError("gross");
    clearError("net");
    const nextDate = row.payDate ?? "";
    if (nextDate !== date) clearLoadedFx();
    setDate(nextDate);
    clearError("date");
    if (holding) setFill(newSuggestFill(holding.id, selectedAccountId));
    // 채운 칸은 긴 제안 목록 아래(화면 밖)에 있다 — 채움 안내가 화면 위쪽에 오게 스크롤한다(그 아래 세전 칸, 지급일 미상이면
    // 수령일 칸까지 함께 보인다). 위치는 채운 뒤 그려진 다음 프레임에 measureLayout(ScrollView 내용 기준)으로 그 자리에서 잰다 —
    // 미리 저장한 onLayout 값은 목록이 열려 칸이 밀려도 갱신되지 않을 수 있다. 모션 줄이기면 애니메이션 없이.
    // 입력 칸 포커스는 옮기지 않는다: 세전·수령일 칸에 포커스를 주면 소프트 키보드가 올라와 화면 아래 절반(채운 칸 아래 수령일 칸
    // 포함)을 가리고, 사용자는 값을 확인만 하고 저장할 수도 있다. 채움 안내는 라이브 영역(iOS 는 직접 낭독)이 읽는다.
    void scrollAfterFill({
      nextFrame: () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      measureY: () =>
        new Promise<number | null>((resolve) => {
          const target = appliedRef.current;
          // getInnerViewRef: 네이티브(ScrollView.js)와 react-native-web 모두 있는 메서드지만 .d.ts 에 빠져 있다.
          // (d.ts 가 권하는 innerViewRef prop 은 react-native-web 이 지원하지 않는다.)
          const inner = (scrollRef.current as (ScrollView & { getInnerViewRef?: () => View | null }) | null)?.getInnerViewRef?.();
          if (!target || !inner) return resolve(null);
          target.measureLayout(inner, (_x, y) => resolve(y), () => resolve(null));
        }),
      reduceMotion: () => AccessibilityInfo.isReduceMotionEnabled().catch(() => false),
      scrollTo: (y, animated) => scrollRef.current?.scrollTo({ y, animated }),
    });
  };

  const handleAutoSaved = async (message: string) => {
    setError("");
    setDone(message);
    notifyPortfolioChanged();
    await loadRecords();
  };

  return (
    <AppShell refreshing={isLoading} onRefresh={refresh} scrollRef={scrollRef}>
      <EmojiList>
        <EmojiLine emoji="💸" size="sm">이미 받은 배당을 기록합니다.</EmojiLine>
        <EmojiLine emoji="🔎" size="sm">ETF는 종목을 고르면 분배금 조회 가능</EmojiLine>
      </EmojiList>

      <RecordAccountBanner account={account} />
      {loadError && !summary ? <FormError>{loadError}</FormError> : null}

      <HoldingPicker
        label="종목"
        holdings={holdings}
        loaded={summary != null}
        selectedId={holdingId}
        onSelect={(id) => {
          if (id !== holdingId) {
            const next = holdings.find((item) => item.id === id);
            clearLoadedFx((next ? holdingCurrency(next, base) : base) !== currencyCode);
          }
          setHoldingId(id);
          // 이전 종목에서 난 수령일 오류는 새 종목에 맞지 않는다 — 종목이 바뀌면 지운다
          if (id !== holdingId) setErrors((prev) => errorsAfterHoldingChange(prev));
          else clearError("holding");
        }}
        error={errors.holding}
      />
      {/* 종목이 없는 계좌는 위의 빈 상태(종목 추가)만 보인다 — 고를 종목이 없는데 입력칸·저장 버튼을 두지 않는다. */}
      {noHoldings ? null : (
        <>
          {foreignBlocked ? <Notice tone="caution">해외 종목 입력이 아직 열리지 않았습니다. 이 종목의 배당은 웹이나 다음 앱 버전에서 기록할 수 있습니다.</Notice> : null}
          {/* 분배금 자동 조회는 국내 ETF 전용(원화)이라 해외 종목에서는 보이지 않는다. 미국 종목(USD)은 배당 제안(칸 채우기만)을 쓴다. */}
          {foreign ? (
            holding && breakdownMode && !foreignBlocked && currencyCode === "USD" && currencyInfo ? (
              <UsDividendSuggest
                holding={holding}
                token={session?.token ?? null}
                currencyCode={currencyCode}
                minorUnit={currencyInfo.minorUnit}
                currencies={summary?.currencies}
                base={base}
                disabled={isSubmitting || deletingId !== null}
                onApply={applySuggestion}
                onAuthError={handleAuthErrors}
                appliedRef={appliedRef}
              />
            ) : null
          ) : (
          <DividendAutoFetch
            holding={holding}
            token={session?.token ?? null}
            accountId={selectedAccountId}
            recordedDates={recordedDates}
            disabled={isSubmitting || deletingId !== null}
            onSaved={handleAutoSaved}
            onAuthError={handleAuthErrors}
          />
          )}
          {breakdownMode && !foreignBlocked ? (
            <>
              {foreign ? <Text style={type.caption}>{`해외 종목(${currencyCode}) — 금액은 ${currencyCode}로 적습니다. 아는 칸만 적으세요.`}</Text> : null}
              <TextField
                label={`세전 배당금(${currencyCode})`}
                info="세금을 떼기 전 금액입니다. 모르면 비워 두세요."
                inputMode={currencyInfo?.minorUnit ? "decimal" : "numeric"}
                keyboardType={currencyInfo?.minorUnit ? "decimal-pad" : "number-pad"}
                placeholder="선택"
                value={gross}
                onChangeText={(t) => { setGross(t); setFill((f) => markUserEdited(f, "gross")); clearError("gross"); clearError("net"); }}
                error={errors.gross}
              />
              <TextField
                label={`세후 배당금(${currencyCode})`}
                info="세금을 뗀 뒤 받은 금액입니다. 모르면 비워 두세요. 세전과 세후 중 하나는 있어야 합니다."
                inputMode={currencyInfo?.minorUnit ? "decimal" : "numeric"}
                keyboardType={currencyInfo?.minorUnit ? "decimal-pad" : "number-pad"}
                placeholder="선택"
                value={net}
                onChangeText={(t) => { setNet(t); clearError("net"); }}
                error={errors.net}
              />
            </>
          ) : null}
          {breakdownMode || foreignBlocked ? null : (
          <TextField
            label="수령 금액(원)"
            info="세금을 뗀 뒤 계좌에 실제로 들어온 금액을 적습니다."
            inputMode="numeric"
            keyboardType="number-pad"
            placeholder="세후 입금액, 예: 12000"
            onChangeText={(text) => {
              setAmount(text);
              clearError("amount");
            }}
            value={amount}
            error={errors.amount}
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => dateRef.current?.focus()}
          />
          )}
          {flagOn && !foreign && holding ? (
            <Button
              label={splitInput ? "한 금액으로 적기" : "세전·세후 나눠 적기"}
              variant="link"
              compact
              onPress={() => {
                setSplitInput(!splitInput);
                setErrors({});
              }}
            />
          ) : null}
          {foreignBlocked ? null : (
          <DateField
            ref={dateRef}
            label="수령일"
            value={date}
            onChange={(next) => {
              if (next !== date) clearLoadedFx();
              setDate(next);
              setFill((f) => markUserEdited(f, "date"));
              clearError("date");
            }}
            error={errors.date}
            returnKeyType="done"
            onSubmitEditing={handleSubmit}
          />
          )}
          {breakdownMode && foreign && !foreignBlocked ? (
            <>
              <FxRateField
                key={`${currencyCode}|${date.trim()}`}
                label="지급일 환율(원)"
                currency={currencyCode}
                date={date}
                token={session?.token ?? null}
                value={fxRate}
                source={fxSource}
                onChange={(t, src, loadedFor) => { setFx(t, src, loadedFor); clearError("fxRate"); }}
                error={errors.fxRate}
                onAuthError={handleAuthErrors}
              />
              <TextField
                label="실제 원화 입금액(원)"
                info="계좌에 원화로 들어온 금액입니다. 모르면 비워 두세요."
                inputMode="numeric"
                keyboardType="number-pad"
                placeholder="선택"
                value={received}
                onChangeText={(t) => { setReceived(t); clearError("received"); }}
                error={errors.received}
              />
            </>
          ) : null}
          {hasSameDay && !foreignBlocked ? (
            <ChoiceGroup<SameDayMode>
              label="같은 날 기록이 이미 있음"
              options={[
                { value: "replace", label: "덮어쓰기" },
                { value: "add", label: "새 기록으로 추가" },
              ]}
              value={sameDayMode}
              // 요청 키는 바꾸지 않는다 — 이 폼의 저장이 성공할 때까지 하나로 유지해, 응답을 못 받고 다시 눌러도 두 번 들어가지 않게.
              onChange={setSameDayMode}
            />
          ) : null}
          {hasSameDay && sameDayMode === "replace" ? <Notice tone="caution">같은 종목·같은 날짜의 기록이 이미 있으면 새 금액으로 덮어씁니다.</Notice> : null}
          {error ? <FormError>{error}</FormError> : null}
          {done ? <StatusMessage>{done}</StatusMessage> : null}
          {foreignBlocked ? null : <Button label="기록 저장" busy={isSubmitting} busyLabel="저장 중" disabled={deletingId !== null} onPress={handleSubmit} />}

          <Card title="최근 배당 수령 기록">
            {recordsError ? <FormError>{recordsError}</FormError> : null}
            {records.length === 0 && !recordsError ? <EmojiLine emoji="💸" size="sm">아직 기록이 없습니다.</EmojiLine> : null}
            <Rows>
              {records.map((record) => (
                <View key={record.id} style={styles.recordRow}>
                  <View style={styles.recordMain}>
                    <Text style={type.body}>{record.holdingName ?? "종목"}</Text>
                    <Text style={[type.caption, styles.tabular]}>
                      {record.date} · {recordAmount(record)}
                    </Text>
                    {recordDetail(record) ? <Text style={[type.caption, styles.tabular]}>{recordDetail(record)}</Text> : null}
                  </View>
                  <Button
                    label="삭제"
                    // 목록의 삭제는 잉크색 테두리 버튼 — 빨강은 손익(이익)과 겹치므로 확인 단계(대화상자)에만 쓴다.
                    variant="secondary"
                    compact
                    accessibilityLabel={`${record.date} ${record.holdingName ?? "종목"} 배당 기록 삭제`}
                    busy={deletingId === record.id}
                    busyLabel="삭제 중"
                    disabled={deletingId !== null || isSubmitting}
                    onPress={() => confirmDelete(record)}
                  />
                </View>
              ))}
            </Rows>
          </Card>
        </>
      )}
    </AppShell>
  );
}

const styles = StyleSheet.create({
  recordRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.md, paddingVertical: spacing.sm },
  recordMain: { flex: 1, gap: 2 },
  tabular: { fontVariant: ["tabular-nums"] },
});
