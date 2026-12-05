import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View, type TextInput } from "react-native";
import { Text } from "@/components/AppText";
import { ApiError } from "@/api/client";
import { createForeignPurchase, createPurchase, deletePurchase, listPurchases, PurchaseNotFoundError } from "@/api/records";
import { AppShell } from "@/components/AppShell";
import { Button } from "@/components/Button";
import { Card, Rows } from "@/components/Card";
import { DateField, TextField } from "@/components/Field";
import { FxRateField, loadedFxMatches, type FxLoadedFor, type FxSource } from "@/components/FxRateField";
import { EmojiLine } from "@/components/InfoTip";
import { FormError, Notice, StatusMessage } from "@/components/Parts";
import { HoldingPicker, RecordAccountBanner } from "@/components/RecordParts";
import { usePortfolioSummary } from "@/hooks/usePortfolioSummary";
import { clearSelectedAccountId, notifyPortfolioChanged } from "@/storage/account";
import { handleUnauthorized } from "@/storage/session";
import { spacing, type } from "@/styles/theme";
import type { PurchaseRecord } from "@/types";
import { confirmDestructive } from "@/utils/confirm";
import { formatKRWFull } from "@/utils/format";
import { baseCurrencyOf, findCurrency, formatDecimal, formatFxRate, formatMoney, holdingCurrency, isForeignHolding } from "@/utils/money";
import {
  decimalInputError,
  FOREIGN_QUANTITY_DECIMALS,
  FX_RATE_DECIMALS,
  INT_MAX,
  parseDecimalInput,
  parsePositiveInt,
  todayString,
  validateDate,
} from "@/utils/records";

type Errors = { holding?: string; quantity?: string; price?: string; date?: string; fxRate?: string; settled?: string; fee?: string };

