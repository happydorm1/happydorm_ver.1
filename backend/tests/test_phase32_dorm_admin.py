"""2026-12-02 관리자 › 기숙사 관리 — 기숙사 기본정보·SPC·담당자·입금계좌 수정(감사로그), 삭제한 기숙사의 SPC는 목록에서 숨김."""
import uuid

from _helpers import admin_headers, client, make_org


def _row(h, dorm):
    return next(x for x in client.get("/api/v1/dormitories/admin-list", headers=h).json() if x["id"] == dorm)


def test_admin_can_edit_dormitory_info_spc_and_account():
    h = admin_headers()
    spc, dorm = make_org(h)
    spc2 = client.post("/api/v1/spc", json={"spc_name": f"S2-{uuid.uuid4().hex[:6]}"}, headers=h).json()["id"]
    va = f"7{uuid.uuid4().int % 10**11:011d}"
    r = client.put(f"/api/v1/dormitories/{dorm}", json={
        "dormitory_name": "새이름 행복기숙사(연합)", "school_name": "새학교", "project_type": "행복기숙사(연합)", "spc_id": spc2,
        "bank_name": "신한은행", "virtual_account": va, "account_holder": "한국사학진흥재단", "reason": "SPC 변경"}, headers=h)
    assert r.status_code == 200, r.text
    row = _row(h, dorm)
    assert row["dormitory_name"] == "새이름 행복기숙사(연합)" and row["spc_id"] == spc2 and row["project_type"] == "행복기숙사(연합)"
    assert row["virtual_account"] == va and row["account_holder"] == "한국사학진흥재단" and row["bank_name"] == "신한은행"
    # 안내문 입금계좌에도 반영
    acc = client.get(f"/api/v1/dormitories/{dorm}/account", headers=h).json()
    assert acc["uses_common"] is False
    # 감사로그(계좌번호는 끝 4자리만)
    logs = client.get("/api/v1/admin/audit-logs", params={"table_name": "dormitory", "limit": 50}, headers=h).json()
    mine = {x["field"]: x for x in logs if x["record_id"] == dorm}
    assert mine["spc_id"]["reason"] == "SPC 변경" and mine["virtual_account"]["after"] == "****" + va[-4:]

    # 계좌 지우기 — 빈 값
    assert client.put(f"/api/v1/dormitories/{dorm}", json={"bank_name": "", "virtual_account": "", "account_holder": ""}, headers=h).status_code == 200
    row = _row(h, dorm)
    assert row["virtual_account"] is None and row["account_holder"] is None
    # 검증: 빈 이름, 없는 SPC, 예금주만
    assert client.put(f"/api/v1/dormitories/{dorm}", json={"dormitory_name": " "}, headers=h).status_code == 422
    assert client.put(f"/api/v1/dormitories/{dorm}", json={"spc_id": str(uuid.uuid4())}, headers=h).status_code == 422
    assert client.put(f"/api/v1/dormitories/{dorm}", json={"account_holder": "x"}, headers=h).status_code == 422


def test_virtual_account_conflict_and_status_change():
    h = admin_headers()
    _, d1 = make_org(h)
    _, d2 = make_org(h)
    va = f"8{uuid.uuid4().int % 10**11:011d}"
    assert client.put(f"/api/v1/dormitories/{d1}", json={"virtual_account": va}, headers=h).status_code == 200
    r = client.put(f"/api/v1/dormitories/{d2}", json={"virtual_account": va}, headers=h)
    assert r.status_code == 422 and "이미 등록" in r.json()["detail"]
    # 같은 기숙사에 같은 번호 다시 저장은 괜찮다
    assert client.put(f"/api/v1/dormitories/{d1}", json={"virtual_account": va, "bank_name": "농협"}, headers=h).status_code == 200
    assert client.put(f"/api/v1/dormitories/{d1}", json={"status": "CLOSED"}, headers=h).status_code == 200
    assert _row(h, d1)["status"] == "CLOSED"


def test_spc_of_deleted_dormitory_is_hidden_and_returns_on_restore():
    h = admin_headers()
    spc, dorm = make_org(h)
    empty = client.post("/api/v1/spc", json={"spc_name": f"빈-{uuid.uuid4().hex[:6]}"}, headers=h).json()["id"]
    ids = lambda: {s["id"] for s in client.get("/api/v1/spc", headers=h).json()}
    assert spc in ids() and empty in ids()          # 기숙사가 아직 없는 새 SPC도 보인다
    rec = client.post(f"/api/v1/admin/delete/dormitories/{dorm}", json={"reason": "정리"}, headers=h).json()
    assert spc not in ids() and empty in ids()
    assert client.post(f"/api/v1/admin/deletions/{rec['id']}/restore", headers=h).status_code == 200
    assert spc in ids()
