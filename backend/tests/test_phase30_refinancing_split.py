"""
Phase 30 (2026-12-01) 대환대출 재설계 — 대환 전·후 원리금 테이블을 별도 차입금으로 관리.
전액: 기존 차입금 대환일까지 + '대환 이관' → 상환종료(대환), 신규 차입금 '배정일-재원약칭-번호'(표기 '공자 대환').
일부: 기존 차입금은 대환금액만 이관하고 남은 회차를 줄어든 잔액으로 재계산(표기 '대환대출'), 신규 차입금 '공자 일부 대환'.
"""
from _helpers import admin_headers, client, make_loan, refs


def _terms(h, *, cycle="SEMIANNUAL", method="EQUAL_PAYMENT", start="2025-08-31", months=60, **extra):
    _, cyc, mth = refs(h)
    return {"repay_cycle_code_id": cyc[cycle]["id"], "repay_method_code_id": mth[method]["id"],
            "principal_repay_start_date": start, "repay_period_months": months, "interest_rounding": "ROUNDDOWN10", **extra}


def _refi(h, loan_id, funds, **kw):
    body = {"refi_type": "FULL", "event_date": "2024-05-31", "new_fund_id": funds["주택도시기금"]["id"],
            "new_annual_rate": "1.745", "new_loan": _terms(h)}
    body.update(kw)
    return client.post(f"/api/v1/loans/{loan_id}/events/refinancing", json=body, headers=h)


def _rows(h, loan_id):
    return client.get(f"/api/v1/loans/{loan_id}/schedule", headers=h).json()["rows"]


def test_full_refinancing_closes_old_loan_and_creates_new_loan():
    h = admin_headers()
    loan_id, dorm, funds = make_loan(h)          # 공자 1억, 분기 원금균등 2023-05-31 ~ 60개월
    r = _refi(h, loan_id, funds)
    assert r.status_code == 201, r.text
    rows = _rows(h, loan_id)
    assert max(x["due_date"] for x in rows) == "2024-05-31"          # 대환일 뒤 회차는 없어진다
    out = rows[-1]
    assert out["row_type"] == "REFINANCE_OUT" and out["balance_after"] == 0 and out["interest_amount"] == 0
    balance = out["balance_before"]
    assert out["principal_amount"] == balance == 100_000_000 - 100_000_000 // 20 * 5

    old = client.get(f"/api/v1/loans/{loan_id}", headers=h).json()
    assert old["status"] == "REFINANCED_OUT" and old["fund_id"] == funds["공공자금관리기금"]["id"]   # 기존 재원은 그대로
    assert len(old["refinanced_to"]) == 1
    new_id = old["refinanced_to"][0]["id"]
    new = client.get(f"/api/v1/loans/{new_id}", headers=h).json()
    assert new["loan_code"].startswith("2024-05-31-주택-") and len(new["loan_code"]) == len("2024-05-31-주택-00")
    assert new["assigned_amount"] == balance and new["assigned_date"] == "2024-05-31"
    assert new["fund_id"] == funds["주택도시기금"]["id"] and new["dormitory_id"] == dorm
    assert new["refinance_label"] == "공자 대환" and new["refinanced_from_code"] == old["loan_code"]
    assert float(new["rate_history"][0]["annual_rate"]) == 1.745
    nrows = _rows(h, new_id)
    assert nrows and nrows[-1]["balance_after"] == 0 and sum(x["principal_amount"] for x in nrows) == balance

    # 기존 차입금 검증: 원금 합계(대환 이관 포함) = 배정금액, 최종 잔액 0
    ver = client.get(f"/api/v1/loans/{loan_id}/schedule/verification", headers=h).json()
    checks = {c["no"]: c["status"] for c in ver["checks"]}
    assert checks[1] == "PASS" and checks[2] == "PASS", ver

    # 대환 이관 원금은 상환예정액(안내·수납)에 들어가지 않는다 — 2024-05-31에는 정기 원리금만
    regular = [x for x in rows if x["due_date"] == "2024-05-31" and x["row_type"] != "REFINANCE_OUT"]
    cmp = client.get(f"/api/v1/loans/{loan_id}/schedule/compare", params={"from_version": 1, "to_version": 2}, headers=h).json()
    ch = {c["due_date"]: c for c in cmp["changes"]}
    assert "2024-05-31" not in ch or ch["2024-05-31"]["to"]["principal"] == sum(x["principal_amount"] for x in regular)
    assert cmp["to_version"]["total_transfer"] == balance

    # 두 번째 대환은 같은 앞부분 코드 → 번호 증가
    loan2, _, _ = make_loan(h, dorm=dorm)
    r = _refi(h, loan2, funds)
    assert r.status_code == 201, r.text
    code2 = client.get(f"/api/v1/loans/{loan2}", headers=h).json()["refinanced_to"][0]["loan_code"]
    assert code2.startswith("2024-05-31-주택-") and code2 != new["loan_code"]