export default function RecordPurchaseScreen() {
  const { summary, session, accounts, selectedAccountId, isLoading, error: loadError, refresh } = usePortfolioSummary();
  // 종목 추가 화면에서 넘어오면 방금 추가한 종목을 미리 고른다
  const params = useLocalSearchParams<{ holdingId?: string }>();
  const [holdingId, setHoldingId] = useState<string | null>(typeof params.holdingId === "string" ? params.holdingId : null);
  const [quantity, setQuantity] = useState("");
  const [price, setPrice] = useState("");
  const [date, setDate] = useState(todayString());
  // 외화 매수 전용 칸(선택 입력): 거래 당시 환율·출처, 실제 원화 결제액, 수수료(원본 통화)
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
  const [settled, setSettled] = useState("");
  const [fee, setFee] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [loaded, setLoaded] = useState<{ accountId: string; list: PurchaseRecord[] } | null>(null);
  const [recordsError, setRecordsError] = useState("");
  // state 갱신은 비동기라, 빠른 연속 탭을 막으려면 동기 잠금이 따로 필요하다.
  const submitLock = useRef(false);
  const priceRef = useRef<TextInput>(null);
  const dateRef = useRef<TextInput>(null);

  const holdings = useMemo(() => summary?.holdings ?? [], [summary]);
  const holding = holdings.find((item) => item.id === holdingId) ?? null;
  const noHoldings = summary != null && holdings.length === 0;
  // 다른 계좌에서 불러온 목록은 보여주지 않는다.
  const records = loaded && loaded.accountId === selectedAccountId ? loaded.list : [];
  const account = accounts.find((item) => item.id === selectedAccountId);
  const base = baseCurrencyOf(summary);
  // 고른 종목이 외화 보유면 외화 입력(소수 수량·원본 통화 단가·환율)으로 바뀐다. 서버 플래그가 꺼져 있으면 입력칸을 숨긴다.
  const foreign = holding != null && isForeignHolding(holding, base);
  const currencyCode = holding ? holdingCurrency(holding, base) : base;
  const currencyInfo = findCurrency(summary?.currencies, currencyCode);
  const foreignBlocked = foreign && summary?.foreignWritesEnabled !== true;
  const recordMoney = (value: string | null | undefined, code: string | undefined, fallback: number) =>
    value && code && code !== base ? formatMoney(value, code, summary?.currencies, base) : formatKRWFull(fallback);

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
      // 계좌가 없어졌다: 저장된 선택을 지우고 요약을 다시 불러온다.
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
      setLoaded({ accountId: selectedAccountId, list: await listPurchases(session.token, selectedAccountId) });
      setRecordsError("");
    } catch (err) {
      if (await handleAuthErrors(err, session.token)) return;
      setRecordsError(err instanceof Error ? err.message : "매수 기록을 불러오지 못했습니다.");
    }
  }, [session, selectedAccountId, handleAuthErrors]);

  useEffect(() => {
    void loadRecords();
  }, [loadRecords]);

  const handleSubmit = async () => {
    if (submitLock.current) return;
    setDone("");
    setError("");
    if (foreign) {
      await submitForeign();
      return;
    }
    // 저장 버튼은 처음부터 막지 않는다 — 누르면 모자란 항목을 칸마다 알려 준다.
    const qty = parsePositiveInt(quantity);
    const unitPrice = parsePositiveInt(price);
    const found: Errors = {};
    if (!holding) found.holding = "기록할 종목을 골라주세요.";
    if (qty === null) found.quantity = quantity ? "수량은 1 이상의 정수로 입력해주세요." : "수량을 입력해주세요.";
    if (unitPrice === null) found.price = price ? "단가는 1원 이상의 정수로 입력해주세요." : "단가를 입력해주세요.";
    const dateError = validateDate(date);
    if (dateError) found.date = dateError;
    if (qty !== null && unitPrice !== null && qty * unitPrice > INT_MAX) found.price = "기록 금액(수량 × 단가)이 너무 큽니다.";
    setErrors(found);
    if (Object.keys(found).length > 0 || !holding || qty === null || unitPrice === null) return;
    if (!session || !selectedAccountId) {
      setError("계좌 정보를 아직 불러오지 못했습니다. 잠시 뒤 다시 시도해주세요.");
      return;
    }

    submitLock.current = true;
    setIsSubmitting(true);
    try {
      await createPurchase(session.token, selectedAccountId, {
        date: date.trim(),
        holdingId: holding.id,
        code: holding.code,
        name: holding.name,
        quantity: qty,
        price: unitPrice,
      });
      setDone(`${holding.name} ${qty.toLocaleString("ko-KR")}주 매수 기록을 추가했습니다.`);
      setQuantity("");
      setPrice("");
      notifyPortfolioChanged();
      await loadRecords();
    } catch (err) {
      if (await handleAuthErrors(err, session.token)) return;
      setError(err instanceof Error ? err.message : "매수 기록을 저장하지 못했습니다.");
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  };

  // 외화 매수: 입력한 문자열을 다듬어 그대로 보낸다(앱에서 곱하거나 더하지 않는다). 체결금액은 서버가 정한다.
  const submitForeign = async () => {
    if (!holding) return;
    if (foreignBlocked) {
      setError("해외 종목 입력이 아직 열리지 않았습니다.");
      return;
    }
    if (!currencyInfo) {
      setError(`${currencyCode} 통화 정보를 서버에서 받지 못했습니다. 잠시 뒤 다시 시도해주세요.`);
      return;
    }
    const minor = currencyInfo.minorUnit;
    const qty = parseDecimalInput(quantity, FOREIGN_QUANTITY_DECIMALS);
    const unit = parseDecimalInput(price, minor);
    const rate = fxRate.trim() ? parseDecimalInput(fxRate, FX_RATE_DECIMALS) : null;
    const krw = settled.trim() ? parseDecimalInput(settled, 0, { allowZero: true }) : null;
    const feeCheck = fee.trim() ? parseDecimalInput(fee, minor, { allowZero: true }) : null;
    const found: Errors = {};
    const qErr = decimalInputError("수량", qty, FOREIGN_QUANTITY_DECIMALS);
    if (qErr) found.quantity = qErr;
    const pErr = decimalInputError("단가", unit, minor);
    if (pErr) found.price = pErr;
    const dateError = validateDate(date);
    if (dateError) found.date = dateError;
    const rErr = rate
      ? decimalInputError("환율", rate, FX_RATE_DECIMALS)
      : null;
    if (!rErr && rate && !loadedFxMatches(fxSource, fxLoadedFor, currencyCode, date)) {
      found.fxRate = "불러온 환율이 지금 거래일·통화의 값이 아닙니다. 다시 불러오거나 직접 적어주세요.";
    }
    if (rErr) found.fxRate = rErr;
    const kErr = krw ? decimalInputError("원화 결제액", krw, 0) : null;
    if (kErr) found.settled = kErr;
    const fErr = feeCheck ? decimalInputError("수수료", feeCheck, minor) : null;
    if (fErr) found.fee = fErr;
    setErrors(found);
    if (Object.keys(found).length > 0 || !qty.ok || !unit.ok) return;
    if (!session || !selectedAccountId) {
      setError("계좌 정보를 아직 불러오지 못했습니다. 잠시 뒤 다시 시도해주세요.");
      return;
    }
    submitLock.current = true;
    setIsSubmitting(true);
    try {
      await createForeignPurchase(session.token, selectedAccountId, {
        date: date.trim(),
        holdingId: holding.id,
        currency: currencyCode,
        quantity: qty.value,
        price: unit.value,
        fxRate: rate?.ok ? rate.value : null,
        fxSource: rate?.ok ? fxSource : null,
        settledKrw: krw?.ok ? krw.value : null,
        fee: feeCheck?.ok ? feeCheck.value : null,
      });
      setDone(`${holding.name} ${formatDecimal(qty.value)}주 매수 기록을 추가했습니다.`);
      setQuantity("");
      setPrice("");
      setFxRate("");
      setFxSource("user");
      setFxLoadedFor(null);
      setSettled("");
      setFee("");
      notifyPortfolioChanged();
      await loadRecords();
    } catch (err) {
      if (await handleAuthErrors(err, session.token)) return;
      setError(err instanceof Error ? err.message : "매수 기록을 저장하지 못했습니다.");
    } finally {
      submitLock.current = false;
      setIsSubmitting(false);
    }
  };

  const performDelete = async (record: PurchaseRecord) => {
    if (submitLock.current || !session || !selectedAccountId) return;
    submitLock.current = true;
    setDeletingId(record.id);
    setError("");
    setDone("");
    try {
      await deletePurchase(session.token, selectedAccountId, record.id);
      setDone(`${record.date} 매수 기록을 삭제했습니다.`);
      notifyPortfolioChanged();
      await loadRecords();
    } catch (err) {
      if (err instanceof PurchaseNotFoundError) {
        // 기록이 이미 없다(다른 기기·웹에서 삭제 등). 계좌 선택은 건드리지 않고 목록만 새로고침한다.
        setError("이미 삭제되었거나 없는 기록입니다. 목록을 새로 불러왔습니다.");
        notifyPortfolioChanged();
        await loadRecords();
        return;
      }
      if (await handleAuthErrors(err, session.token)) return;
      // 409는 서버 문구(보유 종목 편집에서 수정하라는 안내 포함)를 그대로 보여준다.
      setError(err instanceof Error ? err.message : "매수 기록을 삭제하지 못했습니다.");
    } finally {
      submitLock.current = false;
      setDeletingId(null);
    }
  };

  const confirmDelete = (record: PurchaseRecord) => {
    confirmDestructive({
      title: "기록 삭제",
      message: `${record.date} ${recordMoney(record.totalSpentDec, record.currency, record.totalSpent)} 매수 기록을 삭제할까요? 보유 수량과 원가가 이 기록 입력 전 상태로 되돌아갑니다.`,
      confirmText: "삭제",
      onConfirm: () => void performDelete(record),
    });
  };

  // 원화 매수의 기록 금액 미리보기(기존 동작). 외화 매수는 앱에서 곱하지 않는다 — 서버가 체결금액을 정한다.
  const total = foreign ? 0 : (parsePositiveInt(quantity) ?? 0) * (parsePositiveInt(price) ?? 0);

  return (
    <AppShell refreshing={isLoading} onRefresh={refresh}>
      <EmojiLine emoji="📝" size="sm">이미 한 거래를 기록합니다. 주문이 실행되지 않습니다.</EmojiLine>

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
          clearError("holding");
        }}
        error={errors.holding}
      />
      {/* 종목이 없는 계좌는 위의 빈 상태(종목 추가)만 보인다 — 고를 종목이 없는데 입력칸·저장 버튼을 두지 않는다. */}
      {noHoldings ? null : (
        <>
          {foreignBlocked ? <Notice tone="caution">해외 종목 입력이 아직 열리지 않았습니다. 이 종목의 매수 기록은 웹이나 다음 앱 버전에서 남길 수 있습니다.</Notice> : null}
          {foreign && !foreignBlocked ? (
            <ForeignFields
              currencyCode={currencyCode}
              minorUnit={currencyInfo?.minorUnit ?? null}
              quantity={quantity}
              price={price}
              date={date}
              fxRate={fxRate}
              fxSource={fxSource}
              settled={settled}
              fee={fee}
              errors={errors}
              token={session?.token ?? null}
              onQuantity={(t) => { setQuantity(t); clearError("quantity"); }}
              onPrice={(t) => { setPrice(t); clearError("price"); }}
              onDate={(t) => { if (t !== date) clearLoadedFx(); setDate(t); clearError("date"); }}
              onFxRate={(t, src, loadedFor) => { setFx(t, src, loadedFor); clearError("fxRate"); }}
              onSettled={(t) => { setSettled(t); clearError("settled"); }}
              onFee={(t) => { setFee(t); clearError("fee"); }}
              onAuthError={handleAuthErrors}
            />
          ) : null}
          {foreign ? null : (
          <>
          <TextField
            label="수량(주)"
            inputMode="numeric"
            keyboardType="number-pad"
            placeholder="예: 10"
            onChangeText={(text) => {
              setQuantity(text);
              clearError("quantity");
            }}
            value={quantity}
            error={errors.quantity}
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => priceRef.current?.focus()}
          />
          <TextField
            ref={priceRef}
            label="단가(원)"
            inputMode="numeric"
            keyboardType="number-pad"
            placeholder="예: 10000"
            onChangeText={(text) => {
              setPrice(text);
              clearError("price");
            }}
            value={price}
            error={errors.price}
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => dateRef.current?.focus()}
          />
          <DateField
            ref={dateRef}
            label="거래일"
            value={date}
            onChange={(next) => {
              setDate(next);
              clearError("date");
            }}
            error={errors.date}
            returnKeyType="done"
            onSubmitEditing={handleSubmit}
          />
          </>
          )}
          {total > 0 ? <Text style={type.number}>기록 금액 {formatKRWFull(total)}</Text> : null}
          {error ? <FormError>{error}</FormError> : null}
          {done ? <StatusMessage>{done}</StatusMessage> : null}
          {foreignBlocked ? null : <Button label="기록 저장" busy={isSubmitting} busyLabel="저장 중" disabled={deletingId !== null} onPress={handleSubmit} />}

          <Card title="최근 매수 기록">
            {recordsError ? <FormError>{recordsError}</FormError> : null}
            {records.length === 0 && !recordsError ? <EmojiLine emoji="🛒" size="sm">아직 기록이 없습니다.</EmojiLine> : null}
            <Rows>
              {records.map((record) => (
                <View key={record.id} style={styles.recordRow}>
                  <View style={styles.recordMain}>
                    <Text style={type.number}>
                      {record.date} · {recordMoney(record.totalSpentDec, record.currency, record.totalSpent)}
                    </Text>
                    {record.items.map((item, index) =>
                      item.currency && item.currency !== base ? (
                        <View key={`${record.id}-${index}`}>
                          <Text style={[type.caption, styles.tabular]}>
                            {`${item.name} ${item.quantityDec ? formatDecimal(item.quantityDec) : "?"}주 × ${recordMoney(item.priceDec, item.currency, item.price)}`}
                          </Text>
                          <Text style={[type.caption, styles.tabular]}>
                            {[
                              item.fxRate ? `거래 환율 ${formatFxRate(item.fxRate, item.currency)}` : "거래 환율 모름",
                              item.settledKrw ? `결제 ${formatKRWFull(Number(item.settledKrw))}` : "원화 결제액 모름",
                              item.fee ? `수수료 ${formatMoney(item.fee, item.currency, summary?.currencies, base)}` : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </Text>
                        </View>
                      ) : (
                        <Text key={`${record.id}-${index}`} style={[type.caption, styles.tabular]}>
                          {item.name} {item.quantity.toLocaleString("ko-KR")}주 × {formatKRWFull(item.price)}
                        </Text>
                      )
                    )}
                  </View>
                  <Button
                    label="삭제"
                    // 목록의 삭제는 잉크색 테두리 버튼 — 빨강은 손익(이익)과 겹치므로 확인 단계(대화상자)에만 쓴다.
                    variant="secondary"
                    compact
                    accessibilityLabel={`${record.date} ${recordMoney(record.totalSpentDec, record.currency, record.totalSpent)} 매수 기록 삭제`}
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

/** 외화 매수 입력칸: 소수 수량(8자리), 원본 통화 단가(서버 자릿수), 거래일, 거래 당시 환율(불러오기), 원화 결제액·수수료(선택). */
function ForeignFields(props: {
  currencyCode: string;
  minorUnit: number | null;
  quantity: string;
  price: string;
  date: string;
  fxRate: string;
  fxSource: FxSource;
  settled: string;
  fee: string;
  errors: Errors;
  token: string | null;
  onQuantity: (t: string) => void;
  onPrice: (t: string) => void;
  onDate: (t: string) => void;
  onFxRate: (t: string, source: FxSource, loadedFor: FxLoadedFor) => void;
  onSettled: (t: string) => void;
  onFee: (t: string) => void;
  onAuthError: (err: unknown, sentToken: string) => Promise<boolean>;
}) {
  const code = props.currencyCode;
  const digits = props.minorUnit;
  return (
    <>
      <Text style={type.caption}>{`해외 종목(${code}) — 금액은 ${code}로 적습니다. 한 기록에는 이 종목 하나만 들어갑니다.`}</Text>
      <TextField
        label="수량(주)"
        info={`소수 ${FOREIGN_QUANTITY_DECIMALS}자리까지 적을 수 있습니다(소수점 매수).`}
        inputMode="decimal"
        keyboardType="decimal-pad"
        placeholder="예: 0.5"
        value={props.quantity}
        onChangeText={props.onQuantity}
        error={props.errors.quantity}
      />
      <TextField
        label={`단가(${code})`}
        info={digits === null ? undefined : `${code} 기준 1주 가격입니다. 소수 ${digits}자리까지.`}
        inputMode="decimal"
        keyboardType="decimal-pad"
        placeholder="예: 210.5"
        value={props.price}
        onChangeText={props.onPrice}
        error={props.errors.price}
      />
      <DateField label="거래일" value={props.date} onChange={props.onDate} error={props.errors.date} />
      <FxRateField
        key={`${code}|${props.date.trim()}`}
        label="거래 당시 환율(원)"
        currency={code}
        date={props.date}
        token={props.token}
        value={props.fxRate}
        source={props.fxSource}
        onChange={props.onFxRate}
        error={props.errors.fxRate}
        onAuthError={props.onAuthError}
      />
      <TextField
        label="실제 원화 결제액(원)"
        info="증권사 거래내역에 나온 원화 결제 금액입니다. 모르면 비워 두세요 — 수수료·기타가 '알 수 없음'으로 보입니다."
        inputMode="numeric"
        keyboardType="number-pad"
        placeholder="선택"
        value={props.settled}
        onChangeText={props.onSettled}
        error={props.errors.settled}
      />
      <TextField
        label={`수수료(${code})`}
        inputMode="decimal"
        keyboardType="decimal-pad"
        placeholder="선택"
        value={props.fee}
        onChangeText={props.onFee}
        error={props.errors.fee}
      />
    </>
  );
}

const styles = StyleSheet.create({
  recordRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.md, paddingVertical: spacing.sm },
  recordMain: { flex: 1, gap: 2 },
  tabular: { fontVariant: ["tabular-nums"] },
});
