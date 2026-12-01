"""2026-11-29: 기숙사 입금계좌 — 입금 식별정보에 '은행' 추가, 기숙사 등록 때 은행·가상계좌번호·예금주를 함께."""
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tests._helpers import admin_headers, client  # noqa: E402


def _spc(h):
    return client.post("/api/v1/spc", json={"spc_name": f"S{uuid.uuid4().hex[:6]}"}, headers=h).json()["id"]


def _ident(h, dorm_id):
    return next(x for x in client.get("/api/v1/deposits/dorm-idents", headers=h).json() if x["id"] == dorm_id)


def test_create_dormitory_with_account_and_ident_bank():
    h = admin_headers()
    run = uuid.uuid4().hex[:6]
    va = f"790-{run[:4].replace('a', '1').replace('b', '2').replace('c', '3').replace('d', '4').replace('e', '5').replace('f', '6')}12-34-{uuid.uuid4().int % 1000:03d}"
    r = client.post("/api/v1/dormitories", headers=h, json={
        "dormitory_name": f"계좌-{run}", "school_name": "계좌대", "spc_id": _spc(h),
        "bank_name": "NH농협은행", "virtual_account": va, "account_holder": "한국사학진흥재단"})
    assert r.status_code == 201, r.text
    assert "virtual_account" not in r.json() and "bank_account" not in r.json()      # 응답에 계좌 안 실림
    did = r.json()["id"]
    i = _ident(h, did)
    assert (i["bank_name"], i["virtual_account"]) == ("NH농협은행", va)
    acc = client.get(f"/api/v1/dormitories/{did}/account", params={"full": "true"}, headers=h).json()
    assert acc["account_holder"] == "한국사학진흥재단" and acc["uses_common"] is False
    assert acc["bank_account"].replace(" ", "").endswith(va.replace(" ", "")) or "*" in acc["bank_account"]

    # 같은 번호(은행이 달라도)는 다른 기숙사에 등록 불가 — 입금내역 파일엔 은행 칸이 없어 번호로만 구분
    r = client.post("/api/v1/dormitories", headers=h, json={
        "dormitory_name": f"계좌2-{run}", "school_name": "계좌대", "spc_id": _spc(h), "bank_name": "KB국민은행",
        "virtual_account": va.replace("-", "")})
    assert r.status_code == 422 and "이미 등록" in r.text
    # 예금주만 있고 계좌번호가 없으면 거부, 아무것도 없으면 예전처럼 등록
    r = client.post("/api/v1/dormitories", headers=h, json={
        "dormitory_name": f"계좌3-{run}", "school_name": "계좌대", "spc_id": _spc(h), "account_holder": "재단"})
    assert r.status_code == 422
    r = client.post("/api/v1/dormitories", headers=h, json={"dormitory_name": f"계좌4-{run}", "school_name": "계좌대", "spc_id": _spc(h)})
    assert r.status_code == 201
    assert client.get(f"/api/v1/dormitories/{r.json()['id']}/account", headers=h).json()["uses_common"] is True

    # 식별정보 수정에서 은행 바꾸기 / bank_name 없이 보내면(예전 화면) 은행은 그대로
    r = client.put(f"/api/v1/deposits/dorm-idents/{did}", headers=h,
                   json={"bank_name": "IBK기업은행", "virtual_account": va, "customer_key": None, "payer_names": []})
    assert r.status_code == 200 and _ident(h, did)["bank_name"] == "IBK기업은행"
    client.put(f"/api/v1/deposits/dorm-idents/{did}", headers=h, json={"virtual_account": va, "customer_key": None, "payer_names": []})
    assert _ident(h, did)["bank_name"] == "IBK기업은행"


def test_migration_dorm_sheet_account_columns():
    """이관 양식 '기숙사' 시트 맨 끝 은행·가상계좌번호·예금주(선택)."""
    import io
    from openpyxl import load_workbook
    from tests.test_phase19_migration import _book, _find_loan, _loan_row, _send, _template
    h = admin_headers()
    heads = [c.value for c in _template(h)["기숙사"][1]]
    assert heads[-3:] == ["은행", "가상계좌번호", "예금주"]
    run = uuid.uuid4().hex[:6]
    va = f"791-{uuid.uuid4().int % 10**8:08d}-{uuid.uuid4().int % 1000:03d}"

    def book(dorm_rows, loan_rows):
        wb = load_workbook(io.BytesIO(_book(h, [r[:5] for r in dorm_rows], loan_rows)))
        for i, r in enumerate(dorm_rows, start=2):
            for j, val in enumerate(r[5:], start=6):
                wb["기숙사"].cell(i, j, val)
        buf = io.BytesIO(); wb.save(buf)
        return buf.getvalue()

    dorm = f"계좌이관-{run}"
    r = _send(h, book([[dorm, "이관대", f"SPC-{run}", None, None, "NH농협은행", va, "한국사학진흥재단"]],
                      [_loan_row(dorm, f"BA-{run}")]), action="apply", mark_paid=False)
    assert r.status_code == 200 and r.json()["stats"].get("dorm_accounts") == 1, r.text
    did = client.get(f"/api/v1/loans/{_find_loan(h, f'BA-{run}')['id']}", headers=h).json()["dormitory_id"]
    i = _ident(h, did)
    assert (i["bank_name"], i["virtual_account"]) == ("NH농협은행", va)
    acc = client.get(f"/api/v1/dormitories/{did}/account", headers=h).json()
    assert acc["account_holder"] == "한국사학진흥재단" and acc["uses_common"] is False

    # 같은 번호를 다른 기숙사에 → 오류 / 예금주만 → 오류 / 시트 안 중복 → 오류
    r = _send(h, book([[f"{dorm}x", "이관대", f"SPC-{run}", None, None, "KB국민은행", va.replace("-", ""), None]],
                      [_loan_row(f"{dorm}x", f"BA-{run}-x")]))
    assert "이미 등록" in r.text
    r = _send(h, book([[f"{dorm}y", "이관대", f"SPC-{run}", None, None, None, None, "재단"]], [_loan_row(f"{dorm}y", f"BA-{run}-y")]))
    assert "예금주를 넣으려면" in r.text
    va2 = f"792-{uuid.uuid4().int % 10**8:08d}"
    r = _send(h, book([[f"{dorm}z1", "이관대", f"SPC-{run}", None, None, None, va2, None],
                       [f"{dorm}z2", "이관대", f"SPC-{run}", None, None, None, va2, None]], [_loan_row(f"{dorm}z1", f"BA-{run}-z")]))
    assert "같은 가상계좌번호가" in r.text
    # 이미 등록된 기숙사 + 같은 번호 → 그대로 통과(경고만)
    r = _send(h, book([[dorm, "이관대", f"SPC-{run}", None, None, "NH농협은행", va, None]], [_loan_row(dorm, f"BA-{run}-2")]),
              action="apply", mark_paid=False)
    assert r.status_code == 200 and r.json()["ok"], r.text
