# 다중 통화 조회 API 계약 (화면 1단계)

웹·앱 화면이 쓰는 조회 응답에 **필드를 추가만** 한다. 기존 필드의 이름·값은 바뀌지 않는다(구버전 앱은 새 필드를 읽지 않는다).
코드: `src/lib/read-contract.ts`, `src/lib/valuation.ts`(`HoldingValuationFields`). 테스트: `src/test/preflag.db.test.ts` (e), `src/test/api/config.test.ts`.

## 공통 규칙
- 원본 통화 수량·단가·금액·환율은 **Decimal 문자열**(뒤 0 없음, 예 `"2"`, `"210.5"`). 원화 손익은 원 단위 정수 number.
- **null = 알 수 없음.** 0 으로 바꿔 그리지 않는다. (예: 결제액을 모르면 수수료·기타 null, 환율이 없으면 원화 값 null)
- 통화 코드는 응답의 `currency`(또는 `currency_code`) 값을 쓴다. 코드·기호를 앱에 하드코딩하지 않고, 자릿수는 `currencies[].minor_unit` 으로 `Intl.NumberFormat` 을 만든다.
- 외화 보유·기록의 **기존 숫자 필드**(`current_price`, `shares`, `amount`, `quantity`, `total_spent` …)는 지금처럼 `null` 일 수 있다(외화 값은 옛 정수 컬럼으로 표현하지 않는다). 외화 값은 새 필드에서 읽는다.
- 원화 보유·기록은 새 필드도 원화 값(`currency: "KRW"`, 환율 손익·수수료·기타 0)이다.

## GET /api/config (신규, 인증 필요)
```json
{ "foreign_writes_enabled": false, "base_currency": "KRW",
  "currencies": [{ "code": "KRW", "minor_unit": 0, "name": "대한민국 원", "symbol": "₩" },
                 { "code": "USD", "minor_unit": 2, "name": "미국 달러", "symbol": "$" }] }
```
- `foreign_writes_enabled`: 서버 환경변수 `FOREIGN_WRITES_ENABLED` + `holdings.shares` 가 NULL 허용이거나 컬럼이 없는지(구조 기반 — 0003 적용 뒤·0006/0007 뒤 모두 true, NOT NULL 이면 false). **false 면 외화 입력 화면(해외 종목 등록·USD 매수·소수 수량·배당 세전/세후)을 숨긴다.**

## GET /api/holdings — 행마다 추가
| 필드 | 뜻 |
|---|---|
| `currency` | 보유 통화 |
| `instrument_id` | 해외 종목 마스터 id(국내 종목 null) |
| `valuation` | `HoldingValuationFields` (아래). 평가하지 못한 행은 null |

`valuation`:
| 필드 | 뜻 |
|---|---|
| `currency_code` | 보유 통화 |
| `shares_dec`, `current_price_original`, `avg_price_original`, `market_value_original`, `total_cost_original` | 원본 통화 수량·현재가·평단·평가액·원가(문자열). 평단은 원가 수량 0 이면 null |
| `market_value_krw`, `cost_krw` | 원화 평가액·원가(문자열, 반올림 전). 환율 없으면 null |
| `cost_krw_basis` | 원화 원가 기준: `original`(원화) / `settled`(실제 결제액 합) / `trade_fx`(결제액이 없을 때 거래 당시 환율 원가 — 손익 = 주가 + 환율, 수수료·기타 null) / `current_fx`(결제액·거래 당시 환율 원가 모두 없을 때 원본 원가 × 현재 환율 — 환율 손익 null) |
| `price_pnl_krw` | 주가 손익 (q·P − C)·R |
| `fx_pnl_krw` | 환율 손익 C·R − Cb. 거래 당시 환율을 모르면 null |
| `fee_other_krw` | 수수료·기타 K − Cb (+면 비용). 결제액이나 거래 당시 환율을 모르면 null |
| `cost_at_trade_fx_krw` | 거래 당시 환율 원가 Cb(문자열) |
| `fx_rate`, `fx_status`, `fx_as_of`, `fx_is_stale` | 평가 환율, 상태 `base`/`fresh`/`stored`/`unavailable`, 기준 시각(ISO 또는 고시일), 오래됨 여부 |
| `valuation_included` | false = 환율이 없어 원화 합계에서 뺀 보유 |

손익 = `price_pnl_krw + fx_pnl_krw − fee_other_krw` (결제액을 아는 경우).

## GET /api/dividends — 행마다 추가
| 필드 | 뜻 |
|---|---|
| `currency` | 배당 통화 |
| `amount_dec` | 원본 금액(세후가 있으면 세후, 없으면 세전, 옛 행은 옛 금액) |
| `basis` | `unknown`(모름) / `gross`(세전) / `net`(세후) |
| `gross_amount`, `withholding_tax`, `net_amount` | 세전·원천징수·세후. 적지 않은 값은 null(계산해 채우지 않는다) |
| `pay_fx_rate`, `received_krw` | 지급일 환율, 실제 원화 입금액. 모르면 null |
| `source` | `manual` / `auto_etf` / `import` / null(0002 이전) |
| `amount_krw` | 원화 금액. 외화는 입금액 → 지급일 환율 → 현재 환율 순. 셋 다 없으면 null |
| `amount_krw_basis` | `original` / `received` / `pay_fx` / `current_fx` / null |