def test_partial_refinancing_recalculates_remaining_and_keeps_history():
    h = admin_headers()
    loan_id, _, funds = make_loan(h)
    r = _refi(h, loan_id, funds, refi_type="PARTIAL", converted_amount=30_000_000)
    assert r.status_code == 201, r.text
    rows = _rows(h, loan_id)
    v1 = client.get(f"/api/v1/loans/{loan_id}/schedule/versions", headers=h).json()
    assert [v["version_no"] for v in v1] == [1, 2]                     # 이력 관리(V1 보존)
    out = next(x for x in rows if x["row_type"] == "REFINANCE_OUT")
    assert out["principal_amount"] == 30_000_000 and out["balance_after"] == 75_000_000 - 30_000_000
    after = [x for x in rows if x["due_date"] > "2024-05-31"]
    # 남은 15회차 날짜 그대로, 회차당 원금 = 4,500만 / 15
    assert len({x["due_date"] for x in after}) == 15
    assert {x["principal_amount"] for x in after if x["installment_no"]} == {3_000_000}
    assert rows[-1]["balance_after"] == 0
    old = client.get(f"/api/v1/loans/{loan_id}", headers=h).json()
    assert old["status"] == "ACTIVE" and old["refinance_label"] == "대환대출"
    new = client.get(f"/api/v1/loans/{old['refinanced_to'][0]['id']}", headers=h).json()
    assert new["assigned_amount"] == 30_000_000 and new["refinance_label"] == "공자 일부 대환"

    bad = _refi(h, loan_id, funds, refi_type="PARTIAL", converted_amount=999_000_000, event_date="2024-08-31")
    assert bad.status_code == 422 and "전액 대환" in bad.json()["detail"]


def test_mid_period_refinancing_settles_interest_to_event_date():
    h = admin_headers()
    loan_id, _, funds = make_loan(h)
    r = _refi(h, loan_id, funds, event_date="2024-04-15", new_loan=_terms(h, start="2025-10-31"))
    assert r.status_code == 201, r.text
    rows = _rows(h, loan_id)
    stub = [x for x in rows if x["due_date"] == "2024-04-15" and x["row_type"] != "REFINANCE_OUT"]
    assert len(stub) == 1 and stub[0]["interest_calc_start"] == "2024-02-29" and stub[0]["days"] == 46
    assert stub[0]["interest_amount"] == round(80_000_000 * 0.03 * 46 / 365)
    assert rows[-1]["row_type"] == "REFINANCE_OUT" and rows[-1]["principal_amount"] == 80_000_000


