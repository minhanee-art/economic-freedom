import type { HoldingValuationFields } from "@/lib/valuation";

// ============================================
// Database 테이블 타입
// ============================================

export interface Profile {
  id: string;
  email: string;
  display_name: string | null;
  monthly_budget: number;
  last_price_update: string | null;
  created_at: string;
}

export interface Holding {
  id: string;
  user_id: string;
  account_id?: string;
  code: string;
  name: string;
  category: string;       // 주식 | 리츠 | 원자재 | 채권
  sub_category: string;   // 국장 | 배당 | 인도 | 금 등
  current_price: number;
  shares: number;
  target_pct: number;
  expense_ratio: number;
  created_at: string;
  updated_at: string;
  /**
   * getHoldings(설정·비교·기록·시장 화면용)가 채운다. 통화 코드가 기준 통화(KRW)가 아니면 외화 보유이고,
   * 이때 current_price·shares 는 0 이다(옛 컬럼이 null) — 실제 값은 shares_dec·current_price_dec(원본 통화, Decimal 문자열).
   */
  currency_code?: string;
  shares_dec?: string | null;
  current_price_dec?: string | null;
  /**
   * 서버 평가 결과(다중 통화, src/lib/valuation-data.ts 가 채운다). 있으면 current_price 는 기준 통화(원) 환산 단가이고,
   * 원본 통화 값·환율 손익 등은 여기 있다. 직접 DB 에서 읽은 행에는 없다.
   */
  valuation?: HoldingValuationFields;
}

export interface PurchaseRecord {
  id: string;
  user_id: string;
  account_id?: string;
  date: string;
  total_spent: number;
  total_value_after: number;
  /**
   * true = 매수 후 평가액(total_value_after)을 기록할 때 환율이 없어 뺀 외화 보유가 있음(부분 합계).
   * false = 빠진 보유 없음. null = 기록하지 않음(0004 이전 기록·가져오기 기록). 응답에 새로 더한 필드다.
   */
  fx_missing?: boolean | null;
  /** 기록 통화(한 기록 안의 종목은 모두 이 통화). 응답에 새로 더한 필드 */
  currency?: string;
  /** 원본 통화 총 매수 금액(Decimal 문자열) */
  total_spent_dec?: string | null;
  created_at: string;
}

export interface PurchaseItem {
  id: string;
  record_id: string;
  holding_id: string;
  code: string;
  name: string;
  quantity: number;
  price_at_purchase: number;
  cost: number;
  // ── 다중 통화 추가 필드(docs/multi-currency-api.md). 외화 항목의 옛 숫자 필드(quantity 등)는 null 이다 ──
  currency?: string;
  quantity_dec?: string | null;
  price_dec?: string | null;
  amount_dec?: string | null;
  /** 거래 당시 환율. 모르면 null */
  fx_rate?: string | null;
  /** 실제 원화 결제액. 모르면 null */
  settled_krw?: string | null;
  /** 수수료(원본 통화). 모르면 null */
  fee?: string | null;
  fx_source?: string | null;
}

export interface Dividend {
  id: string;
  user_id: string;
  account_id?: string;
  holding_id: string;
  amount: number;
  date: string;
  memo: string | null;
  created_at: string;
}

export interface CostBasis {
  id: string;
  user_id: string;
  account_id?: string;
  holding_id: string;
  total_cost: number;
  total_shares: number;
  updated_at: string;
}

// ============================================
// 화면 표시용 파생 타입
// ============================================

export interface HoldingWithPnL extends Holding {
  total_cost: number;
  avg_price: number;
  current_value: number;
  profit_loss: number;
  profit_loss_pct: number;
  actual_pct: number;     // 실제 비중
  /** 주가 손익(기준 통화). 원화 보유는 profit_loss 와 같다. 환율이 없어 뺀 외화 보유는 null */
  price_pnl_krw?: number | null;
  /** 환율 손익(기준 통화). 원화 보유는 0, null = 알 수 없음 */
  fx_pnl_krw?: number | null;
  /** 수수료·기타(기준 통화, +면 비용). 원화 보유는 0, null = 알 수 없음 */
  fee_other_krw?: number | null;
}

export interface PurchaseRecordWithItems extends PurchaseRecord {
  items: PurchaseItem[];
}

export interface DividendWithHolding extends Dividend {
  holding_name: string;
  holding_code: string;
}

// ============================================
// 자녀 계좌 / 증여 관리 타입
// ============================================

export interface Child {
  id: string;
  user_id: string;
  name: string;
  birth_date: string;
  created_at: string;
}

export type GiftType = "lump" | "installment" | "government_support";

export interface ChildGift {
  id: string;
  child_id: string;
  user_id: string;
  date: string;
  amount: number;
  gift_type: GiftType;
  reported: boolean;
  report_date: string | null;
  memo: string | null;
  created_at: string;
}

export interface ChildHolding {
  id: string;
  child_id: string;
  user_id: string;
  code: string;
  name: string;
  shares: number;
  avg_price: number;
  current_price: number;
  created_at: string;
  updated_at: string;
}