## GET /api/purchases — 추가
- 기록: `currency`, `total_spent_dec`
- `purchase_items[]`: `currency`, `quantity_dec`, `price_dec`, `amount_dec`, `fx_rate`(거래 당시 환율), `settled_krw`(실제 원화 결제액), `fee`(원본 통화), `fx_source`(`user`/`broker`/`naver_daily`). 모르면 null.
- (이미 있음) `fx_missing`: 매수 후 평가액이 환율 없는 외화 보유를 뺀 부분 합계인지.

## GET /api/children/:id/holdings — 행마다 추가
`currency`, `instrument_id`, `shares_dec`, `avg_price_dec`, `current_price_dec`, `valuation`(위와 같은 모양). 자녀 보유는 결제액 기록이 없어 외화의 `fx_pnl_krw`·`fee_other_krw` 는 null, `cost_krw_basis` 는 `current_fx`.

## GET /api/mobile/portfolio-summary — 추가
- 이미 있던 추가 필드(PR4): `baseCurrency`, `totalPricePnL`, `totalFxPnL`, `valuationIncomplete`, `excludedHoldingCount`, `dividendIncomplete`, `fxRates[]`(`currency, rate, status, asOf, isStale`), `holdings[].currencyCode/sharesDec/currentPriceOriginal/avgPriceOriginal/currentValueOriginal/totalCostOriginal/pricePnL/fxPnL/fxRate/fxStatus/fxAsOf/fxIsStale/valuationIncluded`.
- 이번에 추가: `totalFeeOtherPnL`, `holdings[].feeOtherPnL`, `holdings[].costKrwBasis`, `foreignWritesEnabled`, `currencies[]`(`code, minorUnit, name, symbol`).

## 화면 표시 원칙 (사용자 결정)
- 기본은 원화. "원본 통화 보기"는 종목별 원본 통화(원화 종목은 원화, 미국 종목은 USD)로 보인다 — 전체를 달러로 환산하지 않는다.
- 환율이 오래됐으면(`fx_is_stale`) "○월 ○일 환율 기준", 없으면(`unavailable`) "환율 없음", 합계가 부분이면(`valuationIncomplete`/`fx_missing`) "일부 자산 환율 없음".
- 외화 보유가 없으면 새 줄·토글은 보이지 않는다.

## 클라이언트 입력 규칙 (웹·앱 공통 — 교차 리뷰에서 나온 것)
- **requestKey(같은 날 배당 추가 `mode: "add"`)는 재시도마다 새로 만들지 않는다.** 한 번의 입력 작업(폼 열기 ~ 저장 성공·취소) 동안
  같은 키를 쓰고, **저장에 성공했거나 입력값이 바뀌었을 때만** 새 키를 만든다. 응답을 못 받고(네트워크 끊김·타임아웃) 다시 보낼 때
  키가 바뀌면 서버는 다른 요청으로 보고 배당을 한 번 더 만든다. 같은 키 재전송은 서버가 처음 만든 행을 200 으로 돌려준다.
  웹 구현: 마지막으로 보낸 입력의 직렬화 문자열 전체를 기억해 같으면 같은 키, 다르면 새 무작위 키(`crypto.randomUUID`) —
  `src/components/portfolio/foreign-inputs.tsx` `RequestKeyTracker`. 입력값 해시를 키에 쓰지 않는다(충돌하면 다른 입력이 같은 키를 받는다).
  형식은 영문·숫자·`._:-` 1~100자.
- **불러온 환율은 (통화, 날짜)와 함께 기억한다.** "그날 고시 환율 불러오기"로 채운 값(`fx_source: "naver_daily"`)은 매수일·지급일이나
  통화(종목)가 바뀌면 지우고, 저장 직전에 불러온 (통화, 날짜)가 지금 값과 같은지 다시 확인한다(다르면 저장하지 않는다).
  다시 불러온 날짜가 404(고시 없음)·실패면 이전에 불러온 값도 지운다. 조회 응답이 늦게 오면 요청 때의 (통화, 날짜)와 지금 값이 같고
  그 사이 새 조회·직접 입력이 없었을 때만 반영한다(이전 요청은 취소·무시). 사용자가 직접 고친 값은 `fx_source: "user"`(직접 입력)다.
  통화가 바뀌면 직접 입력한 환율도 다른 통화 기준이라 지운다.

## 쓰기(참고, PR #100 계약 그대로)
- 해외 종목: `POST /api/instruments {quoteCode}` → `POST /api/holdings {instrument_id, shares, avg_price, fx_rate?, settled_krw?, fee?, fx_source?}`
- 외화 매수: `POST /api/purchases {date, currency, items:[{holdingId, quantity, price, cost?, fxRate?, settledKrw?, fee?, fxSource?}]}` — 한 기록 안 통화 혼합 금지.
- 배당 세전/세후: `POST /api/dividends {holdingId, date, currency, grossAmount?, withholdingTax?, netAmount?, payFxRate?, receivedKrw?, mode?: "add", requestKey?}`
- 환율 불러오기: `GET /api/fx/rate?base=USD&date=YYYY-MM-DD` — 고시 없으면 404 + `nearest_previous_date`(참고만, 자동 입력 금지).
