/** 은행 이름 고르기 목록(직접 입력도 가능) — 기숙사 입금계좌(가상계좌) 은행 */
export const BANKS = ["NH농협은행", "KB국민은행", "신한은행", "우리은행", "하나은행", "IBK기업은행", "KDB산업은행", "SC제일은행",
  "한국씨티은행", "iM뱅크(대구)", "부산은행", "경남은행", "광주은행", "전북은행", "제주은행", "수협은행", "우체국", "새마을금고", "신협",
  "케이뱅크", "카카오뱅크", "토스뱅크"];

export function BankDatalist({ id }: { id: string }) {
  return <datalist id={id}>{BANKS.map((b) => <option key={b} value={b} />)}</datalist>;
}
