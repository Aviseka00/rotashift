from datetime import date
import uuid

import pytest


@pytest.mark.parametrize("role", ["employee", "manager", "admin"])
def test_summary_is_available_to_each_role_and_keeps_department_scope(
    client, require_mongo, admin_headers, role
):
    departments = client.get("/api/departments").json()["departments"]
    own, other = departments[:2]
    headers = admin_headers
    if role != "admin":
        employee_id = f"SUMMARY-{uuid.uuid4().hex[:10]}"
        password = "summary-test-pass-9x"
        created = client.post(
            "/api/users",
            headers=admin_headers,
            json={
                "employee_id": employee_id,
                "password": password,
                "full_name": "Summary Test",
                "department_id": own["id"],
                "role": role,
            },
        )
        assert created.status_code in (200, 201), created.text
        login = client.post(
            "/api/auth/login", json={"employee_id": employee_id, "password": password}
        )
        assert login.status_code == 200, login.text
        headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    day = date.today().isoformat()
    response = client.get(
        "/api/shifts/manpower-summary",
        headers=headers,
        params={"start": day, "end": day, "department_id": other["id"]},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["department_name"] == (other if role == "admin" else own)["name"]
    assert body["dates"] == [day]
    assert len(body["summary"]) == 1
    counts = body["summary"][0]["counts"]
    assert body["summary"][0]["total"] == sum(counts.values())