def test_refinancing_requires_new_loan_terms():
    h = admin_headers()
    loan_id, _, funds = make_loan(h)
    r = _refi(h, loan_id, funds, new_loan=None)
    assert r.status_code == 422 and "신규 차입금" in r.json()["detail"]
    r = _refi(h, loan_id, funds, new_loan=_terms(h, start="2024-05-31"))
    assert r.status_code == 422 and "원금상환시작일" in r.json()["detail"]
    # 실패해도 기존 차입금은 그대로(V1만)
    assert len(client.get(f"/api/v1/loans/{loan_id}/schedule/versions", headers=h).json()) == 1


def test_cancel_and_delete_restore_old_loan_and_hide_new_loan():
    h = admin_headers()
    loan_id, _, funds = make_loan(h)
    assert _refi(h, loan_id, funds).status_code == 201
    old = client.get(f"/api/v1/loans/{loan_id}", headers=h).json()
    new_id, code = old["refinanced_to"][0]["id"], old["refinanced_to"][0]["loan_code"]
    ev = client.get(f"/api/v1/loans/{loan_id}/events", headers=h).json()[-1]
    assert ev["detail"]["new_loan_code"] == code

    r = client.post(f"/api/v1/loans/{loan_id}/events/{ev['id']}/cancel", json={"reason": "대환 철회"}, headers=h)
    assert r.status_code == 200, r.text
    old = client.get(f"/api/v1/loans/{loan_id}", headers=h).json()
    assert old["status"] == "ACTIVE" and old["refinanced_to"] == [] and old["refinance_label"] is None
    assert client.get(f"/api/v1/loans/{new_id}", headers=h).status_code == 404
    assert max(x["due_date"] for x in _rows(h, loan_id)) == "2028-02-29"    # 원래 테이블 복원

    # 다시 대환 → 같은 코드를 다시 쓸 수 있다(숨긴 차입금은 코드를 비움)
    assert _refi(h, loan_id, funds).status_code == 201
    old = client.get(f"/api/v1/loans/{loan_id}", headers=h).json()
    assert old["refinanced_to"][0]["loan_code"] == code
    new_id = old["refinanced_to"][0]["id"]
    ev = client.get(f"/api/v1/loans/{loan_id}/events", headers=h).json()[-1]

    # 이벤트 삭제 → 신규 차입금 숨김, 기존 진행중 / 복구 → 다시 상환종료(대환) + 신규 차입금 복귀
    r = client.post(f"/api/v1/admin/delete/events/{ev['id']}", json={"reason": "잘못 등록"}, headers=h)
    assert r.status_code in (200, 201), r.text
    rec = r.json()
    assert client.get(f"/api/v1/loans/{loan_id}", headers=h).json()["status"] == "ACTIVE"
    assert client.get(f"/api/v1/loans/{new_id}", headers=h).status_code == 404
    r = client.post(f"/api/v1/admin/deletions/{rec['id']}/restore", headers=h)
    assert r.status_code == 200, r.text
    assert client.get(f"/api/v1/loans/{loan_id}", headers=h).json()["status"] == "REFINANCED_OUT"
    assert client.get(f"/api/v1/loans/{new_id}", headers=h).json()["loan_code"] == code


def test_dashboard_does_not_double_count_refinanced_principal():
    h = admin_headers()
    loan_id, dorm, funds = make_loan(h)
    before = client.get("/api/v1/dashboard", params={"dormitory_id": dorm, "as_of": "2024-06-30"}, headers=h).json()
    assert _refi(h, loan_id, funds, refi_type="PARTIAL", converted_amount=30_000_000).status_code == 201
    after = client.get("/api/v1/dashboard", params={"dormitory_id": dorm, "as_of": "2024-06-30"}, headers=h).json()
    assert after["kpis"]["total_assigned"] == before["kpis"]["total_assigned"] == 100_000_000
    assert after["kpis"]["total_remaining_principal"] == before["kpis"]["total_remaining_principal"]
    rows = {x["loan_id"]: x for x in after["loans"]}
    assert rows[loan_id]["refinanced_amount"] == 30_000_000 and rows[loan_id]["refinance_label"] == "대환대출"
