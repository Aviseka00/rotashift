"""Day-wise @mention tasks — create, list, and tagged-user activity."""

from __future__ import annotations

from datetime import date
import uuid

from fastapi.testclient import TestClient


def _create_user(
    client: TestClient,
    admin_headers: dict[str, str],
    *,
    role: str,
    department_id: str,
    full_name: str | None = None,
) -> tuple[str, str, dict[str, str]]:
    employee_id = f"DT{uuid.uuid4().hex[:10].upper()}"
    password = "day-task-pass-9x"
    created = client.post(
        "/api/users",
        headers=admin_headers,
        json={
            "employee_id": employee_id,
            "password": password,
            "full_name": full_name or f"Day Task {role.title()} {employee_id[-4:]}",
            "department_id": department_id,
            "role": role,
        },
    )
    assert created.status_code == 200, created.text
    login = client.post("/api/auth/login", json={"employee_id": employee_id, "password": password})
    assert login.status_code == 200, login.text
    return employee_id, password, {"Authorization": f"Bearer {login.json()['access_token']}"}


def test_day_tasks_require_mention_and_notify_tagged_user(
    client: TestClient, require_mongo, admin_headers: dict[str, str]
):
    department_id = client.get("/api/departments").json()["departments"][0]["id"]
    author_id, _, author_headers = _create_user(
        client,
        admin_headers,
        role="employee",
        department_id=department_id,
        full_name="Day Task Author Nova",
    )
    target_id, _, target_headers = _create_user(
        client,
        admin_headers,
        role="employee",
        department_id=department_id,
        full_name="Day Task Target Orion",
    )
    today = date.today().isoformat()

    directory = client.get("/api/day-tasks/directory", headers=author_headers)
    assert directory.status_code == 200, directory.text
    people = directory.json().get("users") or []
    assert any(p.get("employee_id") == target_id for p in people)

    rejected = client.post(
        "/api/day-tasks",
        headers=author_headers,
        json={"text": "follow up without tags", "task_date": today},
    )
    assert rejected.status_code == 400, rejected.text

    target = next(p for p in people if p["employee_id"] == target_id)
    created = client.post(
        "/api/day-tasks",
        headers=author_headers,
        json={
            "text": f"@{target['full_name']} please close the autoclave log",
            "task_date": today,
            "mentioned_employee_ids": [target_id],
        },
    )
    assert created.status_code == 200, created.text
    body = created.json()
    assert body["task_date"] == today
    assert target_id in body["mentioned_employee_ids"]
    assert any(target["full_name"] == name for name in body["mentioned_names"])

    listed = client.get("/api/day-tasks", headers=target_headers, params={"task_date": today})
    assert listed.status_code == 200, listed.text
    tasks = listed.json().get("tasks") or []
    assert any(t.get("id") == body["id"] for t in tasks)

    author_activity = client.get(
        "/api/day-tasks/activity",
        headers=author_headers,
        params={"since": "2020-01-01T00:00:00Z"},
    )
    assert author_activity.status_code == 200, author_activity.text
    assert author_activity.json().get("changed", 0) == 0

    target_activity = client.get(
        "/api/day-tasks/activity",
        headers=target_headers,
        params={"since": "2020-01-01T00:00:00Z"},
    )
    assert target_activity.status_code == 200, target_activity.text
    items = target_activity.json().get("items") or []
    assert any(item.get("id") == body["id"] for item in items)


def test_admin_can_post_day_task_for_department(
    client: TestClient, require_mongo, admin_headers: dict[str, str]
):
    department_id = client.get("/api/departments").json()["departments"][0]["id"]
    target_id, _, _ = _create_user(
        client,
        admin_headers,
        role="employee",
        department_id=department_id,
        full_name="Day Task Admin Target Vega",
    )
    today = date.today().isoformat()

    directory = client.get(
        "/api/day-tasks/directory",
        headers=admin_headers,
        params={"department_id": department_id},
    )
    assert directory.status_code == 200, directory.text
    target = next(p for p in directory.json()["users"] if p["employee_id"] == target_id)

    created = client.post(
        "/api/day-tasks",
        headers=admin_headers,
        json={
            "text": f"@{target['full_name']} admin bench check",
            "task_date": today,
            "department_id": department_id,
            "mentioned_employee_ids": [target_id],
        },
    )
    assert created.status_code == 200, created.text
    assert target_id in created.json()["mentioned_employee_ids"]
