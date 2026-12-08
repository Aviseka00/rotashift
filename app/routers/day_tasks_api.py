"""Day-wise tagged tasks (@mentions) shared across a department."""

from datetime import datetime, timezone
from typing import Any, List, Optional
from uuid import uuid4

from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.database import get_db
from app.deps import get_current_user

router = APIRouter(prefix="/api/day-tasks", tags=["day-tasks"])


def _iso(dt: Any) -> Optional[str]:
    if dt is None:
        return None
    if isinstance(dt, datetime):
        return dt.isoformat()
    return str(dt)


def _safe_day(raw: Optional[str]) -> str:
    value = (raw or "").strip() or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    if len(value) < 10:
        raise HTTPException(status_code=400, detail="Invalid date")
    try:
        datetime.strptime(value[:10], "%Y-%m-%d")
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid date")
    return value[:10]


def _dept_scope(user: dict, department_id: Optional[str]) -> ObjectId:
    role = user.get("role")
    if role == "admin":
        if not department_id:
            raise HTTPException(status_code=400, detail="department_id is required for administrators")
        try:
            return ObjectId(department_id)
        except Exception:
            raise HTTPException(status_code=400, detail="Invalid department_id")
    if not user.get("department_id"):
        raise HTTPException(status_code=400, detail="User has no department")
    return ObjectId(user["department_id"])


async def _dept_people(db, dept_oid: ObjectId) -> list[dict]:
    rows = (
        await db.users.find(
            {"department_id": dept_oid},
            {"employee_id": 1, "full_name": 1, "role": 1},
        )
        .sort("full_name", 1)
        .to_list(length=500)
    )
    return [
        {
            "employee_id": (row.get("employee_id") or "").strip().upper(),
            "full_name": (row.get("full_name") or "").strip(),
            "role": row.get("role") or "employee",
        }
        for row in rows
        if (row.get("employee_id") or "").strip()
    ]


def _normalize_token(value: str) -> str:
    return "".join(ch for ch in (value or "").lower() if ch.isalnum())


def _resolve_mentions(text: str, people: list[dict], explicit_ids: Optional[List[str]] = None) -> list[dict]:
    by_id = {p["employee_id"]: p for p in people if p.get("employee_id")}
    chosen: dict[str, dict] = {}

    for eid in explicit_ids or []:
        key = (eid or "").strip().upper()
        if key in by_id:
            chosen[key] = by_id[key]

    # Prefer longer names so "@Sam Employee" wins over "@Sam".
    named = sorted(
        [p for p in people if p.get("full_name")],
        key=lambda p: len(p["full_name"]),
        reverse=True,
    )
    lowered = text or ""
    for person in named:
        needle = f"@{person['full_name']}"
        if needle.lower() in lowered.lower():
            chosen[person["employee_id"]] = person

    for person in people:
        eid = person["employee_id"]
        if f"@{eid}".lower() in lowered.lower():
            chosen[eid] = person

    # Loose token match: @first or @firstname_lastname when unique enough
    for raw in lowered.split():
        if not raw.startswith("@") or len(raw) < 2:
            continue
        token = _normalize_token(raw[1:])
        if not token:
            continue
        matches = []
        for person in people:
            name_tok = _normalize_token(person.get("full_name") or "")
            id_tok = _normalize_token(person.get("employee_id") or "")
            if token == id_tok or token == name_tok or name_tok.startswith(token):
                matches.append(person)
        if len(matches) == 1:
            chosen[matches[0]["employee_id"]] = matches[0]

    return list(chosen.values())


def _author_view(user: dict) -> dict:
    return {
        "id": str(user.get("_id") or user.get("id") or ""),
        "employee_id": user.get("employee_id") or "",
        "full_name": user.get("full_name") or "",
    }


def _task_out(doc: dict, authors_by_id: Optional[dict] = None) -> dict:
    created_by = doc.get("created_by")
    if authors_by_id and created_by in authors_by_id:
        author = authors_by_id[created_by]
    else:
        author = {
            "id": str(created_by) if created_by else "",
            "employee_id": doc.get("created_by_employee_id") or "",
            "full_name": doc.get("created_by_name") or "",
        }
    mentions = doc.get("mentions") or []
    return {
        "id": str(doc["_id"]),
        "department_id": str(doc["department_id"]),
        "task_date": doc.get("task_date"),
        "text": doc.get("text") or "",
        "mentioned_employee_ids": [m.get("employee_id") for m in mentions if m.get("employee_id")],
        "mentioned_names": [m.get("full_name") or m.get("employee_id") for m in mentions],
        "mentions": mentions,
        "created_by": author,
        "created_at": _iso(doc.get("created_at")),
        "updated_at": _iso(doc.get("updated_at")),
    }


class DayTaskCreate(BaseModel):
    text: str = Field(..., min_length=1, max_length=2000)
    task_date: Optional[str] = None
    department_id: Optional[str] = None
    mentioned_employee_ids: List[str] = Field(default_factory=list)


@router.get("/directory")
async def day_task_directory(
    department_id: Optional[str] = Query(None),
    user=Depends(get_current_user),
):
    db = get_db()
    dept_oid = _dept_scope(user, department_id)
    people = await _dept_people(db, dept_oid)
    return {"users": people, "department_id": str(dept_oid)}


@router.get("/activity")
async def day_task_activity(
    department_id: Optional[str] = Query(None),
    since: Optional[str] = Query(None),
    user=Depends(get_current_user),
):
    """Recent day tasks that @mention the current user (for the notification bell)."""
    db = get_db()
    dept_oid = _dept_scope(user, department_id)
    my_eid = (user.get("employee_id") or "").strip().upper()
    if not my_eid:
        return {"latest_at": None, "changed": 0, "items": []}

    match: dict = {
        "department_id": dept_oid,
        "mentioned_employee_ids": my_eid,
    }
    since_dt = None
    if since:
        try:
            since_dt = datetime.fromisoformat(since.replace("Z", "+00:00"))
            if since_dt.tzinfo is None:
                since_dt = since_dt.replace(tzinfo=timezone.utc)
        except ValueError:
            since_dt = None
    if since_dt:
        match["created_at"] = {"$gt": since_dt}

    docs = await db.day_tasks.find(match).sort("created_at", -1).to_list(length=8)
    items = [
        {
            "id": str(doc["_id"]),
            "kind": "day_task",
            "title": doc.get("text") or "Day-wise task",
            "task_date": doc.get("task_date"),
            "updated_at": _iso(doc.get("created_at")),
            "created_by_name": doc.get("created_by_name") or "",
        }
        for doc in docs
    ]
    latest = items[0]["updated_at"] if items else None
    return {"latest_at": latest, "changed": len(items), "items": items}


@router.get("")
@router.get("/")
async def list_day_tasks(
    task_date: Optional[str] = Query(None),
    department_id: Optional[str] = Query(None),
    days: int = Query(7, ge=1, le=31),
    user=Depends(get_current_user),
):
    db = get_db()
    dept_oid = _dept_scope(user, department_id)
    day = _safe_day(task_date)
    # Include a short trailing window so the expandable table shows recent days.
    from datetime import timedelta

    start = (datetime.strptime(day, "%Y-%m-%d") - timedelta(days=max(0, days - 1))).strftime("%Y-%m-%d")
    docs = (
        await db.day_tasks.find(
            {"department_id": dept_oid, "task_date": {"$gte": start, "$lte": day}}
        )
        .sort([("task_date", -1), ("created_at", -1)])
        .to_list(length=200)
    )
    author_ids = {doc["created_by"] for doc in docs if doc.get("created_by")}
    authors = {}
    if author_ids:
        async for person in db.users.find({"_id": {"$in": list(author_ids)}}, {"employee_id": 1, "full_name": 1}):
            authors[person["_id"]] = {
                "id": str(person["_id"]),
                "employee_id": person.get("employee_id") or "",
                "full_name": person.get("full_name") or "",
            }
    return {
        "task_date": day,
        "department_id": str(dept_oid),
        "tasks": [_task_out(doc, authors) for doc in docs],
    }


@router.post("")
@router.post("/")
async def create_day_task(body: DayTaskCreate, user=Depends(get_current_user)):
    db = get_db()
    text = (body.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="Task text is required")
    dept_oid = _dept_scope(user, body.department_id)
    day = _safe_day(body.task_date)
    people = await _dept_people(db, dept_oid)
    mentions = _resolve_mentions(text, people, body.mentioned_employee_ids)
    if not mentions:
        raise HTTPException(
            status_code=400,
            detail="Tag at least one teammate with @Name (or pick from the @ suggestions).",
        )
    now = datetime.now(timezone.utc)
    author = _author_view(user)
    doc = {
        "_id": ObjectId(),
        "public_id": str(uuid4()),
        "department_id": dept_oid,
        "task_date": day,
        "text": text,
        "mentions": [
            {"employee_id": m["employee_id"], "full_name": m.get("full_name") or m["employee_id"]}
            for m in mentions
        ],
        "mentioned_employee_ids": [m["employee_id"] for m in mentions],
        "created_by": ObjectId(user["_id"]),
        "created_by_employee_id": author["employee_id"],
        "created_by_name": author["full_name"],
        "created_at": now,
        "updated_at": now,
    }
    await db.day_tasks.insert_one(doc)
    return _task_out(doc, {ObjectId(user["_id"]): author})
