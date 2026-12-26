/* global FullCalendar */

const IS_PROJECT_WORKSPACE = new URLSearchParams(window.location.search).get("view") === "work";
if (IS_PROJECT_WORKSPACE) document.documentElement.classList.add("project-workspace-view");

const state = {
  token: localStorage.getItem("rs_token"),
  user: null,
  calendar: null,
  departments: [],
  shiftLegend: {},
  adminShortcutsWired: false,
  tasks: [],
  projects: [],
  projectScope: null,
  taskScope: null,
  taskBoardRequestId: 0,
  taskAssigneesByScope: new Map(),
  selectedTaskIds: new Set(),
  selectedApprovalKeys: new Set(),
  meetPeople: [],
  googleConnected: false,
  incomingCallId: null,
  incomingCallPoll: null,
  rosterRequest: null,
  compOffBalance: null,
  taskNotifyPoll: null,
  taskNotifyItems: [],
  taskNotifyOpen: false,
  dayTaskDirectory: [],
  dayTaskMentionIds: [],
  dayTaskPollItems: [],
};

const regState = {
  role: "employee",
  /** Assume enabled until /api/meta/registration responds (avoids race before fetch completes). */
  meta: {
    manager_registration_enabled: true,
    admin_registration_enabled: true,
  },
};

function $(id) {
  return document.getElementById(id);
}

/** Normalize request path so Bearer / 401 handling works with relative or absolute URLs. */
function apiPathname(path) {
  try {
    return new URL(path, window.location.origin).pathname;
  } catch {
    return String(path).split("?")[0] || path;
  }
}

function show(el, on) {
  if (!el) return;
  el.classList.toggle("hidden", !on);
}

async function api(path, opts = {}) {
  const pathname = apiPathname(path);
  const headers = { ...(opts.headers || {}) };
  if (!(opts.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }
  const method = String(opts.method || "GET").toUpperCase();
  const skipAuthHeader =
    pathname === "/api/auth/login" ||
    pathname === "/api/auth/register" ||
    (pathname === "/api/departments" && method === "GET") ||
    pathname.startsWith("/api/meta/");
  if (state.token && !skipAuthHeader) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const r = await fetch(path, { ...opts, headers });
  if (r.status === 401) {
    const text401 = await r.text();
    let data401 = null;
    try {
      data401 = text401 ? JSON.parse(text401) : null;
    } catch {
      data401 = null;
    }
    const detail401 =
      data401 && typeof data401 === "object" && data401.detail !== undefined
        ? Array.isArray(data401.detail)
          ? data401.detail.map((x) => x.msg || JSON.stringify(x)).join("; ")
          : String(data401.detail)
        : null;
    // Legacy: login used 401; now 400. Still treat auth credential paths as "not a stale session".
    if (pathname === "/api/auth/login" || pathname === "/api/auth/register") {
      throw new Error(detail401 || "Invalid credentials");
    }
    logout();
    throw new Error(
      detail401 ||
        "Saved login no longer matches this server — sign in again. (New database or changed ROTASHIFT_SECRET_KEY invalidates the old token.)",
    );
  }
  const text = await r.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!r.ok) {
    let msg = r.statusText || `HTTP ${r.status}`;
    if (data && typeof data === "object") {
      if (data.detail !== undefined) {
        const d = data.detail;
        msg = Array.isArray(d)
          ? d
              .map((x) =>
                typeof x === "string" ? x : x.msg || x.message || JSON.stringify(x),
              )
              .join("; ")
          : String(d);
      } else if (data.message) {
        msg = String(data.message);
      }
    }
    const err = new Error(msg);
    err.status = r.status;
    throw err;
  }
  return data;
}

function logout() {
  state.token = null;
  state.user = null;
  localStorage.removeItem("rs_token");
  show($("auth-section"), true);
  show($("app-section"), false);
  show($("dashboard-banner"), false);
  show($("logout-btn"), false);
  show($("change-password-btn"), false);
  show($("meet-call-btn"), false);
  show($("assistant-fab"), false);
  show($("assistant-drawer"), false);
  show($("password-modal"), false);
  show($("meet-modal"), false);
  show($("incoming-call-modal"), false);
  if (state.incomingCallPoll) clearInterval(state.incomingCallPoll);
  state.incomingCallPoll = null;
  state.incomingCallId = null;
  stopKanbanActivityPolling();
  show($("notify-wrap"), false);
  closeNotifyPanel();
  closeRosterRequestModal();
  closeCompOffTrace();
  show($("emp-co-chip"), false);
  $("user-slot").textContent = "";
  if (state.calendar) {
    state.calendar.destroy();
    state.calendar = null;
  }
  state.adminShortcutsWired = false;
}

function setToken(token, user) {
  state.token = token;
  state.user = user;
  localStorage.setItem("rs_token", token);
}

async function loadMeta() {
  const sh = await api("/api/meta/shifts");
  state.shiftLegend = { ...(sh.shifts || {}) };
  const fillNonTimed = {
    L: { label: "Leave", description: "Leave" },
    WO: { label: "Week off", description: "Week off" },
    CO: { label: "Comp-off", description: "Compensatory off (paid)" },
  };
  Object.entries(fillNonTimed).forEach(([k, v]) => {
    if (!state.shiftLegend[k]) state.shiftLegend[k] = v;
  });
  const leg = $("shift-legend");
  leg.innerHTML = "";
  Object.entries(state.shiftLegend).forEach(([code, info]) => {
    const span = document.createElement("span");
    span.className = "legend-item";
    const dot = document.createElement("span");
    dot.className = `dot ${code.toLowerCase()}`;
    const strong = document.createElement("strong");
    strong.textContent = code;
    const tail = document.createElement("span");
    if (info.start && info.end) {
      tail.textContent = ` ${info.start}–${info.end}`;
    } else {
      tail.textContent = ` ${info.description || info.label || ""}`;
    }
    span.appendChild(dot);
    span.appendChild(document.createTextNode(" "));
    span.appendChild(strong);
    span.appendChild(tail);
    leg.appendChild(span);
  });
  ["chg-from"].forEach((id) => {
    const sel = $(id);
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = "";
    ["A", "B", "C", "G", "L", "WO"].forEach((c) => {
      const o = document.createElement("option");
      o.value = c;
      o.textContent = shiftOptionLabel(c);
      sel.appendChild(o);
    });
    if (cur && [...sel.options].some((opt) => opt.value === cur)) sel.value = cur;
  });
  fillSwapToSelect($("chg-from")?.value || "");
  fillMgrAssignShiftSelect();
}

function shiftOptionLabel(code) {
  const c = String(code).toUpperCase();
  const inf = state.shiftLegend?.[c];
  if (inf?.start && inf?.end) return `${c} · ${inf.start}–${inf.end}`;
  if (inf?.description) return `${c} · ${inf.description}`;
  if (inf?.label) return `${c} · ${inf.label}`;
  return c;
}

function availCoOptionLabel(fromCode) {
  if (fromCode === "L") return "Use earned comp-off against this leave (CO)";
  if (fromCode === "WO") return "Use earned comp-off against this week off (CO)";
  return `Use earned comp-off against this ${fromCode} shift (CO)`;
}

function fillSwapToSelect(fromCode) {
  const sel = $("chg-to");
  if (!sel) return;
  const cur = sel.value;
  const from = String(fromCode || "").trim().toUpperCase();
  sel.innerHTML = "";
  if (["L", "A", "B", "C", "G", "WO"].includes(from)) {
    const avail = document.createElement("option");
    avail.value = "__avail";
    avail.textContent = availCoOptionLabel(from);
    sel.appendChild(avail);
  }
  ["A", "B", "C", "G", "L"].forEach((code) => {
    if (code === from) return;
    const o = document.createElement("option");
    o.value = code;
    o.textContent = code === "L" ? "Leave (L)" : shiftOptionLabel(code);
    sel.appendChild(o);
  });
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  else if ([...sel.options].some((o) => o.value === "__avail")) sel.value = "__avail";
}

function fillMgrAssignShiftSelect() {
  const sel = $("mgr-assign-shift");
  if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = "";
  matrixShiftCodes().forEach((code) => {
    const o = document.createElement("option");
    o.value = code;
    o.textContent = shiftOptionLabel(code);
    sel.appendChild(o);
  });
  if (cur && [...sel.options].some((x) => x.value === cur)) sel.value = cur;
}

async function loadDepartments() {
  const data = await api("/api/departments");
  state.departments = data.departments || [];
  const selects = [
    "reg-dept",
    "cal-dept",
    "table-dept",
    "bulk-dept",
    "mgr-roster-dept",
    "admin-add-dept",
    "admin-bulk-add-dept",
    "admin-user-dept-filter",
    "admin-records-dept",
    "admin-co-dept",
    "tasks-admin-dept",
    "infovalley-admin-dept",
    "infovally-admin-dept",
  ];
  selects.forEach((id) => {
    const sel = $(id);
    if (!sel) return;
    const cur = sel.value;
    sel.innerHTML = "";
    const empty = document.createElement("option");
    empty.value = "";
    empty.textContent =
      id === "reg-dept"
        ? "Select department…"
        : id === "admin-user-dept-filter" || id === "admin-records-dept" || id === "admin-co-dept"
          ? "All departments"
          : "—";
    sel.appendChild(empty);
    state.departments.forEach((d) => {
      const o = document.createElement("option");
      if (id === "reg-dept") {
        o.value = (d.name || "").toLowerCase();
        o.textContent = d.name || o.value;
      } else {
        o.value = d.id;
        o.textContent = d.name;
      }
      sel.appendChild(o);
    });
    if (cur && [...sel.options].some((o) => o.value === cur)) sel.value = cur;
  });
}

/**
 * @param {{ downgradeRole?: boolean }} [options]
 *   If `downgradeRole` is false, we do not change `regState.role` to match server policy.
 *   (When true, a user who had chosen Manager/Admin is moved to Team member if the server
 *   has disabled that path — used when opening Register, never right before Submit, or the
 *   chosen role could be wiped and registration would succeed as employee.)
 */
const FALLBACK_DEPT_NAMES = ["rota"];

function ensureRegisterDeptOptionsFromMeta() {
  const sel = $("reg-dept");
  if (!sel) return;
  const fromApi = state.departments?.length > 0;
  const hasChoice = [...sel.options].some((o) => o.value);
  if (fromApi || hasChoice) return;
  const names = regState.meta?.default_department_names?.length
    ? regState.meta.default_department_names
    : FALLBACK_DEPT_NAMES;
  sel.innerHTML = "";
  const empty = document.createElement("option");
  empty.value = "";
  empty.textContent = "Select department…";
  sel.appendChild(empty);
  names.forEach((n) => {
    const v = String(n || "")
      .trim()
      .toLowerCase();
    if (!v) return;
    const o = document.createElement("option");
    o.value = v;
    o.textContent = v;
    sel.appendChild(o);
  });
}

async function loadRegistrationMeta(options = {}) {
  const downgradeRole = options.downgradeRole !== false;
  try {
    const r = await fetch("/api/meta/registration");
    if (!r.ok) throw new Error("bad status");
    regState.meta = await r.json();
  } catch {
    /* Keep optimistic defaults so Manager/Admin are not blocked if the meta request races or fails once. */
    regState.meta = {
      manager_registration_enabled: true,
      admin_registration_enabled: true,
      default_department_names: FALLBACK_DEPT_NAMES,
    };
  }
  if (!Array.isArray(regState.meta.default_department_names) || !regState.meta.default_department_names.length) {
    regState.meta.default_department_names = FALLBACK_DEPT_NAMES;
  }
  syncRegRoleAfterMeta({ downgradeRole });
  updateRegistrationFormUi();
  ensureRegisterDeptOptionsFromMeta();
}

function syncRegRoleAfterMeta(opts = {}) {
  const downgradeRole = opts.downgradeRole !== false;
  const { meta } = regState;
  if (downgradeRole) {
    if (regState.role === "manager" && !meta.manager_registration_enabled) regState.role = "employee";
    if (regState.role === "admin" && !meta.admin_registration_enabled) regState.role = "employee";
  }
  document.querySelectorAll("#reg-role-tabs button").forEach((b) => {
    b.classList.toggle("active", b.dataset.role === regState.role);
  });
}

function updateRegistrationFormUi() {
  const { meta } = regState;
  const mgrBtn = document.querySelector('#reg-role-tabs button[data-role="manager"]');
  const admBtn = document.querySelector('#reg-role-tabs button[data-role="admin"]');
  if (mgrBtn) mgrBtn.disabled = !meta.manager_registration_enabled;
  if (admBtn) admBtn.disabled = !meta.admin_registration_enabled;

  const panel = $("reg-invite-panel");
  const hint = $("reg-code-hint");
  const heading = $("reg-invite-heading");
  const lead = $("reg-invite-lead");
  const label = $("reg-code-label");
  const codeInput = $("reg-code");

  panel.classList.remove("manager-panel", "admin-panel");

  if (regState.role === "employee") {
    show(panel, false);
    hint.textContent = "";
    if (codeInput) codeInput.value = "";
    return;
  }

  // Manager & Administrator: always show the invite-code panel with role-specific copy
  show(panel, true);

  if (regState.role === "manager") {
    panel.classList.add("manager-panel");
    heading.textContent = "Manager registration — invite code";
    lead.textContent =
      "Enter the manager invite code below. This is required to create a manager account for your department.";
    label.textContent = "Manager invite code";
    hint.textContent = meta.manager_registration_enabled
      ? "Use the code issued by your organisation. If you do not have one, ask your administrator."
      : "Manager self-registration is not enabled on this server. Contact your IT administrator.";
  } else if (regState.role === "admin") {
    panel.classList.add("admin-panel");
    heading.textContent = "Administrator registration — invite code";
    lead.textContent =
      "Enter the administrator invite code below. This is required to create an organisation administrator account.";
    label.textContent = "Administrator invite code";
    hint.textContent = meta.admin_registration_enabled
      ? "Use the code issued by your organisation. Keep it confidential."
      : "Administrator self-registration is not enabled on this server. Contact your IT administrator.";
  }
}

function updateDashboardBanner() {
  const role = state.user?.role || "employee";
  const banner = $("dashboard-banner");
  const title = $("dashboard-title");
  const sub = $("dashboard-sub");
  if (!banner || !title || !sub) return;
  banner.classList.remove("employee", "manager", "admin");
  banner.classList.add(role);
  title.textContent =
    role === "employee"
      ? "Your shifts"
      : role === "manager"
        ? "Manager dashboard"
        : "Administrator dashboard";
  sub.textContent =
    role === "employee"
      ? "Open Schedule for your full-month department board. Tap your own day to apply leave, swap, or comp-off."
      : role === "manager"
        ? "Schedule shows everyone in your department for the full month. Tap your own day to request leave, a swap, or comp-off — same as any team member."
        : "Schedule shows the full-month department roster. Use Manage shifts to assign codes; Approvals stay one tap away.";
  show(banner, role !== "employee");
}

let calendarAssetsPromise = null;

function ensureCalendarAssets() {
  if (typeof FullCalendar !== "undefined" && FullCalendar.Calendar) return Promise.resolve();
  if (calendarAssetsPromise) return calendarAssetsPromise;
  calendarAssetsPromise = new Promise((resolve, reject) => {
    if (!document.querySelector('link[data-fullcalendar="true"]')) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = "https://cdn.jsdelivr.net/npm/fullcalendar@6.1.15/index.global.min.css";
      css.dataset.fullcalendar = "true";
      document.head.appendChild(css);
    }
    const script = document.createElement("script");
    script.src = "https://cdn.jsdelivr.net/npm/fullcalendar@6.1.15/index.global.min.js";
    script.async = true;
    script.onload = resolve;
    script.onerror = () => reject(new Error("Calendar resources could not be loaded."));
    document.head.appendChild(script);
  });
  return calendarAssetsPromise;
}

async function initCalendar() {
  const el = $("calendar");
  if (!el) return;
  try {
    await ensureCalendarAssets();
  } catch (error) {
    el.innerHTML = `<p class="error">${escapeHtml(error.message)} You can still use the schedule table.</p>`;
    state.calendar = null;
    return;
  }
  if (typeof FullCalendar === "undefined" || !FullCalendar.Calendar) {
    el.innerHTML =
      '<p class="error">The calendar could not load (FullCalendar blocked or offline). Allow <strong>cdn.jsdelivr.net</strong> in your browser or network, then refresh. You can still use the table and other tabs.</p>';
    state.calendar = null;
    return;
  }
  if (state.calendar) {
    state.calendar.destroy();
  }
  state.calendar = new FullCalendar.Calendar(el, {
    initialView: "dayGridMonth",
    height: "auto",
    headerToolbar: {
      left: "prev,next today",
      center: "title",
      right: "dayGridMonth,timeGridWeek,listWeek",
    },
    events(info, successCallback, failureCallback) {
      (async () => {
        try {
          const params = new URLSearchParams({
            start: info.startStr.slice(0, 10),
            end: info.endStr.slice(0, 10),
          });
          if (state.user.role === "admin") {
            const sel = $("cal-dept").value;
            if (!sel) {
              successCallback([]);
              return;
            }
            params.set("department_id", sel);
          }
          const data = await api(`/api/shifts/calendar?${params}`);
          successCallback(data.events || []);
        } catch (e) {
          failureCallback(e);
        }
      })();
    },
    eventDidMount(info) {
      const k = info.event.extendedProps.kind;
      if (k === "leave") {
        info.el.style.opacity = "0.35";
      }
      if (k === "holiday") {
        info.el.title = (info.event.extendedProps.names || []).join(" · ");
      }
    },
  });
  state.calendar.render();
}

function isoLocalDate(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDaysIso(iso, days) {
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
  d.setDate(d.getDate() + days);
  return isoLocalDate(d);
}

function formatFriendlyDay(iso) {
  try {
    const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`);
    return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

function shiftHoursLabel(code) {
  const inf = state.shiftLegend?.[String(code || "").toUpperCase()];
  if (inf?.start && inf?.end) return `${inf.start}–${inf.end}`;
  if (inf?.description) return inf.description;
  if (inf?.label) return inf.label;
  return "";
}

function monthBounds(ym) {
  const raw = String(ym || "").slice(0, 7);
  const m = raw.match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (!year || month < 1 || month > 12) return null;
  const last = new Date(year, month, 0).getDate();
  return {
    ym: `${m[1]}-${m[2]}`,
    start: `${m[1]}-${m[2]}-01`,
    end: `${m[1]}-${m[2]}-${String(last).padStart(2, "0")}`,
  };
}

function currentMonthValue(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function shiftMonthValue(ym, delta) {
  const bounds = monthBounds(ym) || monthBounds(currentMonthValue());
  const [y, m] = bounds.ym.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return currentMonthValue(d);
}

function applyTableMonth(ym, { refresh = false } = {}) {
  const bounds = monthBounds(ym) || monthBounds(currentMonthValue());
  if (!bounds) return;
  if ($("table-month")) $("table-month").value = bounds.ym;
  if ($("table-start")) $("table-start").value = bounds.start;
  if ($("table-end")) $("table-end").value = bounds.end;
  if (refresh) refreshTable().catch(() => {});
}

function setDefaultTableRange() {
  applyTableMonth(currentMonthValue());
}

function syncMonthControlFromRange() {
  const start = $("table-start")?.value || "";
  const end = $("table-end")?.value || "";
  if (!start || !$("table-month")) return;
  const ym = start.slice(0, 7);
  const bounds = monthBounds(ym);
  if (bounds && start === bounds.start && end === bounds.end) {
    $("table-month").value = ym;
  }
}

function renderManpowerSummary(data) {
  const root = $("manpower-summary");
  if (!root) return;
  root.innerHTML = "";
  const dayRows = data?.summary || [];
  if (!dayRows.length) {
    root.innerHTML = '<p class="hint">No manpower data for this date range.</p>';
    return;
  }
  const baseCodes = ["A", "B", "C", "G", "L", "WO"];
  const seen = new Set(baseCodes);
  const dynamicCodes = (data?.shift_codes || []).filter((c) => c && !seen.has(c));
  const codes = [...baseCodes, ...dynamicCodes];
  const dates = dayRows.map((row) => row.date || "").filter(Boolean);
  const byDate = new Map(dayRows.map((row) => [row.date, row]));

  const wrap = document.createElement("div");
  wrap.className = "table-scroll manpower-summary-scroll";
  const tbl = document.createElement("table");
  tbl.className = "matrix manpower-summary-table manpower-summary-table--dates-cols";
  tbl.setAttribute("aria-label", "Manpower by shift code across dates");

  const thead = document.createElement("thead");
  const hr = document.createElement("tr");
  hr.innerHTML = `<th class="sticky">Shift</th>${dates
    .map((d) => {
      const today = d === isoLocalDate() ? " is-today" : "";
      return `<th class="manpower-th-date${today}"><span class="manpower-th-day">${escapeHtml(
        String(d).slice(8),
      )}</span><span class="manpower-th-dow">${escapeHtml(formatMatrixWeekdayShort(d))}</span></th>`;
    })
    .join("")}`;
  thead.appendChild(hr);
  tbl.appendChild(thead);

  const tb = document.createElement("tbody");
  const renderCountCell = (date, code, count, { totalRow = false } = {}) => {
    const n = Number(count || 0);
    if (totalRow) {
      return `<td class="manpower-total-cell"><strong>${escapeHtml(String(n))}</strong></td>`;
    }
    const cls = `cell-${String(code).toLowerCase()}`;
    if (n <= 0) {
      return `<td class="manpower-cell manpower-cell-empty">${escapeHtml(String(n))}</td>`;
    }
    return `<td class="manpower-cell manpower-cell-click ${cls}" data-manpower-date="${escapeHtml(
      date || "",
    )}" data-manpower-code="${escapeHtml(code)}" title="Click to view users in ${escapeHtml(
      code,
    )} shift">${escapeHtml(String(n))}</td>`;
  };

  codes.forEach((code) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `<th class="sticky manpower-row-shift manpower-th-${String(code).toLowerCase()}" scope="row">${escapeHtml(
      code,
    )}</th>${dates
      .map((d) => {
        const row = byDate.get(d) || {};
        const counts = row.counts || {};
        return renderCountCell(d, code, counts[code] || 0);
      })
      .join("")}`;
    tb.appendChild(tr);
  });

  const totalTr = document.createElement("tr");
  totalTr.className = "manpower-total-row";
  totalTr.innerHTML = `<th class="sticky" scope="row">Total</th>${dates
    .map((d) => {
      const row = byDate.get(d) || {};
      return renderCountCell(d, "TOTAL", row.total || 0, { totalRow: true });
    })
    .join("")}`;
  tb.appendChild(totalTr);

  tbl.appendChild(tb);
  wrap.appendChild(tbl);
  root.appendChild(wrap);
  const detail = document.createElement("div");
  detail.className = "manpower-drilldown hint";
  detail.textContent = "Dates across the top. Tap a colored count to see who is on that shift.";
  root.appendChild(detail);

  requestAnimationFrame(() => {
    const todayTh = wrap.querySelector("thead th.manpower-th-date.is-today");
    if (!todayTh) return;
    wrap.scrollLeft = Math.max(0, todayTh.offsetLeft - 56);
  });
}

async function openManpowerDrilldown(date, shiftCode) {
  const modal = ensureManpowerModal();
  const body = modal.querySelector(".manpower-modal-body");
  if (!body) return;
  const params = new URLSearchParams({ date, shift_code: shiftCode });
  if (state.user?.role === "admin") {
    const dept = $("table-dept")?.value;
    if (dept) params.set("department_id", dept);
  }
  modal.classList.remove("hidden");
  body.innerHTML = loadingSpinnerHTML(`Loading ${shiftCode} shift users on ${date}...`);
  try {
    const data = await api(`/api/shifts/manpower-summary/users?${params}`);
    const users = data.users || [];
    if (!users.length) {
      body.innerHTML = `<p class="hint">No users in <strong>${escapeHtml(shiftCode)}</strong> on ${escapeHtml(
        date,
      )}.</p>`;
      return;
    }
    const names = users
      .map(
        (u) =>
          `<li><strong>${escapeHtml(u.full_name || "")}</strong> <span class="badge">${escapeHtml(u.employee_id || "")}</span> <span class="hint">${escapeHtml(u.role || "")}</span></li>`,
      )
      .join("");
    body.innerHTML = `<h4>Users in ${escapeHtml(shiftCode)} · ${escapeHtml(
      formatMatrixDayLabel(date),
    )} (${escapeHtml(data.department_name || "")})</h4><ul class="manpower-user-list">${names}</ul>`;
  } catch (e) {
    body.innerHTML = `<p class="error">${escapeHtml(e.message || String(e))}</p>`;
  }
}

function ensureManpowerModal() {
  let modal = $("manpower-modal");
  if (modal) return modal;
  modal = document.createElement("div");
  modal.id = "manpower-modal";
  modal.className = "manpower-modal hidden";
  modal.innerHTML = `
    <div class="manpower-modal-backdrop" data-manpower-close="1"></div>
    <div class="manpower-modal-card" role="dialog" aria-modal="true" aria-label="Shift users">
      <div class="manpower-modal-head">
        <h3>Shift users</h3>
        <button type="button" class="btn secondary" data-manpower-close="1">Back to table</button>
      </div>
      <div class="manpower-modal-body"></div>
    </div>
  `;
  modal.addEventListener("click", (ev) => {
    const closer = ev.target.closest("[data-manpower-close='1']");
    if (closer) modal.classList.add("hidden");
  });
  document.body.appendChild(modal);
  return modal;
}

function handleManpowerSummaryClick(ev) {
  const cell = ev.target.closest("[data-manpower-date][data-manpower-code]");
  if (!cell) return;
  const date = cell.getAttribute("data-manpower-date");
  const code = cell.getAttribute("data-manpower-code");
  if (!date || !code) return;
  openManpowerDrilldown(date, code);
}

async function refreshManpowerSummary() {
  const root = $("manpower-summary");
  if (!root || !state.user) return;
  const params = new URLSearchParams({
    start: $("table-start").value,
    end: $("table-end").value,
  });
  if (state.user.role === "admin") {
    const sel = $("table-dept")?.value;
    if (!sel) {
      root.innerHTML = '<p class="hint">Choose a department to load summary.</p>';
      return;
    }
    params.set("department_id", sel);
  }
  root.innerHTML = loadingSpinnerHTML("Loading manpower summary…");
  try {
    const data = await api(`/api/shifts/manpower-summary?${params}`);
    renderManpowerSummary(data);
  } catch (e) {
    root.innerHTML = `<p class="error">${escapeHtml(e.message || String(e))}</p>`;
  }
}

function rosterShiftCodeOrder(codes) {
  const preferred = ["A", "B", "C", "G", "L", "WO", "CO"];
  const upper = (codes || []).map((c) => String(c).toUpperCase());
  const seen = new Set(upper);
  const out = [];
  preferred.forEach((c) => {
    if (seen.has(c)) {
      out.push(c);
      seen.delete(c);
    }
  });
  [...seen].sort().forEach((c) => out.push(c));
  return out;
}

/** Always include L and WO even if an older server only returned timed bands in shift legend. */
function matrixShiftCodes() {
  const canonical = ["A", "B", "C", "G", "L", "WO", "CO"];
  const serverKeys = Object.keys(state.shiftLegend || {}).map((c) => String(c).toUpperCase());
  const merged = new Set([...canonical, ...serverKeys]);
  return rosterShiftCodeOrder([...merged]);
}

function isRosterRequester() {
  const role = state.user?.role;
  return role === "employee" || role === "manager";
}

function canEditMatrixCell(employeeId) {
  const role = state.user?.role;
  if (!role) return false;
  if (role === "admin") return true;
  if (isRosterRequester()) return isOwnEmployeeId(employeeId);
  return false;
}

function canDecideRequests() {
  return state.user?.role === "admin";
}

function paintMatrixDataCell(td, code, editable, trace, earn, dual) {
  td.replaceChildren();
  td.className = "";
  td.classList.add("matrix-data-cell");
  const c = (code || "").trim().toUpperCase();
  const pending = Boolean(trace?.pending);
  const showCo = c === "CO" || pending;
  td.dataset.shiftCode = c;
  td.dataset.coPending = pending ? "1" : "";
  td.dataset.coKind = showCo ? "avail" : earn ? "earn" : "";
  td.dataset.coEarnedMark = !showCo && earn ? "1" : "";
  td.dataset.coEarnPending = !showCo && earn?.pending ? "1" : "";
  if (dual?.pair) {
    td.dataset.dualPair = dual.pair;
    td.dataset.dualExtra = dual.extra || dual.follow || "";
    td.dataset.dualPrimary = dual.primary || c;
    td.dataset.dualPending = dual.pending ? "1" : "";
    td.dataset.dualOvernight = dual.overnight ? "1" : "";
    td.dataset.dualRole = dual.role || "";
    td.dataset.dualLinked = dual.linked_date || "";
    if (dual.overnight && dual.role === "c") td.dataset.shiftCode = "C";
    if (dual.overnight && dual.role === "a") td.dataset.shiftCode = "A";
  } else {
    delete td.dataset.dualPair;
    delete td.dataset.dualExtra;
    delete td.dataset.dualPrimary;
    delete td.dataset.dualPending;
    delete td.dataset.dualOvernight;
    delete td.dataset.dualRole;
    delete td.dataset.dualLinked;
  }
  const source = showCo ? trace : earn;
  if (source) {
    td.dataset.coEarnedOn = source.earned_on || "";
    td.dataset.coEarnType = source.earn_type || "";
    td.dataset.coEarnLabel = source.earn_label || "";
    td.dataset.coWorkedShift = source.worked_shift || "";
    td.dataset.coUsedOn = source.used_on || (showCo ? td.dataset.date || "" : "");
    td.dataset.coStatus = source.status || "";
  } else {
    delete td.dataset.coEarnedOn;
    delete td.dataset.coEarnType;
    delete td.dataset.coEarnLabel;
    delete td.dataset.coWorkedShift;
    delete td.dataset.coUsedOn;
    delete td.dataset.coStatus;
  }
  if (showCo) {
    td.textContent = "CO";
    td.classList.add("cell-co");
    if (pending) td.classList.add("cell-co-pending");
    td.classList.add("matrix-cell-trace");
    td.title = pending
      ? "Pending paid CO. Tap to see which extra-duty day this leave will use."
      : trace?.earned_on
        ? `Paid CO. Taken on this day. Earned by working ${trace.worked_shift || "extra"} on ${trace.earned_on}. Tap for the trail.`
        : "Paid comp-off. Tap to see which extra-duty day paid this leave.";
  } else if (dual?.overnight && dual.role === "c") {
    td.textContent = "C";
    td.classList.add("cell-c", "cell-dual", "cell-overnight");
    if (dual.pending) td.classList.add("cell-dual-pending");
    const dualMark = document.createElement("span");
    dualMark.className = "dual-shift-mark";
    dualMark.textContent = dual.pending ? "→A?" : (dual.pair || "C→A").replace(/^C/, "") || "→A";
    td.appendChild(dualMark);
    const followOnC = (dual.follow || dual.extra || "").toUpperCase();
    td.title = dual.pending
      ? "Pending overnight C then A next morning — waiting for administrator approval."
      : followOnC
        ? `Did overnight C into A the next morning, then ${followOnC}.`
        : "Did overnight C into A the next morning.";
  } else if (dual?.overnight && dual.role === "a") {
    const follow = (dual.extra || "").toUpperCase();
    td.textContent = follow ? `A+${follow}` : "A";
    td.classList.add("cell-a", "cell-dual", "cell-overnight");
    if (dual.pending || dual.follow_pending) td.classList.add("cell-dual-pending");
    const dualMark = document.createElement("span");
    dualMark.className = "dual-shift-mark";
    dualMark.textContent = "from C";
    td.appendChild(dualMark);
    td.title = follow
      ? `After overnight C: did A then ${follow} on this day.`
      : "A this morning after overnight C yesterday.";
  } else if (dual?.pair) {
    td.textContent = dual.pair;
    td.classList.add("cell-dual", `cell-${String(dual.primary || c || "a").toLowerCase()}`);
    if (dual.pending) td.classList.add("cell-dual-pending");
    const dualMark = document.createElement("span");
    dualMark.className = "dual-shift-mark";
    dualMark.textContent = dual.pending ? "DUAL?" : "DUAL";
    td.appendChild(dualMark);
    td.title = dual.pending
      ? `Pending dual shift ${dual.pair} — waiting for administrator approval.`
      : `Did dual shift ${dual.pair} on this day.`;
  } else if (c) {
    td.textContent = c;
    td.classList.add(`cell-${c.toLowerCase()}`);
  } else {
    td.textContent = "—";
  }
  if (!showCo && earn) {
    const mark = document.createElement("button");
    mark.type = "button";
    mark.className = "co-earn-mark";
    mark.textContent = "+CO";
    mark.setAttribute("aria-label", earn.pending ? "Pending generated comp-off" : "Generated comp-off on this day");
    td.appendChild(mark);
    td.classList.add("cell-co-earned");
    td.title = earn.pending
      ? `Pending earned CO from extra duty (${earn.earn_label || earn.earn_type || "extra"}). Tap +CO for the trail.`
      : earn.used_on
        ? `Generated a CO this day. Already used on ${earn.used_on}. Tap +CO for the trail.`
        : `Generated a CO this day (${earn.earn_label || earn.earn_type || "extra duty"}). Ready to use against leave, week off, or an A/B/C/G day.`;
  }
  if (!showCo && editable) {
    td.classList.add("matrix-cell-editable");
    if (!earn) {
      td.title =
        isRosterRequester()
          ? dual?.overnight
            ? "Tap to apply another extra shift (B or C after A) or a comp-off"
            : ["L", "A", "B", "C", "G", "WO"].includes(c)
              ? "Tap to apply an earned comp-off against this day, or request a change"
              : "Tap to request leave, a shift change, or a comp-off"
          : "Tap to choose A, B, C, G, L (leave), WO (week off), or CO (comp-off)";
    }
  }
}

function restoreOpenMatrixCellEditor() {
  const sel = document.querySelector("#matrix-body select.matrix-cell-select, #matrix-cards select.matrix-cell-select");
  if (!sel) return;
  const td = sel.closest("td");
  if (td) paintMatrixDataCell(td, td.dataset.shiftCode, true, traceFromCell(td), earnFromCell(td), dualFromCell(td));
}

function traceFromCell(td) {
  if (!td) return null;
  if ((td.dataset.shiftCode || "").toUpperCase() !== "CO" && td.dataset.coPending !== "1" && td.dataset.coKind !== "avail") {
    return null;
  }
  return {
    pending: td.dataset.coPending === "1",
    earned_on: td.dataset.coEarnedOn || "",
    earn_type: td.dataset.coEarnType || "",
    earn_label: td.dataset.coEarnLabel || "",
    worked_shift: td.dataset.coWorkedShift || "",
    used_on: td.dataset.coUsedOn || td.dataset.date || "",
    status: td.dataset.coStatus || "",
  };
}

function earnFromCell(td) {
  if (!td || (td.dataset.coKind !== "earn" && td.dataset.coEarnedMark !== "1")) return null;
  return {
    pending: td.dataset.coEarnPending === "1",
    earned_on: td.dataset.coEarnedOn || td.dataset.date || "",
    earn_type: td.dataset.coEarnType || "",
    earn_label: td.dataset.coEarnLabel || "",
    worked_shift: td.dataset.coWorkedShift || "",
    used_on: td.dataset.coUsedOn || "",
    status: td.dataset.coStatus || "",
  };
}

async function saveMatrixCellShift(td, shiftCode) {
  const emp = td.dataset.employeeId;
  const date = td.dataset.date;
  if (!emp || !date) return;
  if (isRosterRequester()) {
    const mine = String(state.user.employee_id || "").toUpperCase();
    if (String(emp).toUpperCase() !== mine) throw new Error("You can only edit your own row.");
    await api("/api/shifts/mine", {
      method: "POST",
      body: JSON.stringify({ date, shift_code: shiftCode }),
    });
  } else {
    const payload = {
      overwrite_existing: true,
      assignments: [{ employee_id: emp, date, shift_code: shiftCode }],
    };
    if (state.user.role === "admin") {
      const dept = $("table-dept")?.value;
      if (!dept) throw new Error("Choose a department (admin).");
      payload.department_id = dept;
    }
    await api("/api/shifts/bulk", { method: "POST", body: JSON.stringify(payload) });
  }
  if (state.calendar) state.calendar.refetchEvents();
  await refreshTable();
}

function dualFromCell(td) {
  if (!td?.dataset.dualPair) return null;
  return {
    pair: td.dataset.dualPair,
    extra: td.dataset.dualExtra || "",
    primary: td.dataset.dualPrimary || td.dataset.shiftCode || "",
    pending: td.dataset.dualPending === "1",
    overnight: td.dataset.dualOvernight === "1",
    role: td.dataset.dualRole || "",
    linked_date: td.dataset.dualLinked || "",
  };
}

function fillRosterRequestSelect(fromCode, dual) {
  const sel = $("roster-request-to");
  if (!sel) return;
  sel.innerHTML = "";
  if (dual?.overnight && dual.role === "a") fromCode = "A";
  if (dual?.overnight && dual.role === "c") fromCode = "C";
  const restCodes = new Set(["WO", "L"]);
  if (["L", "A", "B", "C", "G", "WO"].includes(fromCode)) {
    const avail = document.createElement("option");
    avail.value = "__avail";
    avail.textContent = availCoOptionLabel(fromCode);
    sel.appendChild(avail);
  }
  if (restCodes.has(fromCode) || !fromCode) {
    ["A", "B", "C", "G"].forEach((ws) => {
      const earn = document.createElement("option");
      earn.value = `__earn_${ws}`;
      earn.textContent = `Earn comp-off (I worked ${ws} on this rest / holiday day)`;
      sel.appendChild(earn);
    });
  }
  jointPairsFor(fromCode, dual).forEach(([earnType, extra, pair]) => {
    const earn = document.createElement("option");
    earn.value = `__earn_${earnType}`;
    earn.textContent = `Earn CO for ${pair}`;
    sel.appendChild(earn);
  });
  if (fromCode === "WO") {
    const mv = document.createElement("option");
    mv.value = "__wo_move";
    mv.textContent = "Work a shift on this week off and take my week off on another day";
    sel.appendChild(mv);
  }
  matrixShiftCodes().forEach((code) => {
    if (code === fromCode || code === "CO" || code === "WO") return;
    const o = document.createElement("option");
    o.value = code;
    o.textContent = code === "L" ? "Leave (L)" : shiftOptionLabel(code);
    sel.appendChild(o);
  });
  if ([...sel.options].some((o) => o.value === "__avail")) {
    sel.value = "__avail";
  } else if (jointPairsFor(fromCode, dual).length || restCodes.has(fromCode) || !fromCode) {
    sel.selectedIndex = 0;
  } else if ([...sel.options].some((o) => o.value === "L")) {
    sel.value = "L";
  }
}

function closeCompOffTrace() {
  show($("co-trace-modal"), false);
}

function openCompOffTrace(td) {
  const kind = td.dataset.coKind || ((td.dataset.shiftCode || "").toUpperCase() === "CO" || td.dataset.coPending === "1" ? "avail" : "earn");
  const usedOn = td.dataset.coUsedOn || td.dataset.date || "";
  const earnedOn = td.dataset.coEarnedOn || (kind === "earn" ? td.dataset.date || "" : "");
  const earnLabel = td.dataset.coEarnLabel || td.dataset.coEarnType || "extra duty";
  const worked = td.dataset.coWorkedShift || "";
  const who = td.dataset.employeeName || td.dataset.employeeId || "";
  const pending = td.dataset.coPending === "1" || td.dataset.coEarnPending === "1";
  const title = $("co-trace-title");
  if (title) title.textContent = kind === "earn" ? "Comp-off you generated" : "How this CO was paid";
  const body = $("co-trace-body");
  if (body && kind === "earn") {
    const usedLine = td.dataset.coUsedOn
      ? `It already paid leave on <strong>${escapeHtml(formatFriendlyDay(td.dataset.coUsedOn))}</strong> — that roster day shows CO.`
      : pending
        ? "Waiting for administrator approval. After it is approved it is banked and ready to use against leave, week off, or an A, B, C, or G day."
        : "It is in your bank. Apply it against leave, week off, or a rostered A, B, C, or G day; the roster then shows CO.";
    body.innerHTML = `
      <p><strong>${escapeHtml(who)}</strong> generated this CO on <strong>${escapeHtml(formatFriendlyDay(earnedOn))}</strong> by working <strong>${escapeHtml(worked || "A/B/C")}</strong> (${escapeHtml(earnLabel)})${pending ? " <span class=\"badge status-pending\">pending approval</span>" : ""}.</p>
      <p>${usedLine}</p>
      <p class="hint">Generated credits stay on the extra-duty day as +CO. Dual A+B / B+C / C+A days show both codes. Used credits update the day to CO so you and your department can see them.</p>
    `;
  } else if (body) {
    const earnLine = earnedOn
      ? `That leave is paid by extra duty on <strong>${escapeHtml(formatFriendlyDay(earnedOn))}</strong> — worked <strong>${escapeHtml(worked || "A/B/C")}</strong> (${escapeHtml(earnLabel)}).`
      : "The extra-duty day for this CO is not stored on this older roster cell.";
    body.innerHTML = `
      <p><strong>${escapeHtml(who)}</strong> took this CO on <strong>${escapeHtml(formatFriendlyDay(usedOn))}</strong>${pending ? " <span class=\"badge status-pending\">pending approval</span>" : ""}.</p>
      <p>${earnLine}</p>
      <p class="hint">One earned extra-duty day pays one leave day. The roster shows CO so you, admin, and the department can see it.</p>
    `;
  }
  show($("co-trace-modal"), true);
}

function closeRosterRequestModal() {
  show($("roster-request-modal"), false);
  state.rosterRequest = null;
  const msg = $("roster-request-msg");
  if (msg) msg.textContent = "";
}

function openRosterRequestModal(td) {
  const date = td.dataset.date;
  const dual = dualFromCell(td);
  let fromCode = (td.dataset.shiftCode || "").trim().toUpperCase();
  if (dual?.overnight && dual.role === "a") fromCode = "A";
  if (dual?.overnight && dual.role === "c") fromCode = "C";
  state.rosterRequest = { date, fromCode };
  fillRosterRequestSelect(fromCode, dual);
  const meta = $("roster-request-meta");
  if (meta) {
    const shown = dual?.pair || fromCode || "—";
    const hours = fromCode ? shiftHoursLabel(fromCode) : "not assigned";
    meta.textContent = `${formatFriendlyDay(date)} · currently ${shown}${dual ? " (dual)" : ""}${hours ? ` (${hours})` : ""}`;
  }
  const lead = $("roster-request-lead");
  if (lead) {
    if (["A", "B", "C", "G"].includes(fromCode)) {
      lead.textContent = "Use earned comp-off against this allocated shift, request leave, or swap to another duty. Week off cannot be requested here.";
    } else if (fromCode === "WO") {
      lead.textContent =
        "Use earned comp-off against this week off, record extra duty you worked on this rest day, or work this day and move your week off to another duty day.";
    } else {
      lead.textContent = "Pick leave, a shift swap, or a comp-off action. An administrator reviews it before the roster or bank changes.";
    }
  }
  if ($("roster-request-reason")) $("roster-request-reason").value = "";
  if ($("wo-move-date")) $("wo-move-date").value = "";
  if ($("wo-move-shift")) $("wo-move-shift").value = "";
  syncWoMoveFields();
  const msg = $("roster-request-msg");
  if (msg) msg.textContent = "";
  show($("roster-request-modal"), true);
}

async function submitRosterCellRequest() {
  const req = state.rosterRequest;
  const msg = $("roster-request-msg");
  if (!req) return;
  const toCode = $("roster-request-to")?.value;
  const reason = $("roster-request-reason")?.value || "";
  if (!toCode) {
    if (msg) msg.textContent = "Choose a new code.";
    return;
  }
  if (msg) msg.textContent = "Submitting…";
  try {
    let notice = "";
    if (toCode === "__wo_move") {
      const newOff = $("wo-move-date")?.value || "";
      if (!newOff) throw new Error("Choose the day you want as your new week off.");
      const workShift = $("wo-move-shift")?.value || null;
      const res = await api("/api/requests/wo-move", {
        method: "POST",
        body: JSON.stringify({ wo_date: req.date, new_off_date: newOff, work_shift: workShift, reason }),
      });
      notice = `Week-off move requested: work ${res.work_shift} on ${res.wo_date}, week off on ${res.new_off_date}. An administrator must approve it.`;
    } else if (toCode.startsWith("__earn_")) {
      const from = req.fromCode || "";
      const rest = toCode.slice(7);
      const isJoint = rest.startsWith("joint_");
      const earnType = isJoint
        ? rest
        : from === "L"
          ? "worked_leave"
          : from === "WO"
            ? "worked_wo"
            : "worked_holiday";
      const workedShift = isJoint ? jointExtraFor(from, rest) : rest;
      await api("/api/requests/comp-off/earn", {
        method: "POST",
        body: JSON.stringify({
          work_date: req.date,
          earn_type: earnType,
          worked_shift: workedShift,
          reason,
        }),
      });
      notice = isJoint
        ? earnType === "joint_ca"
          ? `Overnight C then A requested. After approval the roster shows C on the first day and A the next morning. You can still apply B or C after A.`
          : `Dual-shift comp-off requested for ${req.date}. An administrator must approve it.`
        : `Comp-off earn requested for ${req.date} (worked ${workedShift}). An administrator must approve it.`;
    } else if (toCode === "__avail") {
      await api("/api/requests/comp-off/avail", {
        method: "POST",
        body: JSON.stringify({ start_date: req.date, end_date: req.date, reason }),
      });
      notice = `Comp-off avail requested for ${req.date}. After administrator approval the roster shows CO (no loss of pay).`;
    } else if (toCode === "L") {
      await api("/api/requests/leave", {
        method: "POST",
        body: JSON.stringify({ start_date: req.date, end_date: req.date, reason }),
      });
      notice = `Leave requested for ${req.date}. Track it under My requests.`;
    } else {
      const fromShift = req.fromCode && matrixShiftCodes().includes(req.fromCode) && req.fromCode !== "CO" ? req.fromCode : "WO";
      if (fromShift === toCode) throw new Error("Choose a different shift.");
      await api("/api/requests/shift-change", {
        method: "POST",
        body: JSON.stringify({
          date: req.date,
          from_shift: fromShift,
          to_shift: toCode,
          reason,
        }),
      });
      notice = `Shift change requested: ${req.fromCode || "—"} → ${toCode} on ${req.date}.`;
    }
    closeRosterRequestModal();
    showEmployeeRequestNotice(notice, "success");
    refreshEmployeeRequestLog().catch(() => {});
    refreshCompOffBalance().catch(() => {});
    refreshTodayHome().catch(() => {});
    refreshTable().catch(() => {});
    activateDashTab(state.user?.role === "manager" ? "manager" : "employee", "schedule");
    setEmployeeApplyPanel("status");
  } catch (e) {
    if (msg) msg.textContent = e.message || String(e);
  }
}

function jointPairsFor(fromCode, dual) {
  const out = [];
  if (fromCode === "A") {
    out.push(["joint_ca", "C", "overnight C last night → A today"]);
    out.push(["joint_ab", "B", "A+B (also did B after A)"]);
    out.push(["joint_ac", "C", "A then C later today"]);
  } else if (fromCode === "B") {
    out.push(["joint_ab", "A", "A+B"]);
    out.push(["joint_bc", "C", "B+C"]);
  } else if (fromCode === "C") {
    out.push(["joint_ca", "A", "overnight C then A tomorrow morning"]);
    out.push(["joint_bc", "B", "B+C"]);
  }
  if (dual?.overnight && dual.role === "a" && fromCode === "A") {
    return out.filter((row) => row[0] !== "joint_ca");
  }
  return out;
}

function jointExtraFor(fromCode, earnType) {
  if (earnType === "joint_ca") return fromCode === "A" ? "C" : "A";
  if (earnType === "joint_ac") return fromCode === "A" ? "C" : "A";
  const pair = earnType === "joint_ab" ? ["A", "B"] : earnType === "joint_bc" ? ["B", "C"] : ["C", "A"];
  return pair.find((c) => c !== fromCode) || pair[1];
}

function openMatrixCellEditor(td) {
  if (!td || td.classList.contains("sticky")) return;
  if (!canEditMatrixCell(td.dataset.employeeId)) return;
  if (isRosterRequester()) {
    openRosterRequestModal(td);
    return;
  }
  restoreOpenMatrixCellEditor();
  const current = (td.dataset.shiftCode || "").trim().toUpperCase();
  const sel = document.createElement("select");
  sel.className = "matrix-cell-select";
  sel.setAttribute("aria-label", "Shift for this day");
  matrixShiftCodes().forEach((code) => {
    const o = document.createElement("option");
    o.value = code;
    o.textContent = shiftOptionLabel(code);
    sel.appendChild(o);
  });
  if (current && [...sel.options].some((o) => o.value === current)) sel.value = current;
  else sel.selectedIndex = 0;

  td.replaceChildren();
  td.appendChild(sel);
  sel.focus();

  let committed = false;
  sel.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      sel.blur();
    }
  });
  sel.addEventListener("change", async () => {
    committed = true;
    const code = sel.value;
    try {
      await saveMatrixCellShift(td, code);
    } catch (e) {
      alert(e.message || String(e));
      paintMatrixDataCell(td, td.dataset.shiftCode, true, traceFromCell(td), earnFromCell(td), dualFromCell(td));
    }
  });
  sel.addEventListener("blur", () => {
    setTimeout(() => {
      if (committed) return;
      if (td.querySelector("select.matrix-cell-select")) paintMatrixDataCell(td, td.dataset.shiftCode, true, traceFromCell(td), earnFromCell(td), dualFromCell(td));
    }, 0);
  });
}

function handleMatrixDataCellClick(ev) {
  const td = ev.target.closest("td.matrix-data-cell");
  if (!td || !td.dataset.date || !td.dataset.employeeId) return;
  const inMain = $("matrix-body")?.contains(td);
  const inCards = $("matrix-cards")?.contains(td);
  const inGlance = $("matrix-month-glance")?.contains(td);
  if (!inMain && !inCards && !inGlance) return;
  if (td.classList.contains("sticky")) return;
  if (td.querySelector("select.matrix-cell-select")) return;
  if (ev.target.closest("select")) return;
  if (ev.target.closest(".co-earn-mark")) {
    openCompOffTrace(td);
    return;
  }
  if ((td.dataset.shiftCode || "").toUpperCase() === "CO" || td.dataset.coPending === "1" || td.dataset.coKind === "avail") {
    openCompOffTrace(td);
    return;
  }
  if (!canEditMatrixCell(td.dataset.employeeId)) return;
  openMatrixCellEditor(td);
}

function initMatrixTableCellEditor() {
  const tbody = $("matrix-body");
  if (tbody && tbody.dataset.editDelegation !== "1") {
    tbody.dataset.editDelegation = "1";
    tbody.addEventListener("click", handleMatrixDataCellClick);
  }
  const cards = $("matrix-cards");
  if (cards && cards.dataset.editDelegation !== "1") {
    cards.dataset.editDelegation = "1";
    cards.addEventListener("click", handleMatrixDataCellClick);
  }
}

function formatMatrixDayLabel(isoDate) {
  if (!isoDate || isoDate.length < 10) return isoDate || "";
  try {
    const d = new Date(`${isoDate.slice(0, 10)}T12:00:00`);
    if (Number.isNaN(d.getTime())) return isoDate.slice(5);
    return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  } catch {
    return isoDate.slice(5);
  }
}

function formatMatrixWeekdayShort(isoDate) {
  if (!isoDate || isoDate.length < 10) return "";
  try {
    const d = new Date(`${isoDate.slice(0, 10)}T12:00:00`);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString(undefined, { weekday: "short" });
  } catch {
    return "";
  }
}

function isOwnEmployeeId(employeeId) {
  const mine = String(state.user?.employee_id || "").toUpperCase();
  return Boolean(mine && String(employeeId || "").toUpperCase() === mine);
}

function rosterRowsForViewer(data) {
  const rows = [...(data?.rows || [])];
  if (!isRosterRequester()) return rows;
  return rows.sort((a, b) => {
    const am = isOwnEmployeeId(a.employee_id);
    const bm = isOwnEmployeeId(b.employee_id);
    if (am === bm) return 0;
    return am ? -1 : 1;
  });
}

function glanceCellLabel(code, dual) {
  if (dual?.pair) return dual.pair;
  const c = String(code || "").trim().toUpperCase();
  return c || "·";
}

function paintMonthGlanceCell(td, code, editable, dual, isoDate) {
  td.replaceChildren();
  td.className = "matrix-data-cell month-glance-cell";
  const c = String(code || "").trim().toUpperCase();
  const label = glanceCellLabel(c, dual);
  td.dataset.shiftCode = dual?.overnight && dual.role === "c" ? "C" : dual?.overnight && dual.role === "a" ? "A" : c;
  td.textContent = label;
  if (dual?.pair) {
    td.dataset.dualPair = dual.pair;
    td.dataset.dualExtra = dual.extra || dual.follow || "";
    td.dataset.dualPrimary = dual.primary || c;
    td.dataset.dualPending = dual.pending ? "1" : "";
    td.dataset.dualOvernight = dual.overnight ? "1" : "";
    td.dataset.dualRole = dual.role || "";
    td.dataset.dualLinked = dual.linked_date || "";
    td.classList.add("cell-dual", `cell-${String(dual.primary || c || "wo").toLowerCase()}`);
  } else if (c) {
    td.classList.add(`cell-${c.toLowerCase()}`);
  } else {
    td.classList.add("month-glance-empty");
  }
  if (isoDate === isoLocalDate()) td.classList.add("is-today");
  if (editable) {
    td.classList.add("matrix-cell-editable");
    td.title = "Tap to request leave, a swap, or comp-off";
  } else {
    td.title = label === "·" ? "Not assigned" : `${formatFriendlyDay(isoDate)} · ${label}`;
  }
}

function buildMatrixMobileCards(data) {
  const root = $("matrix-cards");
  if (!root) return;
  root.innerHTML = "";
  root.classList.add("matrix-month-board");
  const dates = data.dates || [];
  const people = rosterRowsForViewer(data);
  if (!dates.length) {
    root.innerHTML = "";
    return;
  }
  if (!people.length) {
    root.innerHTML = '<p class="hint">No team members in this roster range.</p>';
    return;
  }

  const meta = document.createElement("div");
  meta.className = "month-glance-meta";
  const dept = data.department_name ? ` · ${data.department_name}` : "";
  meta.innerHTML = `<strong>${dates.length} days · ${people.length} people</strong><span class="hint">Dates down · people across — swipe sideways for more teammates${escapeHtml(dept)}</span>`;
  root.appendChild(meta);

  const legend = document.createElement("div");
  legend.className = "month-glance-legend";
  legend.setAttribute("aria-hidden", "true");
  ["A", "B", "C", "G", "L", "WO", "CO"].forEach((code) => {
    const chip = document.createElement("span");
    chip.className = `month-glance-chip cell-${code.toLowerCase()}`;
    chip.textContent = code;
    legend.appendChild(chip);
  });
  root.appendChild(legend);

  const scroll = document.createElement("div");
  scroll.className = "month-glance-scroll";
  const tbl = document.createElement("table");
  tbl.className = "month-glance-table month-glance-table--dates-rows";
  tbl.setAttribute("aria-label", "Department month shift board — dates as rows, people as columns");

  const thead = document.createElement("thead");
  const hr = document.createElement("tr");
  const h0 = document.createElement("th");
  h0.className = "sticky month-glance-date-head";
  h0.textContent = "Date";
  hr.appendChild(h0);
  people.forEach((person) => {
    const th = document.createElement("th");
    th.className = "month-glance-person-head";
    if (isOwnEmployeeId(person.employee_id)) th.classList.add("is-me");
    const first = String(person.full_name || "").trim().split(/\s+/)[0] || person.employee_id || "";
    th.innerHTML = `<span class="month-glance-person-name">${escapeHtml(isOwnEmployeeId(person.employee_id) ? `${first} · you` : first)}</span><span class="month-glance-person-id">${escapeHtml(person.employee_id || "")}</span>`;
    th.title = `${person.full_name || ""} (${person.employee_id || ""})`;
    hr.appendChild(th);
  });
  thead.appendChild(hr);
  tbl.appendChild(thead);

  const tbody = document.createElement("tbody");
  const todayIso = isoLocalDate();
  dates.forEach((d) => {
    const tr = document.createElement("tr");
    if (d === todayIso) tr.classList.add("is-today");
    const dateTh = document.createElement("th");
    dateTh.className = "sticky month-glance-date";
    dateTh.scope = "row";
    dateTh.innerHTML = `<strong>${escapeHtml(d.slice(8))}</strong><span>${escapeHtml(formatMatrixWeekdayShort(d))}</span>`;
    if (data.holidays?.[d]?.length) {
      dateTh.classList.add("is-holiday");
      dateTh.title = data.holidays[d].join(" · ");
    }
    tr.appendChild(dateTh);
    people.forEach((person) => {
      const td = document.createElement("td");
      td.dataset.date = d;
      td.dataset.employeeId = person.employee_id;
      td.dataset.employeeName = person.full_name || "";
      if (isOwnEmployeeId(person.employee_id)) td.classList.add("is-me-col");
      paintMonthGlanceCell(
        td,
        person.cells[d] || "",
        canEditMatrixCell(person.employee_id),
        person.duals?.[d],
        d,
      );
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  tbl.appendChild(tbody);
  scroll.appendChild(tbl);
  root.appendChild(scroll);

  // Open on today's row so phones land on the useful part of the month.
  requestAnimationFrame(() => {
    const todayRow = scroll.querySelector("tbody tr.is-today");
    if (!todayRow) return;
    const top = Math.max(0, todayRow.offsetTop - 48);
    scroll.scrollTop = top;
  });
}

async function refreshTable() {
  const params = new URLSearchParams({
    start: $("table-start").value,
    end: $("table-end").value,
  });
  if (state.user.role === "admin") {
    const sel = $("table-dept").value;
    if (!sel) {
      $("matrix-head").innerHTML = "";
      $("matrix-body").innerHTML = "";
      buildMatrixMobileCards({ dates: [], rows: [] });
      const summaryRoot = $("manpower-summary");
      if (summaryRoot) summaryRoot.innerHTML = '<p class="hint">Choose a department to load summary.</p>';
      return;
    }
    params.set("department_id", sel);
  }

  const thead = $("matrix-head");
  const tbodyPre = $("matrix-body");
  const cardsPre = $("matrix-cards");
  if (thead) thead.innerHTML = "";
  if (tbodyPre) {
    tbodyPre.innerHTML = `<tr><td colspan="500" class="matrix-loading-cell">${loadingSpinnerHTML("Loading roster…")}</td></tr>`;
  }
  if (cardsPre) cardsPre.innerHTML = loadingSpinnerHTML("Loading roster…");

  // Independent queries should share one network round trip on mobile connections.
  const summaryReady = refreshManpowerSummary();
  let data;
  try {
    data = await api(`/api/shifts/table?${params}`);
  } catch (e) {
    if (thead) thead.innerHTML = "";
    if (tbodyPre) {
      tbodyPre.innerHTML = `<tr><td colspan="500" class="matrix-loading-cell"><p class="error">${escapeHtml(e.message || String(e))}</p></td></tr>`;
    }
    if (cardsPre) cardsPre.innerHTML = "";
    await summaryReady;
    return;
  }
  if (data.shift_legend && typeof data.shift_legend === "object") {
    state.shiftLegend = { ...state.shiftLegend, ...data.shift_legend };
    const fillNonTimed = {
      L: { label: "Leave", description: "Leave" },
      WO: { label: "Week off", description: "Week off" },
    };
    Object.entries(fillNonTimed).forEach(([k, v]) => {
      if (!state.shiftLegend[k]) state.shiftLegend[k] = v;
    });
    fillMgrAssignShiftSelect();
  }
  const tbody = $("matrix-body");
  const tbl = $("matrix-table");
  thead.innerHTML = "";
  tbody.innerHTML = "";
  if (tbl) {
    let cap = tbl.querySelector("caption");
    if (!cap) {
      cap = document.createElement("caption");
      tbl.insertBefore(cap, tbl.firstChild);
    }
    cap.className = "matrix-caption";
    const start = $("table-start")?.value || "";
    const end = $("table-end")?.value || "";
    const monthBit = start && end ? ` · ${start.slice(0, 7)}` : "";
    cap.textContent =
      data.department_name
        ? `Department month roster — ${data.department_name}${monthBit} (people × days)`
        : `Department month roster${monthBit} (people × days)`;
  }
  const hr = document.createElement("tr");
  const h0 = document.createElement("th");
  h0.classList.add("sticky");
  h0.setAttribute("scope", "col");
  h0.textContent = data.department_name ? `${data.department_name} — staff` : "Staff";
  hr.appendChild(h0);
  (data.dates || []).forEach((d) => {
    const th = document.createElement("th");
    th.setAttribute("scope", "col");
    const dateL = document.createElement("span");
    dateL.className = "matrix-th-date";
    dateL.textContent = d.slice(5);
    const dow = document.createElement("span");
    dow.className = "matrix-th-dow";
    dow.textContent = formatMatrixWeekdayShort(d);
    th.appendChild(dateL);
    th.appendChild(dow);
    const hol = data.holidays?.[d];
    if (hol?.length) {
      th.classList.add("is-holiday");
      th.title = hol.join(" · ");
      const tag = document.createElement("span");
      tag.className = "matrix-th-holiday";
      tag.textContent = hol.join(" · ");
      th.appendChild(tag);
    }
    hr.appendChild(th);
  });
  thead.appendChild(hr);
  rosterRowsForViewer(data).forEach((row) => {
    const tr = document.createElement("tr");
    if (isOwnEmployeeId(row.employee_id)) tr.classList.add("is-me");
    const td0 = document.createElement("td");
    td0.classList.add("sticky");
    td0.setAttribute("scope", "row");
    td0.textContent = `${row.full_name} (${row.employee_id})${isOwnEmployeeId(row.employee_id) ? " · you" : ""}`;
    tr.appendChild(td0);
    const canEditMatrix = canEditMatrixCell(row.employee_id);
    (data.dates || []).forEach((d) => {
      const td = document.createElement("td");
      td.dataset.date = d;
      td.dataset.employeeId = row.employee_id;
      td.dataset.employeeName = row.full_name || "";
      const code = row.cells[d];
      paintMatrixDataCell(td, code || "", canEditMatrix, row.traces?.[d], row.earns?.[d], row.duals?.[d]);
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  buildMatrixMobileCards(data);
  await summaryReady;
}

function managerDeptRequestsUrl(kind) {
  if (state.user?.role === "manager") return `/api/requests/${kind}?scope=department&status=pending`;
  return `/api/requests/${kind}?status=pending`;
}

async function fetchCoveragePreview(kind, id) {
  try {
    return await api(`/api/requests/coverage-preview?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`);
  } catch {
    return null;
  }
}

function coverageBannerHtml(preview) {
  if (!preview) return "";
  if (preview.warnings && preview.warnings.length) {
    return `<div class="coverage-warn">${preview.warnings.map((w) => escapeHtml(w)).join("<br/>")}</div>`;
  }
  return `<div class="coverage-ok">Coverage stays healthy if you approve this.</div>`;
}

function compOffDetail(r) {
  if (r.kind === "earn") {
    if (r.earn_type === "joint_ca") {
      const nextDay = r.span_end_date || "next morning";
      return `Overnight C ${r.work_date || "—"} → A ${nextDay}`;
    }
    return `Earn ${r.earn_label || r.earn_type || "comp-off"} on ${r.work_date || "—"} (worked ${r.worked_shift || "—"})`;
  }
  return `Avail ${r.days || 1} day(s) ${r.start_date || "—"} → ${r.end_date || "—"}`;
}

function approvalKey(kind, id) {
  return `${kind}:${id}`;
}

function approvalSelectHtml(kind, request) {
  if (!canDecideRequests()) return "";
  const key = approvalKey(kind, request.id);
  const checked = state.selectedApprovalKeys.has(key) ? " checked" : "";
  return `<label class="approval-item-select"><input type="checkbox" data-approval-kind="${kind}" data-approval-id="${escapeHtml(request.id)}"${checked} /><span>Select</span></label>`;
}

function syncBulkApprovalToolbar(pendingKeys = null) {
  const toolbar = $("approval-bulk-toolbar");
  if (!toolbar) return;
  const isAdmin = canDecideRequests();
  show(toolbar, isAdmin);
  if (!isAdmin) return;
  const checkboxes = [...document.querySelectorAll("input[data-approval-kind][data-approval-id]")];
  const available = pendingKeys || new Set(checkboxes.map((box) => approvalKey(box.dataset.approvalKind, box.dataset.approvalId)));
  state.selectedApprovalKeys = new Set([...state.selectedApprovalKeys].filter((key) => available.has(key)));
  checkboxes.forEach((box) => {
    box.checked = state.selectedApprovalKeys.has(approvalKey(box.dataset.approvalKind, box.dataset.approvalId));
  });
  const selected = state.selectedApprovalKeys.size;
  const count = $("approval-selected-count");
  if (count) count.textContent = `${selected} selected`;
  const button = $("approval-bulk-approve");
  if (button) button.disabled = selected === 0;
  const all = $("approval-select-all");
  if (all) {
    all.checked = available.size > 0 && selected === available.size;
    all.indeterminate = selected > 0 && selected < available.size;
    all.disabled = available.size === 0;
  }
}

function bindApprovalSelectors(pendingKeys) {
  document.querySelectorAll("input[data-approval-kind][data-approval-id]").forEach((box) => {
    box.addEventListener("change", () => {
      const key = approvalKey(box.dataset.approvalKind, box.dataset.approvalId);
      if (box.checked) state.selectedApprovalKeys.add(key);
      else state.selectedApprovalKeys.delete(key);
      syncBulkApprovalToolbar(pendingKeys);
    });
  });
  syncBulkApprovalToolbar(pendingKeys);
}

async function refreshManagerQueues() {
  if (!state.user || !["manager", "admin"].includes(state.user.role)) return;
  const [lv, ch, co] = await Promise.all([
    api(managerDeptRequestsUrl("leave")),
    api(managerDeptRequestsUrl("shift-change")),
    api(managerDeptRequestsUrl("comp-off")),
  ]);
  const pendingKeys = new Set([
    ...(lv.requests || []).filter((r) => r.status === "pending").map((r) => approvalKey("leave", r.id)),
    ...(ch.requests || []).filter((r) => r.status === "pending").map((r) => approvalKey("shift-change", r.id)),
    ...(co.requests || []).filter((r) => r.status === "pending").map((r) => approvalKey("comp-off", r.id)),
  ]);

  if (state.user.role === "admin") {
    const summary = $("admin-pending-summary");
    if (summary) {
      const lp = (lv.requests || []).filter((r) => r.status === "pending").length;
      const sp = (ch.requests || []).filter((r) => r.status === "pending").length;
      const cp = (co.requests || []).filter((r) => r.status === "pending").length;
      summary.innerHTML =
        lp + sp + cp === 0
          ? '<span class="hint">No pending leave, shift-change, or comp-off approvals.</span>'
          : `<strong>${lp}</strong> leave · <strong>${sp}</strong> shift change · <strong>${cp}</strong> comp-off awaiting approval — open the <strong>Approvals</strong> tab.`;
    }
  }

  const box = $("mgr-leave-list");
  box.innerHTML = "";
  (lv.requests || []).forEach((r) => {
    if (r.status !== "pending") return;
    const div = document.createElement("div");
    div.className = "req-item pending";
    const deptBadge =
      state.user.role === "admin" && r.department_name
        ? `<span class="badge">${escapeHtml(r.department_name)}</span> `
        : "";
    div.innerHTML = `${approvalSelectHtml("leave", r)}<div>${deptBadge}<strong>${r.full_name}</strong> <span class="badge">${r.employee_id}</span></div>
      <div>${r.start_date} → ${r.end_date}</div><div class="hint">${escapeHtml(r.reason || "")}</div>
      <div class="coverage-slot" data-coverage-kind="leave" data-coverage-id="${escapeHtml(r.id)}">${loadingSpinnerHTML("Checking coverage…")}</div>`;
    if (!canDecideRequests()) {
      const wait = document.createElement("p");
      wait.className = "hint";
      wait.textContent = "Waiting for administrator approval.";
      div.appendChild(wait);
    }
    if (canDecideRequests()) {
      const actions = document.createElement("div");
      actions.className = "req-actions";
      actions.innerHTML = `<button type="button" class="btn" data-id="${r.id}" data-kind="leave" data-status="approved">Approve</button>
        <button type="button" class="btn secondary" data-id="${r.id}" data-kind="leave" data-status="rejected">Reject</button>`;
      div.appendChild(actions);
    }
    box.appendChild(div);
  });
  box.querySelectorAll('button[data-kind="leave"]').forEach((btn) => {
    btn.addEventListener("click", () => decideLeave(btn.dataset.id, btn.dataset.status));
  });
  box.querySelectorAll("[data-coverage-kind]").forEach((slot) => {
    fetchCoveragePreview(slot.dataset.coverageKind, slot.dataset.coverageId).then((preview) => {
      slot.innerHTML = coverageBannerHtml(preview);
    });
  });

  const cbox = $("mgr-change-list");
  cbox.innerHTML = "";
  (ch.requests || []).forEach((r) => {
    if (r.status !== "pending") return;
    const div = document.createElement("div");
    div.className = "req-item pending";
    const deptChg =
      state.user.role === "admin" && r.department_name
        ? `<span class="badge">${escapeHtml(r.department_name)}</span> `
        : "";
    div.innerHTML = `${approvalSelectHtml("shift-change", r)}<div>${deptChg}<strong>${r.full_name}</strong> <span class="badge">${r.employee_id}</span></div>
      <div>${escapeHtml(shiftChangeDetail(r))}</div><div class="hint">${escapeHtml(r.reason || "")}</div>
      <div class="coverage-slot" data-coverage-kind="shift" data-coverage-id="${escapeHtml(r.id)}">${loadingSpinnerHTML("Checking coverage…")}</div>`;
    if (!canDecideRequests()) {
      const wait = document.createElement("p");
      wait.className = "hint";
      wait.textContent = "Waiting for administrator approval.";
      div.appendChild(wait);
    } else {
      const actions = document.createElement("div");
      actions.className = "req-actions";
      actions.innerHTML = `<button type="button" class="btn" data-id="${r.id}" data-kind="chg" data-status="approved">Approve</button>
        <button type="button" class="btn secondary" data-id="${r.id}" data-kind="chg" data-status="rejected">Reject</button>`;
      div.appendChild(actions);
    }
    cbox.appendChild(div);
  });
  cbox.querySelectorAll('button[data-kind="chg"]').forEach((btn) => {
    btn.addEventListener("click", () => decideChange(btn.dataset.id, btn.dataset.status));
  });
  cbox.querySelectorAll("[data-coverage-kind]").forEach((slot) => {
    fetchCoveragePreview(slot.dataset.coverageKind, slot.dataset.coverageId).then((preview) => {
      slot.innerHTML = coverageBannerHtml(preview);
    });
  });

  const cobox = $("mgr-compoff-list");
  if (cobox) {
    cobox.innerHTML = "";
    (co.requests || []).forEach((r) => {
      if (r.status !== "pending") return;
      const div = document.createElement("div");
      div.className = "req-item pending";
      const deptCo =
        state.user.role === "admin" && r.department_name
          ? `<span class="badge">${escapeHtml(r.department_name)}</span> `
          : "";
      const coverage =
        r.kind === "avail"
          ? `<div class="coverage-slot" data-coverage-kind="compoff" data-coverage-id="${escapeHtml(r.id)}">${loadingSpinnerHTML("Checking coverage…")}</div>`
          : "";
      div.innerHTML = `${approvalSelectHtml("comp-off", r)}<div>${deptCo}<strong>${r.full_name}</strong> <span class="badge">${r.employee_id}</span></div>
        <div>${escapeHtml(compOffDetail(r))}</div><div class="hint">${escapeHtml(r.reason || "")}</div>${coverage}`;
      if (!canDecideRequests()) {
        const wait = document.createElement("p");
        wait.className = "hint";
        wait.textContent = "Waiting for administrator approval.";
        div.appendChild(wait);
      } else {
        const actions = document.createElement("div");
        actions.className = "req-actions";
        actions.innerHTML = `<button type="button" class="btn" data-id="${r.id}" data-kind="compoff" data-status="approved">Approve</button>
        <button type="button" class="btn secondary" data-id="${r.id}" data-kind="compoff" data-status="rejected">Reject</button>`;
        div.appendChild(actions);
      }
      cobox.appendChild(div);
    });
    cobox.querySelectorAll('button[data-kind="compoff"]').forEach((btn) => {
      btn.addEventListener("click", () => decideCompOff(btn.dataset.id, btn.dataset.status));
    });
    cobox.querySelectorAll("[data-coverage-kind]").forEach((slot) => {
      fetchCoveragePreview(slot.dataset.coverageKind, slot.dataset.coverageId).then((preview) => {
        slot.innerHTML = coverageBannerHtml(preview);
      });
    });
  }
  bindApprovalSelectors(pendingKeys);
}

function escapeHtml(s) {
  const text = String(s ?? "");
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function cleanAssistantPlain(text) {
  return String(text || "")
    .replace(/\*\*/g, "")
    .replace(/__/g, "")
    .replace(/[`#_]+/g, "")
    .replace(/\*/g, "")
    .replace(/^\s*[-–—•]+\s*/, "")
    .trim();
}

function formatAssistantMarkdown(raw) {
  const text = String(raw || "").replace(/\r\n/g, "\n").trim();
  if (!text) return "";
  const blocks = [];
  let bullets = [];
  const flushBullets = () => {
    if (!bullets.length) return;
    blocks.push(`<ul class="assistant-list">${bullets.map((item) => `<li>${escapeHtml(cleanAssistantPlain(item))}</li>`).join("")}</ul>`);
    bullets = [];
  };
  for (const line of text.split("\n")) {
    const heading = line.match(/^\s{0,3}#{1,6}\s+(.*)$/);
    if (heading) {
      flushBullets();
      blocks.push(`<p class="assistant-heading">${escapeHtml(cleanAssistantPlain(heading[1]))}</p>`);
      continue;
    }
    const bullet = line.match(/^\s*(?:[-*•–—]+|\d+[.)])\s*(.*)$/);
    if (bullet && cleanAssistantPlain(bullet[1])) {
      bullets.push(bullet[1]);
      continue;
    }
    if (!line.trim()) {
      flushBullets();
      continue;
    }
    flushBullets();
    blocks.push(`<p>${escapeHtml(cleanAssistantPlain(line))}</p>`);
  }
  flushBullets();
  return blocks.join("");
}

/** Accessible loading UI (replaces plain “Loading…” text in tables and panels). */
function loadingSpinnerHTML(caption = "Loading…") {
  const label = escapeHtml(caption);
  return `<div class="rs-loading" role="status" aria-live="polite" aria-busy="true"><div class="rs-spinner" aria-hidden="true"></div><span class="rs-loading-caption">${label}</span></div>`;
}

function fmtShortDateTime(iso) {
  if (!iso) return "—";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return String(iso);
  }
}

function showEmployeeRequestNotice(message, kind) {
  const el = $("emp-request-notice");
  if (!el) return;
  el.classList.remove("hidden", "success", "error");
  if (!message) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.textContent = message;
  el.classList.add(kind === "error" ? "error" : "success");
  if (kind === "success") {
    setTimeout(() => {
      if (el.textContent === message) {
        el.classList.add("hidden");
        el.textContent = "";
        el.classList.remove("success", "error");
      }
    }, 12000);
  }
}

async function refreshEmployeeRequestLog() {
  if (!state.user || !["employee", "manager"].includes(state.user.role)) return;
  const box = $("emp-request-log");
  if (!box) return;
  box.innerHTML = loadingSpinnerHTML("Loading your requests…");
  try {
    const [lv, ch, co] = await Promise.all([
      api("/api/requests/leave"),
      api("/api/requests/shift-change"),
      api("/api/requests/comp-off"),
    ]);
    const rows = [];
    (lv.requests || []).forEach((r) => {
      rows.push({
        kind: "leave",
        sort: r.created_at || "",
        detail: `${r.start_date} → ${r.end_date}`,
        reason: r.reason || "",
        status: r.status,
        created_at: r.created_at,
        decided_at: r.decided_at,
      });
    });
    (ch.requests || []).forEach((r) => {
      rows.push({
        kind: "shift_change",
        sort: r.created_at || "",
        detail: shiftChangeDetail(r),
        reason: r.reason || "",
        status: r.status,
        created_at: r.created_at,
        decided_at: r.decided_at,
      });
    });
    (co.requests || []).forEach((r) => {
      rows.push({
        kind: r.kind === "avail" ? "compoff_avail" : "compoff_earn",
        sort: r.created_at || "",
        detail: compOffDetail(r),
        reason: r.reason || "",
        status: r.status,
        created_at: r.created_at,
        decided_at: r.decided_at,
      });
    });
    rows.sort((a, b) => String(b.sort).localeCompare(String(a.sort)));

    if (rows.length === 0) {
      box.innerHTML = '<p class="hint">No requests yet. Submit leave, a shift change, or a comp-off above.</p>';
      return;
    }

    const wrap = document.createElement("div");
    wrap.className = "table-scroll emp-log-table-wrap";
    const tbl = document.createElement("table");
    tbl.className = "matrix log-table";
    tbl.innerHTML =
      "<thead><tr><th>Type</th><th>Details</th><th>Submitted</th><th>Status</th><th>Decision time</th></tr></thead>";
    const tb = document.createElement("tbody");
    rows.forEach((r) => {
      const tr = document.createElement("tr");
      const typeLabel =
        r.kind === "leave"
          ? "Leave"
          : r.kind === "compoff_earn"
            ? "Earn comp-off"
            : r.kind === "compoff_avail"
              ? "Avail comp-off"
              : "Shift change";
      const st = (r.status || "pending").toLowerCase();
      const badgeClass =
        st === "approved" ? "status-approved" : st === "rejected" ? "status-rejected" : "status-pending";
      tr.innerHTML = `<td>${typeLabel}</td><td>${escapeHtml(r.detail)}<br/><span class="hint">${escapeHtml(r.reason || "—")}</span></td><td>${escapeHtml(fmtShortDateTime(r.created_at))}</td><td><span class="badge ${badgeClass}">${escapeHtml(st)}</span></td><td>${escapeHtml(fmtShortDateTime(r.decided_at))}</td>`;
      tb.appendChild(tr);
    });
    tbl.appendChild(tb);
    wrap.appendChild(tbl);
    box.innerHTML = "";
    box.appendChild(wrap);
  } catch (e) {
    box.innerHTML = `<p class="error">${escapeHtml(e?.message || String(e))}</p>`;
  }
}

async function confirmCoverageIfNeeded(kind, id, status) {
  if (status !== "approved") return true;
  const preview = await fetchCoveragePreview(kind, id);
  if (!preview?.warnings?.length) return true;
  return window.confirm(`${preview.warnings.join("\n\n")}\n\nApprove anyway?`);
}

async function bulkApproveSelectedRequests() {
  const button = $("approval-bulk-approve");
  const message = $("approval-bulk-msg");
  const items = [...state.selectedApprovalKeys].map((key) => {
    const separator = key.indexOf(":");
    return { kind: key.slice(0, separator), id: key.slice(separator + 1) };
  });
  if (!items.length || !canDecideRequests()) return;
  if (!window.confirm(`Approve ${items.length} selected request${items.length === 1 ? "" : "s"}?`)) return;

  button.disabled = true;
  button.textContent = "Checking…";
  if (message) message.textContent = "Checking coverage before approval…";
  try {
    const coverageKinds = { leave: "leave", "shift-change": "shift", "comp-off": "compoff" };
    const previews = await Promise.all(
      items.map((item) => fetchCoveragePreview(coverageKinds[item.kind], item.id)),
    );
    const warnings = previews.flatMap((preview) => preview?.warnings || []);
    if (warnings.length && !window.confirm(`${warnings.slice(0, 12).join("\n\n")}${warnings.length > 12 ? `\n\n…and ${warnings.length - 12} more warning(s).` : ""}\n\nApprove the selected requests anyway?`)) {
      return;
    }

    button.textContent = "Approving…";
    const result = await api("/api/requests/bulk-decide", {
      method: "POST",
      body: JSON.stringify({ status: "approved", items }),
    });
    (result.results || []).filter((row) => row.ok).forEach((row) => {
      state.selectedApprovalKeys.delete(approvalKey(row.kind, row.id));
    });
    const failureDetails = (result.results || []).filter((row) => !row.ok).map((row) => row.detail).filter(Boolean);
    if (message) {
      message.textContent = result.failed
        ? `Approved ${result.succeeded}; ${result.failed} failed${failureDetails.length ? `: ${failureDetails.slice(0, 2).join("; ")}` : "."}`
        : `Approved ${result.succeeded} request${result.succeeded === 1 ? "" : "s"}.`;
      message.classList.toggle("error", Boolean(result.failed));
    }
    await refreshManagerQueues();
    if (state.calendar) state.calendar.refetchEvents();
    await Promise.all([
      refreshTable(),
      refreshTodayHome().catch(() => {}),
      refreshCompOffBalance().catch(() => {}),
      refreshAdminRequestLog().catch(() => {}),
    ]);
  } catch (error) {
    if (message) {
      message.textContent = error?.message || String(error);
      message.classList.add("error");
    }
  } finally {
    button.textContent = "Approve selected";
    syncBulkApprovalToolbar();
  }
}

$("approval-select-all")?.addEventListener("change", (event) => {
  const boxes = [...document.querySelectorAll("input[data-approval-kind][data-approval-id]")];
  boxes.forEach((box) => {
    const key = approvalKey(box.dataset.approvalKind, box.dataset.approvalId);
    box.checked = event.currentTarget.checked;
    if (box.checked) state.selectedApprovalKeys.add(key);
    else state.selectedApprovalKeys.delete(key);
  });
  syncBulkApprovalToolbar();
});
$("approval-bulk-approve")?.addEventListener("click", bulkApproveSelectedRequests);

async function decideLeave(id, status) {
  if (!(await confirmCoverageIfNeeded("leave", id, status))) return;
  await api(`/api/requests/leave/${id}/decide`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
  await refreshManagerQueues();
  if (state.calendar) state.calendar.refetchEvents();
  await refreshTable();
  await refreshTodayHome().catch(() => {});
  if (state.user.role === "admin") await refreshAdminRequestLog();
  if (state.user.role === "manager") {
    await refreshManagerRequestLog();
    await refreshManagerInlineApprovalsLog();
    $("mgr-approvals-activity-log")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

async function decideChange(id, status) {
  if (!(await confirmCoverageIfNeeded("shift", id, status))) return;
  await api(`/api/requests/shift-change/${id}/decide`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
  await refreshManagerQueues();
  if (state.calendar) state.calendar.refetchEvents();
  await refreshTable();
  await refreshTodayHome().catch(() => {});
  if (state.user.role === "admin") await refreshAdminRequestLog();
  if (state.user.role === "manager") {
    await refreshManagerRequestLog();
    await refreshManagerInlineApprovalsLog();
    $("mgr-approvals-activity-log")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

async function decideCompOff(id, status) {
  if (!(await confirmCoverageIfNeeded("compoff", id, status))) return;
  await api(`/api/requests/comp-off/${id}/decide`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
  await refreshManagerQueues();
  if (state.calendar) state.calendar.refetchEvents();
  await refreshTable();
  await refreshCompOffBalance().catch(() => {});
  await refreshTodayHome().catch(() => {});
  if (state.user.role === "admin") await refreshAdminRequestLog();
  if (state.user.role === "manager") {
    await refreshManagerRequestLog();
    await refreshManagerInlineApprovalsLog();
    $("mgr-approvals-activity-log")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

async function refreshCompOffBalance() {
  const hint = $("compoff-balance-hint");
  const count = $("compoff-balance-count");
  const own = $("emp-co-own");
  const ownHint = $("emp-co-own-hint");
  const ownCount = $("emp-co-own-count");
  const ownList = $("emp-co-own-list");
  const role = state.user?.role;
  if (own) show(own, role === "employee" || role === "manager");
  if (!state.user) return;
  try {
    const data = await api("/api/requests/comp-off/balance");
    state.compOffBalance = data;
    const available = data.available || 0;
    const earned = data.earned || available + (data.used || 0) + (data.reserved || 0);
    const credits = data.credits || [];
    const bits = [
      `${earned} earned`,
      `${available} ready to use against leave`,
    ];
    if (data.reserved) bits.push(`${data.reserved} reserved on a pending apply.`);
    if (data.pending_earn) bits.push(`${data.pending_earn} earn request(s) waiting approval.`);
    if (data.used) bits.push(`${data.used} already used as CO on the roster.`);
    if (count) count.textContent = String(available);
    if (hint) hint.textContent = bits.join(" · ");
    const chip = $("emp-co-chip");
    if (chip) {
      chip.textContent = earned ? `${earned} earned` : `${available} CO`;
      if (available && earned !== available) chip.textContent = `${earned} earned · ${available} ready`;
      chip.title = bits.join(" · ");
      show(chip, role === "employee");
    }
    const ledger = $("compoff-ledger");
    const rowsHtml = credits.length
      ? credits
          .map((c) => {
            const status = c.status || "—";
            const used = c.used_on ? ` · roster CO on ${c.used_on}` : "";
            return `<div class="compoff-ledger-row"><strong>${escapeHtml(c.work_date || "—")}</strong><span>${escapeHtml(c.earn_label || c.earn_type || "earn")} · ${escapeHtml(c.worked_shift || "—")} · ${escapeHtml(status)}${escapeHtml(used)}</span></div>`;
          })
          .join("")
      : '<p class="hint">No generated credits yet. Work a leave, week off, holiday, or a joint extra shift, then get it approved.</p>';
    if (ledger) ledger.innerHTML = rowsHtml;
    if (ownCount) ownCount.textContent = String(earned);
    if (ownHint) ownHint.textContent = bits.join(" · ");
    if (ownList) ownList.innerHTML = rowsHtml;
  } catch (e) {
    if (hint) hint.textContent = e.message || "Could not load your comp-off bank.";
    if (count) count.textContent = "—";
    if (ownHint) ownHint.textContent = e.message || "Could not load your generated comp-off.";
    if (ownCount) ownCount.textContent = "—";
  }
}

function renderCompOffLedgerTable(root, users, showDept) {
  if (!root) return;
  const rows = users || [];
  if (!rows.length) {
    root.innerHTML = '<p class="hint">No people in this scope yet.</p>';
    return;
  }
  const head = `<tr>
      <th>Name</th>
      ${showDept ? "<th>Dept</th>" : ""}
      <th>Earned</th>
      <th>Ready</th>
      <th>Pending</th>
      <th>Used</th>
      <th>Status</th>
    </tr>`;
  const body = rows
    .map((u) => {
      const pending = (u.pending_earn || 0) + (u.pending_avail_days || 0);
      const statusLabel =
        u.status === "pending" ? "Pending" : u.status === "banked" ? "Banked" : u.status === "used" ? "Used" : "None";
      const trail = (u.credits || [])
        .filter((c) => c.used_on)
        .slice(0, 4)
        .map((c) => `${c.used_on} ← ${c.work_date || "?"}`)
        .join("; ");
      return `<tr>
        <td><strong>${escapeHtml(u.full_name || "—")}</strong><div class="hint">${escapeHtml(u.employee_id || "")}${trail ? ` · ${escapeHtml(trail)}` : ""}</div></td>
        ${showDept ? `<td>${escapeHtml(u.department_name || "—")}</td>` : ""}
        <td>${u.earned || 0}</td>
        <td>${u.available || 0}</td>
        <td>${pending}</td>
        <td>${u.used || 0}</td>
        <td><span class="badge ${u.status === "pending" ? "status-pending" : ""}">${escapeHtml(statusLabel)}</span></td>
      </tr>`;
    })
    .join("");
  root.innerHTML = `<table class="admin-records-table co-ledger-table"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

async function refreshCompOffLedger() {
  const role = state.user?.role;
  const adminRoot = $("admin-co-ledger");
  const mgrRoot = $("mgr-co-ledger");
  if (role === "admin" && adminRoot) {
    adminRoot.innerHTML = loadingSpinnerHTML("Loading comp-off bank…");
    try {
      const dept = $("admin-co-dept")?.value || "";
      const qs = dept ? `?department_id=${encodeURIComponent(dept)}` : "";
      const data = await api(`/api/requests/comp-off/ledger${qs}`);
      renderCompOffLedgerTable(adminRoot, data.users, !dept);
    } catch (e) {
      adminRoot.innerHTML = `<p class="error">${escapeHtml(e.message || String(e))}</p>`;
    }
  }
  if (role === "manager" && mgrRoot) {
    mgrRoot.innerHTML = loadingSpinnerHTML("Loading department comp-off bank…");
    try {
      const data = await api("/api/requests/comp-off/ledger");
      renderCompOffLedgerTable(mgrRoot, data.users, false);
    } catch (e) {
      mgrRoot.innerHTML = `<p class="error">${escapeHtml(e.message || String(e))}</p>`;
    }
  }
}

async function refreshManagerRoster() {
  if (!state.user || !["manager", "admin"].includes(state.user.role)) return;
  const tbody = $("mgr-roster-body");
  const selMember = $("mgr-assign-member");
  const msg = $("mgr-assign-msg");
  if (!tbody || !selMember) return;

  tbody.innerHTML = `<tr><td colspan="3" class="matrix-loading-cell matrix-loading-cell--tight">${loadingSpinnerHTML("Loading team…")}</td></tr>`;
  selMember.innerHTML = "";
  const ph = document.createElement("option");
  ph.value = "";
  ph.textContent = "Select team member…";
  selMember.appendChild(ph);

  let url = "/api/users";
  if (state.user.role === "admin") {
    const did = $("mgr-roster-dept") && $("mgr-roster-dept").value;
    if (!did) {
      tbody.innerHTML = "";
      if (msg) msg.textContent = "Choose a department above to load its team.";
      return;
    }
    url += `?department_id=${encodeURIComponent(did)}`;
  }

  let data;
  try {
    data = await api(url);
  } catch (e) {
    tbody.innerHTML = "";
    if (msg) msg.textContent = e.message;
    return;
  }

  const users = data.users || [];
  tbody.innerHTML = "";
  users.forEach((u) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${escapeHtml(u.employee_id)}</td><td>${escapeHtml(u.full_name)}</td><td>${escapeHtml(u.role)}</td>`;
    tbody.appendChild(tr);
    const o = document.createElement("option");
    o.value = u.employee_id;
    o.textContent = `${u.full_name} (${u.employee_id})`;
    selMember.appendChild(o);
  });

  if (msg) {
    msg.textContent =
      users.length === 0
        ? "No users found for this department."
        : `${users.length} people — pick one below to assign a shift.`;
  }
}

function requestLogStatusBadge(st) {
  const s = (st || "pending").toLowerCase();
  const cls =
    s === "approved" ? "status-approved" : s === "rejected" ? "status-rejected" : "status-pending";
  return `<span class="badge ${cls}">${escapeHtml(s)}</span>`;
}

/** @param {{ requests?: unknown[] }} lv @param {{ requests?: unknown[] }} ch */
function renderRequestActivityTables(lv, ch, leaveBox, shiftBox, showDeptColumn) {
  if (!leaveBox || !shiftBox) return;
  const deptTh = showDeptColumn ? "<th>Dept</th>" : "";
  const colGroup = `<colgroup>${showDeptColumn ? '<col class="activity-col-dept">' : ""}<col class="activity-col-person"><col class="activity-col-request"><col class="activity-col-status"><col class="activity-col-timeline"><col class="activity-col-decider"></colgroup>`;

  const tblL = document.createElement("table");
  tblL.className = "matrix log-table activity-log-table";
  tblL.innerHTML = `${colGroup}<thead><tr>${deptTh}<th>Employee</th><th>Leave request</th><th>Status</th><th>Submitted / decided</th><th>Decided by</th></tr></thead>`;
  const tbL = document.createElement("tbody");
  (lv.requests || []).forEach((r) => {
    const tr = document.createElement("tr");
    const dec = r.decided_by_name
      ? `${escapeHtml(r.decided_by_name)} (${escapeHtml(r.decided_by_employee_id || "")})`
      : "—";
    const det = `${escapeHtml(r.start_date)} → ${escapeHtml(r.end_date)}`;
    const deptCell = showDeptColumn ? `<td data-label="Department">${escapeHtml(r.department_name || "—")}</td>` : "";
    tr.innerHTML = `${deptCell}<td data-label="Employee"><strong>${escapeHtml(r.full_name)}</strong><br/><span class="hint">${escapeHtml(r.employee_id)}</span></td><td data-label="Leave request"><strong>${det}</strong><br/><span class="hint">${escapeHtml(r.reason || "No reason supplied")}</span></td><td data-label="Status">${requestLogStatusBadge(r.status)}</td><td data-label="Timeline"><span class="activity-time-label">Sent</span> ${escapeHtml(fmtShortDateTime(r.created_at))}<br/><span class="activity-time-label">Done</span> ${escapeHtml(fmtShortDateTime(r.decided_at))}</td><td data-label="Decided by">${dec}</td>`;
    tbL.appendChild(tr);
  });
  tblL.appendChild(tbL);
  leaveBox.innerHTML = "";
  if ((lv.requests || []).length === 0) {
    leaveBox.innerHTML = '<p class="hint">No leave requests match this filter.</p>';
  } else {
    leaveBox.appendChild(tblL);
  }

  const tblS = document.createElement("table");
  tblS.className = "matrix log-table activity-log-table";
  tblS.innerHTML = `${colGroup}<thead><tr>${deptTh}<th>Employee</th><th>Shift request</th><th>Status</th><th>Submitted / decided</th><th>Decided by</th></tr></thead>`;
  const tbS = document.createElement("tbody");
  (ch.requests || []).forEach((r) => {
    const tr = document.createElement("tr");
    const dec = r.decided_by_name
      ? `${escapeHtml(r.decided_by_name)} (${escapeHtml(r.decided_by_employee_id || "")})`
      : "—";
    const det = escapeHtml(shiftChangeDetail(r));
    const deptCell = showDeptColumn ? `<td data-label="Department">${escapeHtml(r.department_name || "—")}</td>` : "";
    tr.innerHTML = `${deptCell}<td data-label="Employee"><strong>${escapeHtml(r.full_name)}</strong><br/><span class="hint">${escapeHtml(r.employee_id)}</span></td><td data-label="Shift request"><strong>${det}</strong><br/><span class="hint">${escapeHtml(r.reason || "No reason supplied")}</span></td><td data-label="Status">${requestLogStatusBadge(r.status)}</td><td data-label="Timeline"><span class="activity-time-label">Sent</span> ${escapeHtml(fmtShortDateTime(r.created_at))}<br/><span class="activity-time-label">Done</span> ${escapeHtml(fmtShortDateTime(r.decided_at))}</td><td data-label="Decided by">${dec}</td>`;
    tbS.appendChild(tr);
  });
  tblS.appendChild(tbS);
  shiftBox.innerHTML = "";
  if ((ch.requests || []).length === 0) {
    shiftBox.innerHTML = '<p class="hint">No shift change requests match this filter.</p>';
  } else {
    shiftBox.appendChild(tblS);
  }
}

function renderCompOffActivityTable(co, box, showDeptColumn) {
  if (!box) return;
  const deptTh = showDeptColumn ? "<th>Dept</th>" : "";
  const colGroup = `<colgroup>${showDeptColumn ? '<col class="activity-col-dept">' : ""}<col class="activity-col-person"><col class="activity-col-request"><col class="activity-col-status"><col class="activity-col-timeline"><col class="activity-col-decider"></colgroup>`;
  const tbl = document.createElement("table");
  tbl.className = "matrix log-table activity-log-table";
  tbl.innerHTML = `${colGroup}<thead><tr>${deptTh}<th>Employee</th><th>Comp-off request</th><th>Status</th><th>Submitted / decided</th><th>Decided by</th></tr></thead>`;
  const tb = document.createElement("tbody");
  (co.requests || []).forEach((r) => {
    const tr = document.createElement("tr");
    const dec = r.decided_by_name
      ? `${escapeHtml(r.decided_by_name)} (${escapeHtml(r.decided_by_employee_id || "")})`
      : "—";
    const det = compOffDetail(r);
    const deptCell = showDeptColumn ? `<td data-label="Department">${escapeHtml(r.department_name || "—")}</td>` : "";
    tr.innerHTML = `${deptCell}<td data-label="Employee"><strong>${escapeHtml(r.full_name)}</strong><br/><span class="hint">${escapeHtml(r.employee_id)}</span></td><td data-label="Comp-off request"><strong>${escapeHtml(det)}</strong><br/><span class="hint">${escapeHtml(r.reason || "No reason supplied")}</span></td><td data-label="Status">${requestLogStatusBadge(r.status)}</td><td data-label="Timeline"><span class="activity-time-label">Sent</span> ${escapeHtml(fmtShortDateTime(r.created_at))}<br/><span class="activity-time-label">Done</span> ${escapeHtml(fmtShortDateTime(r.decided_at))}</td><td data-label="Decided by">${dec}</td>`;
    tb.appendChild(tr);
  });
  tbl.appendChild(tb);
  box.innerHTML = "";
  if ((co.requests || []).length === 0) {
    box.innerHTML = '<p class="hint">No comp-off requests match this filter.</p>';
  } else {
    box.appendChild(tbl);
  }
}

/** Load department-scoped leave + shift-change history for managers (same API as Approval log tab). */
async function fetchAndRenderManagerDeptRequestLog(leaveBox, shiftBox, showDeptColumn, compoffBox) {
  if (state.user?.role !== "manager") return;
  if (!leaveBox || !shiftBox) return;
  leaveBox.innerHTML = loadingSpinnerHTML("Loading leave history…");
  shiftBox.innerHTML = loadingSpinnerHTML("Loading shift changes…");
  if (compoffBox) compoffBox.innerHTML = loadingSpinnerHTML("Loading comp-off history…");
  try {
    const [lv, ch, co] = await Promise.all([
      api(managerDeptRequestsUrl("leave")),
      api(managerDeptRequestsUrl("shift-change")),
      api(managerDeptRequestsUrl("comp-off")),
    ]);
    renderRequestActivityTables(lv, ch, leaveBox, shiftBox, showDeptColumn);
    renderCompOffActivityTable(co, compoffBox, showDeptColumn);
  } catch (e) {
    leaveBox.innerHTML = `<p class="error">${escapeHtml(e.message || String(e))}</p>`;
    shiftBox.innerHTML = "";
    if (compoffBox) compoffBox.innerHTML = "";
  }
}

async function refreshManagerRequestLog() {
  await fetchAndRenderManagerDeptRequestLog($("mgr-records-leave"), $("mgr-records-shift"), true, $("mgr-records-compoff"));
}

async function refreshManagerInlineApprovalsLog() {
  await fetchAndRenderManagerDeptRequestLog(
    $("mgr-approvals-leave-log"),
    $("mgr-approvals-shift-log"),
    true,
    $("mgr-approvals-compoff-log"),
  );
}

async function refreshAdminRequestLog() {
  if (state.user.role !== "admin") return;
  const dept = $("admin-records-dept")?.value || "";
  const q = dept ? `?department_id=${encodeURIComponent(dept)}` : "";
  const leaveBox = $("admin-records-leave");
  const shiftBox = $("admin-records-shift");
  const coBox = $("admin-records-compoff");
  if (!leaveBox || !shiftBox) return;
  leaveBox.innerHTML = loadingSpinnerHTML("Loading leave history…");
  shiftBox.innerHTML = loadingSpinnerHTML("Loading shift changes…");
  if (coBox) coBox.innerHTML = loadingSpinnerHTML("Loading comp-off history…");
  try {
    const [lv, ch, co] = await Promise.all([
      api(`/api/requests/leave${q}`),
      api(`/api/requests/shift-change${q}`),
      api(`/api/requests/comp-off${q}`),
    ]);
    renderRequestActivityTables(lv, ch, leaveBox, shiftBox, true);
    renderCompOffActivityTable(co, coBox, true);
  } catch (e) {
    leaveBox.innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`;
    shiftBox.innerHTML = "";
    if (coBox) coBox.innerHTML = "";
  }
}

async function refreshAdminDeptList() {
  if (state.user.role !== "admin") return;
  const box = $("admin-dept-list");
  if (!box) return;
  box.innerHTML = loadingSpinnerHTML("Loading departments…");
  try {
    const data = await api("/api/departments");
    const tbl = document.createElement("table");
    tbl.className = "matrix";
    tbl.innerHTML = "<thead><tr><th>Department</th><th></th></tr></thead>";
    const tb = document.createElement("tbody");
    (data.departments || []).forEach((d) => {
      const tr = document.createElement("tr");
      const tdN = document.createElement("td");
      tdN.textContent = d.name;
      const tdAct = document.createElement("td");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn danger";
      btn.textContent = "Delete department";
      btn.addEventListener("click", async () => {
        if (
          !confirm(
            `Delete department "${d.name}"? Users in this department will no longer be linked to a department.`,
          )
        )
          return;
        await api(`/api/departments/${d.id}`, { method: "DELETE" });
        $("dept-msg").textContent = `Removed department ${d.name}.`;
        await loadDepartments();
        await refreshAdminDeptList();
        await refreshAdminUsers();
        await refreshAdminRequestLog().catch(() => {});
      });
      tdAct.appendChild(btn);
      tr.appendChild(tdN);
      tr.appendChild(tdAct);
      tb.appendChild(tr);
    });
    tbl.appendChild(tb);
    box.innerHTML = "";
    box.appendChild(tbl);
  } catch (e) {
    box.innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`;
  }
}

async function refreshAdminUsers() {
  if (state.user?.role !== "admin") return;
  const wrap = $("admin-users");
  if (!wrap) return;
  wrap.innerHTML = loadingSpinnerHTML("Loading users…");
  const filt = $("admin-user-dept-filter")?.value || "";
  let url = "/api/users";
  if (filt) url += `?department_id=${encodeURIComponent(filt)}`;
  let data;
  try {
    data = await api(url);
  } catch (e) {
    wrap.innerHTML = `<p class="error">${escapeHtml(e.message || String(e))}</p>`;
    return;
  }
  wrap.innerHTML = "";
  const tbl = document.createElement("table");
  tbl.className = "matrix";
  tbl.innerHTML =
    "<thead><tr><th>Employee ID</th><th>Name</th><th>Department</th><th>Roster category</th><th>Set role</th><th>User actions</th></tr></thead>";
  const tb = document.createElement("tbody");
  const myId = String(state.user.id || "");
  (data.users || []).forEach((u) => {
    const tr = document.createElement("tr");

    const tdEmp = document.createElement("td");
    tdEmp.textContent = u.employee_id;

    const tdName = document.createElement("td");
    tdName.textContent = u.full_name;

    const tdDept = document.createElement("td");
    tdDept.textContent = u.department_name || "—";

    const tdRole = document.createElement("td");
    tdRole.className = "admin-user-role-cell";
    const roleWrap = document.createElement("div");
    roleWrap.className = "admin-user-role-wrap";
    const sel = document.createElement("select");
    ["employee", "manager", "admin"].forEach((r) => {
      const o = document.createElement("option");
      o.value = r;
      o.textContent = r;
      if (u.role === r) o.selected = true;
      sel.appendChild(o);
    });
    const btnSave = document.createElement("button");
    btnSave.type = "button";
    btnSave.className = "btn secondary admin-save-btn";
    btnSave.textContent = "Save";
    btnSave.addEventListener("click", async () => {
      await api(`/api/users/${u.id}/role`, {
        method: "PATCH",
        body: JSON.stringify({ role: sel.value }),
      });
      await refreshAdminUsers();
      await refreshManagerRoster().catch(() => {});
    });
    roleWrap.appendChild(sel);
    roleWrap.appendChild(btnSave);
    tdRole.appendChild(roleWrap);

    const tdDel = document.createElement("td");
    tdDel.className = "admin-user-actions-cell";
    if (String(u.id) !== myId) {
      const actionWrap = document.createElement("div");
      actionWrap.className = "admin-user-actions-wrap";
      const btnReset = document.createElement("button");
      btnReset.type = "button";
      btnReset.className = "btn admin-reset-btn";
      btnReset.textContent = "Reset password";
      btnReset.addEventListener("click", async () => {
        const pw = prompt(`Enter a new temporary password for ${u.full_name} (${u.employee_id}):`);
        if (pw === null) return;
        const next = String(pw).trim();
        if (next.length < 6) {
          alert("Password must be at least 6 characters.");
          return;
        }
        await api(`/api/users/${u.id}/password`, {
          method: "PATCH",
          body: JSON.stringify({ password: next }),
        });
        alert(`Password reset for ${u.full_name} (${u.employee_id}). Share it securely.`);
      });
      actionWrap.appendChild(btnReset);

      const btnDel = document.createElement("button");
      btnDel.type = "button";
      btnDel.className = "btn danger";
      btnDel.textContent = "Delete";
      btnDel.addEventListener("click", async () => {
        if (!confirm(`Remove ${u.full_name} (${u.employee_id}) from the system?`)) return;
        await api(`/api/users/${u.id}`, { method: "DELETE" });
        await refreshAdminUsers();
        await refreshManagerRoster().catch(() => {});
      });
      actionWrap.appendChild(btnDel);
      tdDel.appendChild(actionWrap);
    } else {
      tdDel.innerHTML = '<span class="hint">—</span>';
    }

    tr.appendChild(tdEmp);
    tr.appendChild(tdName);
    tr.appendChild(tdDept);
    tr.appendChild(buildRosterCategoryCell(u));
    tr.appendChild(tdRole);
    tr.appendChild(tdDel);
    tb.appendChild(tr);
  });
  tbl.appendChild(tb);
  wrap.appendChild(tbl);
}

async function refreshRegistrationRequests() {
  if (state.user?.role !== "admin") return;
  const root = $("registration-requests");
  if (!root) return;
  root.innerHTML = loadingSpinnerHTML("Loading registration requests…");
  try {
    const data = await api("/api/auth/registration-requests");
    const requests = data.requests || [];
    if (!requests.length) {
      root.innerHTML = '<div class="empty-approval-state"><strong>All caught up</strong><span>No registrations are waiting for approval.</span></div>';
      return;
    }
    root.innerHTML = `<div class="registration-request-list">${requests.map((item) => `
      <article class="registration-request" data-registration-id="${escapeHtml(item.id)}">
        <div><strong>${escapeHtml(item.full_name)}</strong><span>${escapeHtml(item.employee_id)} · ${escapeHtml(item.department_name || "No department")}</span></div>
        <span class="badge ${escapeHtml(item.role)}">${escapeHtml(item.role)}</span>
        <div class="registration-request-actions">
          <button type="button" class="btn secondary" data-registration-action="reject">Reject</button>
          <button type="button" class="btn" data-registration-action="approve">Approve</button>
        </div>
      </article>`).join("")}</div>`;
  } catch (error) {
    root.innerHTML = `<p class="error">${escapeHtml(error.message || String(error))}</p>`;
  }
}

function mountScheduleForRole(role) {
  const block = $("schedule-block");
  if (!block) return;
  let mount = $("emp-sched-mount");
  if (role === "manager") mount = $("mgr-sched-mount");
  if (role === "admin") mount = $("adm-sched-mount");
  if (mount) mount.appendChild(block);
}

function mountRequestTools(role) {
  const tools = $("employee-tools");
  if (!tools) return;
  if (role === "manager") {
    $("mgr-requests-mount")?.appendChild(tools);
    show(tools, true);
    return;
  }
  const mount =
    $("emp-apply-inline") || document.querySelector('.dash-pane[data-dash="employee"][data-tab="requests"]');
  if (mount) mount.appendChild(tools);
  show(tools, false);
  show($("emp-schedule-quick"), false);
}

const TASK_COLUMNS = [
  { id: "todo", label: "To do" },
  { id: "in_progress", label: "In progress" },
  { id: "done", label: "Done" },
];

const TASK_TABLE_COL_ORDER = { todo: 0, in_progress: 1, done: 2 };

function taskTableStatusLabel(column) {
  if (column === "todo") return "TO DO";
  if (column === "in_progress") return "IN PROGRESS";
  if (column === "done") return "DONE";
  return String(column || "—").toUpperCase();
}

function sortedTasksForTable(tasks) {
  return [...(tasks || [])].sort((a, b) => {
    const ca = TASK_TABLE_COL_ORDER[a.column] ?? 99;
    const cb = TASK_TABLE_COL_ORDER[b.column] ?? 99;
    if (ca !== cb) return ca - cb;
    return (Number(b.priority) || 0) - (Number(a.priority) || 0);
  });
}

async function onTaskTableActionClick(ev) {
  const move = ev.target.closest("[data-task-move]");
  const del = ev.target.closest("[data-task-del]");
  const progress = ev.target.closest("[data-task-progress]");
  const stage = ev.target.closest("[data-task-stage]");
  if (stage) {
    const id = stage.getAttribute("data-task-id");
    const progressStage = stage.getAttribute("data-task-stage");
    const label = { day_1: "Day 1", day_2: "Day 2", day_3: "Day 3", closed: "Close" }[progressStage] || "Progress";
    const comment = prompt(`${label} status — add a short comment about progress:`);
    if (!comment?.trim()) return;
    try {
      const updated = await api(`/api/tasks/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ progress_stage: progressStage, progress_update: comment.trim() }),
      });
      state.tasks = state.tasks.map((task) => task.id === id ? updated : task);
      renderKanbanFromTasks(state.tasks);
      refreshProjects(true).catch(() => {});
    } catch (e) {
      alert(e.message || String(e));
    }
    return;
  }
  if (progress) {
    const id = progress.getAttribute("data-task-progress");
    const message = prompt("Add a short progress update for your team:");
    if (!message?.trim()) return;
    try {
      const updated = await api(`/api/tasks/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ progress_update: message.trim() }),
      });
      state.tasks = state.tasks.map((task) => task.id === id ? updated : task);
      renderKanbanFromTasks(state.tasks);
    } catch (e) {
      alert(e.message || String(e));
    }
    return;
  }
  if (move) {
    const id = move.getAttribute("data-task-move");
    const col = move.getAttribute("data-col");
    const previous = state.tasks;
    state.tasks = state.tasks.map((task) => task.id === id ? { ...task, column: col, updated_at: new Date().toISOString() } : task);
    renderKanbanFromTasks(state.tasks);
    try {
      const updated = await api(`/api/tasks/${id}`, { method: "PATCH", body: JSON.stringify({ column: col }) });
      state.tasks = state.tasks.map((task) => task.id === id ? updated : task);
      renderKanbanFromTasks(state.tasks);
    } catch (e) {
      state.tasks = previous;
      renderKanbanFromTasks(state.tasks);
      alert(e.message || String(e));
    }
    return;
  }
  if (del) {
    if (!confirm("Delete this task?")) return;
    const id = del.getAttribute("data-task-del");
    const previous = state.tasks;
    state.tasks = state.tasks.filter((task) => task.id !== id);
    renderKanbanFromTasks(state.tasks);
    try {
      await api(`/api/tasks/${id}`, { method: "DELETE" });
    } catch (e) {
      state.tasks = previous;
      renderKanbanFromTasks(state.tasks);
      alert(e.message || String(e));
    }
  }
}

function buildTaskTableRow(task) {
  const pri = Math.min(5, Math.max(1, Number(task.priority) || 3));
  const col = TASK_TABLE_COL_ORDER[task.column] !== undefined ? task.column : "todo";
  const assigneeHtml =
    task.assignee_names && task.assignee_names.length
      ? task.assignee_names.map((n) => escapeHtml(n)).join(", ")
      : '<span class="kanban-table-muted">—</span>';
  const rawDesc = (task.description || "").trim();
  const descHtml =
    rawDesc.length > 0
      ? `<div class="kanban-table-desc">${escapeHtml(rawDesc.slice(0, 140))}${rawDesc.length > 140 ? "…" : ""}</div>`
      : "";
  const canEdit = tasksCanEdit();
  const closed = task.progress_stage === "closed" || task.column === "done";
  const actionsHtml = canEdit
    ? `<td class="kanban-table-td-actions">${closed ? "" : TASK_COLUMNS.map((c) =>
        c.id === task.column
          ? ""
          : `<button type="button" class="kanban-table-act" data-task-move="${escapeHtml(task.id)}" data-col="${c.id}">${escapeHtml(c.label)}</button>`,
      ).join(" ")}<button type="button" class="kanban-table-act kanban-table-act-del" data-task-del="${escapeHtml(task.id)}">Delete</button></td>`
    : "";
  const tr = document.createElement("tr");
  tr.className = `kanban-table-tr kanban-table-tr--${col}`;
  tr.innerHTML = `
    ${canEdit ? `<td class="kanban-table-td-select"><input type="checkbox" data-task-select="${escapeHtml(task.id)}" aria-label="Select ${escapeHtml(task.title)}" ${state.selectedTaskIds.has(task.id) ? "checked" : ""}></td>` : ""}
    <td class="kanban-table-td-status"><span class="kanban-status-pill kanban-status-pill--${col}">${escapeHtml(taskTableStatusLabel(task.column))}</span></td>
    <td class="kanban-table-td-pri"><span class="kanban-pri-pill kanban-pri-pill-${pri}">P${pri}</span></td>
    <td class="kanban-table-td-title"><strong>${escapeHtml(task.title)}</strong>${descHtml}</td>
    <td class="kanban-table-td-people">${assigneeHtml}</td>
    ${actionsHtml}`;
  return tr;
}

function mountTasksModule(role) {
  const block = $("tasks-module-block");
  if (!block) return;
  let mount = $("emp-tasks-mount");
  if (role === "manager") mount = $("mgr-tasks-mount");
  if (role === "admin") mount = $("adm-tasks-mount");
  if (mount) mount.appendChild(block);
}

function mountInfoValleyModule(role) {
  const block = $("infovalley-module-block") || $("infovally-module-block");
  if (!block) return;
  let mount = $("emp-infovalley-mount") || $("emp-infovally-mount");
  if (role === "manager") mount = $("mgr-infovalley-mount") || $("mgr-infovally-mount");
  if (role === "admin") mount = $("adm-infovalley-mount") || $("adm-infovally-mount");
  if (mount) mount.appendChild(block);
}

function infovalleyScopeDeptId() {
  if (!state.user) return null;
  if (state.user.role === "admin") {
    return $("infovalley-admin-dept")?.value || $("infovally-admin-dept")?.value || null;
  }
  return state.user.department_id || null;
}

function updateInfoValleyUiForRole() {
  const role = state.user?.role;
  const hint = $("infovalley-hint") || $("infovally-hint");
  const adminWrap = $("infovalley-admin-dept-wrap") || $("infovally-admin-dept-wrap");
  if (adminWrap) show(adminWrap, role === "admin");
  if (hint) {
    hint.textContent =
      role === "admin"
        ? "Pick a department and review or add daily activities. Everyone in that department can comment."
        : "Department-wide day-wise activity log. Everyone here can add entries and comments.";
  }
}

function formatInfoValleyDate(isoDate) {
  if (!isoDate || isoDate.length < 10) return isoDate || "";
  try {
    const d = new Date(`${isoDate.slice(0, 10)}T12:00:00`);
    return d.toLocaleDateString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
  } catch {
    return isoDate;
  }
}

function renderInfoValleyTable(entries) {
  const root = $("infovalley-table") || $("infovally-table");
  if (!root) return;
  root.innerHTML = "";
  const list = entries || [];
  if (!list.length) {
    root.innerHTML = '<p class="hint">No activity posted yet for this department/day range.</p>';
    return;
  }
  const wrap = document.createElement("div");
  wrap.className = "table-scroll infovalley-scroll";
  const tbl = document.createElement("table");
  tbl.className = "matrix infovalley-table";
  tbl.innerHTML = `<thead><tr>
    <th>Date</th>
    <th>Activity details</th>
    <th>Comments</th>
  </tr></thead>`;
  const tb = document.createElement("tbody");
  list.forEach((item) => {
    const who = item.created_by || {};
    const cAt = item.created_at ? new Date(item.created_at).toLocaleString() : "—";
    const commentsHtml = (item.comments || [])
      .map((c) => {
        const by = c.created_by || {};
        const ts = c.created_at ? new Date(c.created_at).toLocaleString() : "";
        return `<div class="infovalley-comment-item"><strong>${escapeHtml(by.full_name || "?")} (${escapeHtml(by.employee_id || "?")})</strong><div>${escapeHtml(c.comment || "")}</div><div class="hint">${escapeHtml(ts)}</div></div>`;
      })
      .join("");
    const tr = document.createElement("tr");
    const imageBlock =
      item.image?.url
        ? `<div class="infovalley-activity-image-wrap"><a href="${escapeHtml(item.image.url)}" target="_blank" rel="noopener noreferrer"><img class="infovalley-activity-image" src="${escapeHtml(item.image.url)}" alt="${escapeHtml(item.image.original_name || item.title || "Info-valley image")}" loading="lazy" /></a><div class="hint">Image: ${escapeHtml(item.image.original_name || item.image.stored_name || "uploaded")} ${item.image.uploaded_by?.employee_id ? `· uploaded by ${escapeHtml(item.image.uploaded_by.employee_id)}` : ""}</div></div>`
        : "";
    tr.innerHTML = `
      <td class="infovalley-date-cell"><strong>${escapeHtml(formatInfoValleyDate(item.activity_date))}</strong><div class="hint">${escapeHtml(item.activity_date || "")}</div></td>
      <td>
        <div class="infovalley-activity-title">${escapeHtml(item.title || "")}</div>
        <div class="infovalley-activity-meta hint">By ${escapeHtml(who.full_name || "?")} (${escapeHtml(who.employee_id || "?")}) · ${escapeHtml(cAt)}</div>
        <div class="infovalley-activity-details">${escapeHtml(item.details || "")}</div>
        ${imageBlock}
      </td>
      <td>
        <div class="infovalley-comments-wrap">${commentsHtml || '<span class="hint">No comments yet.</span>'}</div>
        <div class="row infovalley-comment-row">
          <div><input data-infovalley-comment-input="${escapeHtml(item.id)}" maxlength="1200" placeholder="Add comment..." /></div>
          <div style="flex: 0 0 auto"><button type="button" class="btn secondary" data-infovalley-comment-btn="${escapeHtml(item.id)}">Comment</button></div>
        </div>
      </td>`;
    tb.appendChild(tr);
  });
  tbl.appendChild(tb);
  wrap.appendChild(tbl);
  root.appendChild(wrap);
}

async function uploadInfoValleyImage(file, departmentId) {
  const fd = new FormData();
  fd.append("file", file);
  if (departmentId) fd.append("department_id", departmentId);
  return api("/api/activities/upload-image", { method: "POST", body: fd });
}

/** GET /api/activities — retry with trailing slash if the server/proxy only exposes /api/activities/ */
async function fetchActivitiesJson(path) {
  try {
    return await api(path);
  } catch (e) {
    const st = e && e.status;
    const msg = (e && e.message) || "";
    const notFound = st === 404 || /not\s*found/i.test(msg) || msg === "Not Found";
    if (!notFound) throw e;
    const q = path.indexOf("?");
    const alt = q >= 0 ? `/api/activities/?${path.slice(q + 1)}` : "/api/activities/";
    if (alt === path) throw e;
    return await api(alt);
  }
}

/** POST create activity — same trailing-slash retry as tasks. */
async function postActivityCreate(body) {
  const opts = { method: "POST", body: JSON.stringify(body) };
  try {
    return await api("/api/activities", opts);
  } catch (e) {
    if (e && e.status === 404) {
      return await api("/api/activities/", opts);
    }
    throw e;
  }
}

async function refreshInfoValleyBoard() {
  const root = $("infovalley-table") || $("infovally-table");
  if (!root || !state.user) return;
  const deptId = infovalleyScopeDeptId();
  if (state.user.role === "admin" && !deptId) {
    root.innerHTML = '<p class="hint">Choose a department to open Info-valley.</p>';
    return;
  }
  let path = "/api/activities";
  if (state.user.role === "admin") {
    path += `?department_id=${encodeURIComponent(deptId)}`;
  }
  root.innerHTML = loadingSpinnerHTML("Loading activities…");
  try {
    const data = await fetchActivitiesJson(path);
    renderInfoValleyTable(data.entries || []);
  } catch (e) {
    root.innerHTML = `<p class="error">${escapeHtml(e.message || String(e))}</p>`;
  }
}

function tasksCanEdit() {
  return state.user?.role === "admin";
}

function tasksCanCreate() {
  return state.user?.role === "admin";
}

function tasksCanMove() {
  return state.user?.role === "admin";
}

function taskScopeKey() {
  if (!state.user) return null;
  return state.user.role === "admin" ? ($("tasks-admin-dept")?.value || null) : state.user.department_id;
}

function projectName(projectId) {
  return state.projects.find((project) => project.id === projectId)?.name || "";
}

function projectScopePath() {
  const scope = taskScopeKey();
  if (!scope) return null;
  return state.user?.role === "admin"
    ? `/api/projects?department_id=${encodeURIComponent(scope)}`
    : "/api/projects";
}

function renderProjectOptions() {
  const select = $("task-new-project");
  if (!select) return;
  const selected = select.value;
  select.innerHTML = '<option value="">No project</option>';
  state.projects.filter((project) => project.status !== "closed").forEach((project) => {
    const option = document.createElement("option");
    option.value = project.id;
    option.textContent = project.name;
    select.appendChild(option);
  });
  if ([...select.options].some((option) => option.value === selected)) select.value = selected;
}

function renderProjects() {
  const root = $("projects-grid");
  if (!root) return;
  renderProjectOptions();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const activeProjects = state.projects
    .filter((project) => project.status !== "closed")
    .map((project) => {
      const due = new Date(`${project.due_date}T00:00:00`);
      const daysLeft = Number.isNaN(due.getTime()) ? 99999 : Math.ceil((due - today) / 86400000);
      const urgency = daysLeft <= 7 ? "critical" : daysLeft <= 21 ? "warning" : "healthy";
      const urgencyRank = { critical: 0, warning: 1, healthy: 2 }[urgency];
      return { ...project, daysLeft, urgency, urgencyRank };
    })
    .sort((a, b) => a.urgencyRank - b.urgencyRank || a.daysLeft - b.daysLeft || a.name.localeCompare(b.name));
  const summary = $("project-tracker-summary");
  if (summary) summary.textContent = `${activeProjects.length} running project${activeProjects.length === 1 ? "" : "s"}`;
  const toggle = $("projects-toggle-btn");
  if (toggle) toggle.textContent = toggle.getAttribute("aria-expanded") === "true"
    ? "Hide running projects"
    : `Show running projects (${activeProjects.length})`;
  if (!activeProjects.length) {
    root.innerHTML = '<div class="project-empty">No projects yet. Administrators can create the first project below.</div>';
    return;
  }
  root.innerHTML = activeProjects.map((project) => {
    const team = (project.assignee_names || []).length ? project.assignee_names.join(", ") : "Team not assigned";
    const adminActions = state.user?.role === "admin"
      ? `<div class="project-card-actions"><button type="button" class="btn project-add-task-btn" data-project-add-task="${escapeHtml(project.id)}">＋ Add task</button><button type="button" class="project-close-btn" data-project-close="${escapeHtml(project.id)}">Close project</button></div>`
      : "";
    const deadline = project.daysLeft < 0
      ? `${Math.abs(project.daysLeft)} day${Math.abs(project.daysLeft) === 1 ? "" : "s"} overdue`
      : project.daysLeft === 0 ? "Due today" : `${project.daysLeft} day${project.daysLeft === 1 ? "" : "s"} left`;
    return `<article class="project-card project-card--${project.urgency}">
      <div class="project-card-top">
        <span class="project-status">${escapeHtml(deadline)}</span>
        <span class="project-active-mark"><i></i> Running</span>
      </div>
      <div class="project-card-layout">
        <div class="project-card-main">
          <span class="project-card-label">Project</span>
          <h4>${escapeHtml(project.name)}</h4>
          ${project.summary ? `<p class="project-summary">${escapeHtml(project.summary)}</p>` : '<p class="project-summary project-summary--empty">No project summary added.</p>'}
          <div class="project-progress-head"><span>Overall progress</span><strong>${escapeHtml(project.progress)}%</strong></div>
          <div class="project-progress" role="progressbar" aria-valuenow="${escapeHtml(project.progress)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${Math.min(100, Math.max(0, Number(project.progress) || 0))}%"></span></div>
        </div>
        <div class="project-card-timeline">
          <span class="project-card-label">Timeline</span>
          <div class="project-date-row"><span>Start</span><strong>${escapeHtml(formatFriendlyDay(project.start_date))}</strong></div>
          <div class="project-date-line"><i></i></div>
          <div class="project-date-row"><span>Deadline</span><strong>${escapeHtml(formatFriendlyDay(project.due_date))}</strong></div>
        </div>
        <div class="project-card-team">
          <span class="project-card-label">Responsibility</span>
          <strong class="project-task-count">${escapeHtml(project.task_done)} <small>completed</small> / ${escapeHtml(project.task_total)} <small>tasks</small></strong>
          <p class="project-team"><strong>Team</strong><span>${escapeHtml(team)}</span></p>
        </div>
      </div>
      ${adminActions}
    </article>`;
  }).join("");
  root.querySelectorAll("[data-project-add-task]").forEach((button) => {
    button.addEventListener("click", () => {
      const projectId = button.dataset.projectAddTask;
      const select = $("task-new-project");
      if (select) select.value = projectId;
      const project = state.projects.find((item) => item.id === projectId);
      const due = $("task-new-due");
      if (due && project?.due_date) due.value = project.due_date;
      openTaskCreateOverlay(project?.name || "this project");
    });
  });
  root.querySelectorAll("[data-project-close]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (!confirm("Close this project? Its history and tasks will stay visible.")) return;
      await api(`/api/projects/${button.dataset.projectClose}`, { method: "PATCH", body: JSON.stringify({ status: "closed" }) });
      await refreshProjects(true);
    });
  });
}

function openTaskCreateOverlay(projectName) {
  const panel = $("tasks-create-panel");
  if (!panel) return;
  panel.classList.add("task-create-overlay");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", `Add a task to ${projectName}`);
  show($("task-create-close"), true);
  document.body.classList.add("task-create-overlay-open");
  requestAnimationFrame(() => $("task-new-title")?.focus({ preventScroll: true }));
}

function closeTaskCreateOverlay() {
  const panel = $("tasks-create-panel");
  if (!panel?.classList.contains("task-create-overlay")) return;
  panel.classList.remove("task-create-overlay");
  panel.removeAttribute("role");
  panel.removeAttribute("aria-modal");
  panel.setAttribute("aria-label", "Create task");
  show($("task-create-close"), false);
  document.body.classList.remove("task-create-overlay-open");
}

async function refreshProjects(force = false) {
  const root = $("projects-grid");
  const path = projectScopePath();
  if (!root || !path) return;
  const scope = taskScopeKey();
  if (!force && state.projectScope === scope && state.projects.length) {
    renderProjects();
    return;
  }
  if (!state.projects.length || state.projectScope !== scope) root.innerHTML = loadingSpinnerHTML("Loading projects…");
  try {
    const data = await api(path);
    state.projects = data.projects || [];
    state.projectScope = scope;
    renderProjects();
    if (state.tasks.length) renderKanbanFromTasks(state.tasks);
  } catch (error) {
    root.innerHTML = `<p class="error">${escapeHtml(error.message || String(error))}</p>`;
  }
}

function setTasksKanbanBanner(message, kind) {
  const wrap = $("tasks-kanban-banner");
  const msg = $("tasks-kanban-banner-msg");
  if (!wrap || !msg) return;
  wrap.classList.remove("info", "error");
  if (!message) {
    wrap.classList.add("hidden");
    msg.textContent = "";
    return;
  }
  msg.textContent = message;
  wrap.classList.remove("hidden");
  wrap.classList.add(kind === "error" ? "error" : "info");
}

function updateTasksBoardUiForRole() {
  const role = state.user?.role;
  const hint = $("tasks-board-hint");
  const adminWrap = $("tasks-admin-dept-wrap");
  const createPanel = $("tasks-create-panel");
  if (hint) {
    hint.textContent =
      role === "employee"
        ? "Your assigned cards appear first. Add daily status or close completed work; closed tasks are final."
        : role === "manager"
          ? "Your assigned cards appear first. Add status or close completed work; administrators manage task details."
          : "Pick a department to manage its work. Team members can report status and close their assigned tasks.";
  }
  if (adminWrap) show(adminWrap, role === "admin");
  if (createPanel) show(createPanel, role === "admin");
  show($("project-create-form"), role === "admin");
}

async function loadTaskAssigneeOptions() {
  const sel = $("task-new-assignees");
  if (!sel || !tasksCanCreate()) return;
  const role = state.user.role;
  const scope = taskScopeKey();
  if (!scope) {
    sel.innerHTML = "";
    return;
  }
  let url = "/api/users";
  if (role === "admin") {
    const did = $("tasks-admin-dept")?.value;
    if (!did) {
      sel.innerHTML = "";
      return;
    }
    url += `?department_id=${encodeURIComponent(did)}`;
  }
  try {
    let users = state.taskAssigneesByScope.get(scope);
    if (!users) {
      const data = await api(url);
      users = data.users || [];
      state.taskAssigneesByScope.set(scope, users);
    }
    renderTaskAssigneeOptions(users);
  } catch {
    sel.innerHTML = "";
  }
}

function taskIsMine(task) {
  const mine = String(state.user?.employee_id || "").toUpperCase();
  if (!mine) return false;
  return (task.assignee_employee_ids || []).some((id) => String(id || "").toUpperCase() === mine);
}

function sortKanbanColumnTasks(items) {
  return [...items].sort((a, b) => {
    const mineA = taskIsMine(a) ? 0 : 1;
    const mineB = taskIsMine(b) ? 0 : 1;
    if (mineA !== mineB) return mineA - mineB;
    return (Number(b.priority) || 0) - (Number(a.priority) || 0);
  });
}

function buildKanbanCard(task) {
  const pri = Math.min(5, Math.max(1, Number(task.priority) || 3));
  const canEdit = tasksCanEdit();
  const closed = task.progress_stage === "closed" || task.column === "done";
  const canMove = tasksCanMove() && !closed;
  const mine = taskIsMine(task);
  const rawDesc = (task.description || "").trim();
  const people =
    task.assignee_names && task.assignee_names.length
      ? task.assignee_names.map((n) => escapeHtml(n)).join(", ")
      : "Unassigned";
  const moveBtns = canMove
    ? TASK_COLUMNS.map((c) =>
        c.id === task.column
          ? ""
          : `<button type="button" class="kanban-table-act" data-task-move="${escapeHtml(task.id)}" data-col="${c.id}">${escapeHtml(c.label)}</button>`,
      ).join("")
    : "";
  const delBtn = canEdit
    ? `<button type="button" class="kanban-table-act kanban-table-act-del" data-task-del="${escapeHtml(task.id)}">Delete</button>`
    : "";
  const actions = moveBtns || delBtn ? `<div class="kanban-card-actions">${moveBtns}${delBtn}</div>` : "";
  const project = projectName(task.project_id);
  const latest = (task.updates || []).at(-1);
  const canProgress = !closed && (taskIsMine(task) || state.user?.role === "admin");
  const stageLabels = { day_1: "Day 1", day_2: "Day 2", day_3: "Day 3", closed: "Closed" };
  const stageBadge = task.progress_stage
    ? `<span class="task-progress-stage task-progress-stage--${escapeHtml(task.progress_stage)}">${escapeHtml(stageLabels[task.progress_stage] || task.progress_stage)}</span>`
    : "";
  const progressButtons = canProgress
    ? `<div class="task-progress-actions" aria-label="Update daily progress">${[
        ["day_1", "Day 1"], ["day_2", "Day 2"], ["day_3", "Day 3"], ["closed", "Close"],
      ].map(([value, label]) => `<button type="button" class="task-stage-btn${task.progress_stage === value ? " active" : ""}" data-task-id="${escapeHtml(task.id)}" data-task-stage="${value}">${label}</button>`).join("")}</div>`
    : closed ? '<p class="task-closed-final">Closed · final</p>' : "";
  const select = canEdit
    ? `<label class="kanban-card-select"><input type="checkbox" data-task-select="${escapeHtml(task.id)}" ${state.selectedTaskIds.has(task.id) ? "checked" : ""} aria-label="Select ${escapeHtml(task.title)}" /></label>`
    : "";
  const card = document.createElement("article");
  card.className = `kanban-card${mine ? " kanban-card--mine" : ""}`;
  card.dataset.taskId = task.id;
  if (canMove) card.draggable = true;
  card.innerHTML = `
    <header class="kanban-card-head">
      ${select}
      <span class="kanban-pri-pill kanban-pri-pill-${pri}">P${pri}</span>
      <strong>${escapeHtml(task.title)}${mine ? '<span class="kanban-mine-chip">Yours</span>' : ""}</strong>
    </header>
    ${rawDesc ? `<p class="kanban-card-desc">${escapeHtml(rawDesc.slice(0, 160))}${rawDesc.length > 160 ? "…" : ""}</p>` : ""}
    ${(project || task.due_date || stageBadge) ? `<div class="kanban-card-meta">${project ? `<span>◈ ${escapeHtml(project)}</span>` : ""}${task.due_date ? `<span>Due ${escapeHtml(task.due_date)}</span>` : ""}${stageBadge}</div>` : ""}
    <p class="kanban-card-people">${people}</p>
    ${latest ? `<p class="kanban-latest-update"><strong>${escapeHtml(latest.full_name)}:</strong> ${escapeHtml(latest.message)}</p>` : ""}
    ${progressButtons}${actions}`;
  return card;
}

function renderKanbanFromTasks(tasks) {
  const root = $("tasks-kanban");
  if (!root) return;
  root.innerHTML = "";
  const canEdit = tasksCanEdit();
  const list = tasks || [];
  const availableIds = new Set(list.map((task) => task.id));
  state.selectedTaskIds = new Set([...state.selectedTaskIds].filter((id) => availableIds.has(id)));
  if (canEdit) {
    const toolbar = document.createElement("div");
    toolbar.className = "kanban-bulk-toolbar";
    toolbar.innerHTML = `<label><input type="checkbox" id="tasks-select-all" ${list.length && state.selectedTaskIds.size === list.length ? "checked" : ""}> Select all</label><span id="tasks-selected-count">${state.selectedTaskIds.size} selected</span><button type="button" id="tasks-delete-selected" class="btn danger" ${state.selectedTaskIds.size ? "" : "disabled"}>Delete selected</button>`;
    root.appendChild(toolbar);
  }

  const board = document.createElement("div");
  board.className = "kanban-board";
  TASK_COLUMNS.forEach((col) => {
    const items = sortKanbanColumnTasks(
      list.filter((t) => (TASK_TABLE_COL_ORDER[t.column] !== undefined ? t.column : "todo") === col.id),
    );
    const section = document.createElement("section");
    section.className = `kanban-col kanban-col--${col.id}`;
    section.innerHTML = `<header class="kanban-col-head"><h4>${escapeHtml(col.label)}</h4><span class="kanban-col-count">${items.length}</span></header>`;
    const body = document.createElement("div");
    body.className = "kanban-col-body";
    body.dataset.col = col.id;
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "kanban-col-empty";
      empty.textContent = "No cards here yet.";
      body.appendChild(empty);
    } else {
      items.forEach((task) => body.appendChild(buildKanbanCard(task)));
    }
    section.appendChild(body);
    board.appendChild(section);
  });
  root.appendChild(board);

  board.addEventListener("click", onTaskTableActionClick);
  bindKanbanDrag(board);
  if (canEdit) {
    board.addEventListener("change", (event) => {
      const checkbox = event.target.closest("[data-task-select]");
      if (!checkbox) return;
      if (checkbox.checked) state.selectedTaskIds.add(checkbox.dataset.taskSelect);
      else state.selectedTaskIds.delete(checkbox.dataset.taskSelect);
      renderKanbanFromTasks(state.tasks);
    });
    $("tasks-select-all")?.addEventListener("change", (event) => {
      state.selectedTaskIds = event.target.checked ? new Set(state.tasks.map((task) => task.id)) : new Set();
      renderKanbanFromTasks(state.tasks);
    });
    $("tasks-delete-selected")?.addEventListener("click", deleteSelectedTasks);
  }
}

function bindKanbanDrag(board) {
  if (!tasksCanMove() || !board) return;
  board.querySelectorAll(".kanban-card[draggable='true']").forEach((card) => {
    card.addEventListener("dragstart", (event) => {
      if (event.target.closest("button, input, select, textarea, a")) {
        event.preventDefault();
        return;
      }
      card.classList.add("kanban-card--dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", card.dataset.taskId || "");
    });
    card.addEventListener("dragend", () => card.classList.remove("kanban-card--dragging"));
  });
  board.querySelectorAll(".kanban-col-body").forEach((body) => {
    body.addEventListener("dragover", (event) => {
      event.preventDefault();
      body.classList.add("kanban-col-drop");
      event.dataTransfer.dropEffect = "move";
    });
    body.addEventListener("dragleave", (event) => {
      if (!body.contains(event.relatedTarget)) body.classList.remove("kanban-col-drop");
    });
    body.addEventListener("drop", async (event) => {
      event.preventDefault();
      body.classList.remove("kanban-col-drop");
      const id = event.dataTransfer.getData("text/plain");
      const col = body.dataset.col;
      if (!id || !col) return;
      const task = (state.tasks || []).find((t) => t.id === id);
      if (!task || task.column === col) return;
      const fakeBtn = document.createElement("button");
      fakeBtn.setAttribute("data-task-move", id);
      fakeBtn.setAttribute("data-col", col);
      await onTaskTableActionClick({ target: fakeBtn });
    });
  });
}

async function deleteSelectedTasks() {
  const ids = [...state.selectedTaskIds];
  const departmentId = taskScopeKey();
  if (!ids.length || !departmentId) return;
  if (!confirm(`Delete ${ids.length} selected task${ids.length === 1 ? "" : "s"}?`)) return;
  const previous = state.tasks;
  state.tasks = state.tasks.filter((task) => !state.selectedTaskIds.has(task.id));
  state.selectedTaskIds = new Set();
  renderKanbanFromTasks(state.tasks);
  try {
    await api("/api/tasks/bulk-delete", {
      method: "POST",
      body: JSON.stringify({ task_ids: ids, department_id: departmentId }),
    });
  } catch (error) {
    state.tasks = previous;
    renderKanbanFromTasks(state.tasks);
    alert(error.message || "Selected tasks could not be deleted.");
  }
}

/** Load task list; retries with trailing slash if the server/proxy only exposes /api/tasks/ */
async function fetchTaskBoardJson(path) {
  try {
    return await api(path);
  } catch (e) {
    const st = e && e.status;
    const msg = (e && e.message) || "";
    const notFound = st === 404 || /not\s*found/i.test(msg) || msg === "Not Found";
    if (!notFound) throw e;
    const q = path.indexOf("?");
    const alt = q >= 0 ? `/api/tasks/?${path.slice(q + 1)}` : "/api/tasks/";
    if (alt === path) throw e;
    return await api(alt);
  }
}

/** POST create task — same trailing-slash retry as the list endpoint. */
async function postTaskCreate(payload) {
  const opts = { method: "POST", body: JSON.stringify(payload) };
  try {
    return await api("/api/tasks", opts);
  } catch (e) {
    if (e && e.status === 404) {
      return await api("/api/tasks/", opts);
    }
    throw e;
  }
}

function tasksKanbanFailureBanner(e) {
  const st = e && e.status;
  const msg = (e && e.message) || String(e);
  const healthUrl = `${window.location.origin}/api/tasks/health`;
  const host = window.location.hostname || "";
  const isLocal = host === "127.0.0.1" || host === "localhost" || host === "::1";
  const localHint = isLocal
    ? " Local dev: stop the old server (Ctrl+C in the terminal), then from the project folder run: python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 — you must see the startup line “My Kanban API enabled” in that terminal. Open this app only at http://127.0.0.1:8000/ (not Live Server on another port)."
    : "";
  if (!st && (msg.includes("Failed to fetch") || msg.includes("NetworkError"))) {
    return {
      text: `Network error while loading the board (${msg}). Check your connection and that this site’s URL matches your RotaShift server.${isLocal ? " " + localHint : ""}`,
      kind: "error",
    };
  }
  if (st === 404 || /not\s*found/i.test(msg) || msg === "Not Found") {
    return {
      text: `My Kanban API returned HTTP 404 at ${healthUrl.replace("/health", "")}. ${isLocal ? localHint : "Redeploy the latest code from GitHub, then open " + healthUrl + ' — expect {"ok":true,"kanban":true}. If it does, hard-refresh this page (Ctrl+Shift+R).'}`,
      kind: "info",
    };
  }
  if (st === 401) {
    return { text: "Session expired — sign in again, then reopen My Kanban.", kind: "error" };
  }
  return { text: msg || `Request failed (${st || "?"})`, kind: "error" };
}

async function refreshTasksBoard() {
  const root = $("tasks-kanban");
  if (!root || !state.user) return;
  const role = state.user.role;
  const scope = taskScopeKey();
  let path = "/api/tasks?include_members=true";
  if (role === "admin") {
    const did = $("tasks-admin-dept")?.value;
    if (!did) {
      setTasksKanbanBanner("", "");
      root.innerHTML =
        '<p class="my-kanban-empty">Choose a department above to open its <strong>My Kanban</strong> board.</p>';
      return;
    }
    path = `/api/tasks?department_id=${encodeURIComponent(did)}&include_members=true`;
  }
  setTasksKanbanBanner("", "");
  const requestId = ++state.taskBoardRequestId;
  if (state.taskScope !== scope || !state.tasks.length) {
    root.innerHTML = loadingSpinnerHTML("Loading tasks…");
  } else {
    root.setAttribute("aria-busy", "true");
  }
  try {
    const data = await fetchTaskBoardJson(path);
    if (requestId !== state.taskBoardRequestId) return;
    state.tasks = data.tasks || [];
    state.taskScope = scope;
    if (Array.isArray(data.members)) {
      state.taskAssigneesByScope.set(scope, data.members);
      renderTaskAssigneeOptions(data.members);
    }
    renderKanbanFromTasks(state.tasks);
  } catch (e) {
    if (requestId !== state.taskBoardRequestId) return;
    const { text, kind } = tasksKanbanFailureBanner(e);
    setTasksKanbanBanner(text, kind);
    if (state.taskScope !== scope) renderKanbanFromTasks([]);
  } finally {
    if (requestId === state.taskBoardRequestId) root.removeAttribute("aria-busy");
  }
}

function mountShiftPanels(role) {
  const sm = $("panel-shift-mgmt");
  const ap = $("panel-mgr-approvals");
  const park = $("parked-mgr-panels");
  if (!sm || !ap) return;
  if (role === "employee" || role === "manager") {
    if (park) {
      park.appendChild(sm);
    }
    if (role === "manager") {
      const mas = $("mgr-approval-slot");
      if (mas) mas.appendChild(ap);
      else if (park) park.appendChild(ap);
    } else if (park) {
      park.appendChild(ap);
    }
    return;
  }
  if (role === "admin") {
    const ads = $("adm-shift-slot");
    if (ads) ads.appendChild(sm);
    const apTab = $("adm-approval-tab-slot");
    if (apTab) apTab.appendChild(ap);
  }
}

function todayMountEl() {
  const role = state.user?.role;
  if (role === "manager") return $("mgr-today-mount");
  if (role === "admin") return $("adm-today-mount");
  return $("emp-today-mount");
}

function findOwnRosterRow(tableData, employeeId) {
  const mine = String(employeeId || "").toUpperCase();
  return (tableData?.rows || []).find((r) => String(r.employee_id || "").toUpperCase() === mine) || null;
}

function findOwnRosterCodes(tableData, employeeId) {
  return findOwnRosterRow(tableData, employeeId)?.cells || {};
}

function todayCodeCard(label, dateIso, code, dual) {
  const display = dual?.pair || code || "—";
  const hours = dual?.pair ? `Dual ${dual.pair}` : shiftHoursLabel(code);
  const klass = dual?.pair
    ? `cell-dual cell-${String(dual.primary || code || "wo").toLowerCase()}`
    : `cell-${String(code || "wo").toLowerCase()}`;
  const employeeTap =
    isRosterRequester()
      ? ` role="button" tabindex="0" data-today-go="swap-modal" data-today-date="${escapeHtml(dateIso)}" data-today-code="${escapeHtml(code || "")}"`
      : "";
  return `<article class="today-shift-pill ${klass}"${employeeTap}>
    <span class="eyebrow">${escapeHtml(label)}</span>
    <div class="today-shift-code">${escapeHtml(display)}</div>
    <div class="hint">${escapeHtml(formatFriendlyDay(dateIso))}${hours ? ` · ${escapeHtml(hours)}` : ""}</div>
  </article>`;
}

async function fetchTodayTasks() {
  const role = state.user?.role;
  let path = "/api/tasks?include_members=true";
  if (role === "admin") {
    const did = $("tasks-admin-dept")?.value || state.departments[0]?.id;
    if (!did) return [];
    path = `/api/tasks?department_id=${encodeURIComponent(did)}&include_members=true`;
  }
  try {
    const data = await fetchTaskBoardJson(path);
    return data.tasks || [];
  } catch {
    return [];
  }
}

function dayTaskDeptId() {
  if (state.user?.role !== "admin") return null;
  return $("table-dept")?.value || $("tasks-admin-dept")?.value || state.departments[0]?.id || null;
}

function dayTaskQuery(extra = {}) {
  const params = new URLSearchParams(extra);
  const dept = dayTaskDeptId();
  if (dept) params.set("department_id", dept);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

function dayTaskSeenKey() {
  return `rs_day_task_seen_${state.user?.employee_id || "anon"}`;
}

function readDayTaskSeenAt() {
  return localStorage.getItem(dayTaskSeenKey()) || "";
}

function writeDayTaskSeenAt(iso) {
  localStorage.setItem(dayTaskSeenKey(), iso || new Date().toISOString());
}

function formatDayTaskText(text) {
  const people = state.dayTaskDirectory || [];
  let html = escapeHtml(text || "");
  const named = [...people]
    .filter((p) => p.full_name)
    .sort((a, b) => String(b.full_name).length - String(a.full_name).length);
  named.forEach((p) => {
    const needle = `@${p.full_name}`;
    const re = new RegExp(escapeHtml(needle).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    html = html.replace(re, `<span class="day-task-mention">${escapeHtml(needle)}</span>`);
  });
  people.forEach((p) => {
    if (!p.employee_id) return;
    const needle = `@${p.employee_id}`;
    const re = new RegExp(escapeHtml(needle).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    html = html.replace(re, `<span class="day-task-mention">${escapeHtml(needle)}</span>`);
  });
  return html;
}

function renderDayTaskRows(tasks) {
  if (!tasks?.length) {
    return '<p class="hint">No day-wise tasks yet. Tag teammates with @Name and add the work item.</p>';
  }
  const body = tasks
    .map((t) => {
      const who = (t.mentioned_names || []).map((n) => escapeHtml(n)).join(", ") || "—";
      const by = t.created_by?.full_name || t.created_by?.employee_id || "?";
      return `<tr>
        <td><strong>${escapeHtml(formatMatrixDayLabel(t.task_date) || t.task_date || "")}</strong><div class="hint">${escapeHtml(t.task_date || "")}</div></td>
        <td><div class="day-task-text">${formatDayTaskText(t.text)}</div><div class="hint">By ${escapeHtml(by)} · ${escapeHtml(fmtShortDateTime(t.created_at))}</div></td>
        <td><div class="day-task-assignees">${who}</div></td>
      </tr>`;
    })
    .join("");
  return `<div class="table-scroll day-task-scroll"><table class="matrix day-task-table" aria-label="Day wise tasks">
    <thead><tr><th>Date</th><th>Task</th><th>Given to</th></tr></thead>
    <tbody>${body}</tbody>
  </table></div>`;
}

function dayWiseTaskPanelHtml() {
  return `<section class="today-card day-task-card">
    <h3>Day wise task</h3>
    <p class="hint">Type <strong>@</strong> then a teammate’s name, write the task, and post. Tagged people see it here and get a notification.</p>
    <div class="day-task-composer">
      <label class="sr-only" for="day-task-input">Day wise task</label>
      <textarea id="day-task-input" rows="3" maxlength="2000" placeholder="@Teammate Name follow up on sample prep before noon"></textarea>
      <div id="day-task-mention-results" class="day-task-mention-results hidden" role="listbox" aria-label="Teammate suggestions"></div>
      <div id="day-task-selected-mentions" class="day-task-selected-mentions hint"></div>
      <div class="today-actions">
        <button type="button" class="btn" id="day-task-post-btn">Post day task</button>
        <button type="button" class="btn secondary" id="day-task-refresh-btn">Refresh</button>
      </div>
      <p id="day-task-status" class="hint" aria-live="polite"></p>
    </div>
    <div id="day-task-list">${loadingSpinnerHTML("Loading day-wise tasks…")}</div>
  </section>`;
}

async function loadDayTaskDirectory() {
  try {
    const data = await api(`/api/day-tasks/directory${dayTaskQuery()}`);
    state.dayTaskDirectory = data.users || [];
  } catch {
    state.dayTaskDirectory = [];
  }
  return state.dayTaskDirectory;
}

function syncDayTaskSelectedMentions() {
  const box = $("day-task-selected-mentions");
  if (!box) return;
  const ids = state.dayTaskMentionIds || [];
  if (!ids.length) {
    box.textContent = "No teammates tagged yet.";
    return;
  }
  const labels = ids.map((id) => {
    const person = (state.dayTaskDirectory || []).find((p) => p.employee_id === id);
    return person?.full_name || id;
  });
  box.innerHTML = `Tagged: ${labels.map((n) => `<span class="badge">${escapeHtml(n)}</span>`).join(" ")}`;
}

function hideDayTaskMentionResults() {
  const box = $("day-task-mention-results");
  if (box) {
    box.innerHTML = "";
    box.classList.add("hidden");
  }
}

function showDayTaskMentionResults(query) {
  const box = $("day-task-mention-results");
  if (!box) return;
  const q = String(query || "").trim().toLowerCase();
  const picks = (state.dayTaskDirectory || [])
    .filter((p) => {
      if (!q) return true;
      return (
        String(p.full_name || "").toLowerCase().includes(q) ||
        String(p.employee_id || "").toLowerCase().includes(q)
      );
    })
    .slice(0, 8);
  if (!picks.length) {
    hideDayTaskMentionResults();
    return;
  }
  box.innerHTML = picks
    .map(
      (p) =>
        `<button type="button" class="day-task-mention-option" role="option" data-day-mention-id="${escapeHtml(p.employee_id)}" data-day-mention-name="${escapeHtml(p.full_name || p.employee_id)}">
          <strong>${escapeHtml(p.full_name || p.employee_id)}</strong>
          <span class="hint">${escapeHtml(p.employee_id)} · ${escapeHtml(p.role || "")}</span>
        </button>`,
    )
    .join("");
  box.classList.remove("hidden");
  box.querySelectorAll("[data-day-mention-id]").forEach((btn) => {
    btn.addEventListener("click", () => insertDayTaskMention(btn.dataset.dayMentionId, btn.dataset.dayMentionName));
  });
}

function insertDayTaskMention(employeeId, fullName) {
  const input = $("day-task-input");
  if (!input) return;
  const id = String(employeeId || "").toUpperCase();
  const label = fullName || id;
  const value = input.value || "";
  const cursor = typeof input.selectionStart === "number" ? input.selectionStart : value.length;
  const before = value.slice(0, cursor);
  const after = value.slice(cursor);
  const at = before.lastIndexOf("@");
  const nextBefore = at >= 0 ? `${before.slice(0, at)}@${label} ` : `${before}@${label} `;
  input.value = `${nextBefore}${after}`;
  if (!state.dayTaskMentionIds.includes(id)) state.dayTaskMentionIds.push(id);
  syncDayTaskSelectedMentions();
  hideDayTaskMentionResults();
  input.focus();
  const pos = nextBefore.length;
  input.setSelectionRange(pos, pos);
}

function onDayTaskInput() {
  const input = $("day-task-input");
  if (!input) return;
  const value = input.value || "";
  const cursor = typeof input.selectionStart === "number" ? input.selectionStart : value.length;
  const before = value.slice(0, cursor);
  const at = before.lastIndexOf("@");
  if (at < 0) {
    hideDayTaskMentionResults();
    return;
  }
  const fragment = before.slice(at + 1);
  if (/\s/.test(fragment)) {
    hideDayTaskMentionResults();
    return;
  }
  showDayTaskMentionResults(fragment);
}

async function refreshDayTaskList() {
  const list = $("day-task-list");
  if (!list) return;
  list.innerHTML = loadingSpinnerHTML("Loading day-wise tasks…");
  try {
    const data = await api(`/api/day-tasks${dayTaskQuery({ task_date: isoLocalDate(), days: "7" })}`);
    list.innerHTML = renderDayTaskRows(data.tasks || []);
  } catch (e) {
    list.innerHTML = `<p class="error">${escapeHtml(e.message || String(e))}</p>`;
  }
}

async function postDayTask() {
  const input = $("day-task-input");
  const status = $("day-task-status");
  const btn = $("day-task-post-btn");
  if (!input) return;
  const text = input.value.trim();
  if (!text) {
    if (status) status.textContent = "Write a task and tag at least one teammate with @.";
    return;
  }
  if (btn) btn.disabled = true;
  if (status) status.textContent = "Posting…";
  try {
    const body = {
      text,
      task_date: isoLocalDate(),
      mentioned_employee_ids: [...(state.dayTaskMentionIds || [])],
    };
    const dept = dayTaskDeptId();
    if (dept) body.department_id = dept;
    await api("/api/day-tasks", { method: "POST", body: JSON.stringify(body) });
    input.value = "";
    state.dayTaskMentionIds = [];
    syncDayTaskSelectedMentions();
    hideDayTaskMentionResults();
    if (status) status.textContent = "Posted. Tagged teammates will see a notification.";
    await refreshDayTaskList();
    pollDayTaskActivity();
  } catch (e) {
    if (status) status.textContent = e.message || String(e);
  } finally {
    if (btn) btn.disabled = false;
  }
}

function wireDayTaskPanel(root) {
  if (!root) return;
  const input = root.querySelector("#day-task-input");
  const postBtn = root.querySelector("#day-task-post-btn");
  const refreshBtn = root.querySelector("#day-task-refresh-btn");
  state.dayTaskMentionIds = [];
  syncDayTaskSelectedMentions();
  input?.addEventListener("input", onDayTaskInput);
  input?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideDayTaskMentionResults();
  });
  postBtn?.addEventListener("click", () => postDayTask());
  refreshBtn?.addEventListener("click", () => refreshDayTaskList());
  loadDayTaskDirectory().then(() => {
    syncDayTaskSelectedMentions();
    refreshDayTaskList();
  });
}

function ownCompOffSummary(coBalance) {
  const available = coBalance?.available || 0;
  const earned = coBalance?.earned || available + (coBalance?.used || 0) + (coBalance?.reserved || 0);
  return { available, earned };
}

async function refreshTodayHome() {
  const root = todayMountEl();
  if (!root || !state.user) return;
  root.innerHTML = loadingSpinnerHTML("Loading your day…");
  const today = isoLocalDate();
  const tomorrow = addDaysIso(today, 1);
  const role = state.user.role;
  const tableParams = new URLSearchParams({ start: today, end: tomorrow });
  if (role === "admin") {
    const did = $("table-dept")?.value || $("tasks-admin-dept")?.value || state.departments[0]?.id;
    if (did) tableParams.set("department_id", did);
  }
  const ownReqUrl = (kind) => `/api/requests/${kind}`;
  try {
    const [table, lvMine, chMine, coMine, tasks, lvQueue, chQueue, coQueue, coBalance] = await Promise.all([
      role === "admin" && !tableParams.get("department_id")
        ? Promise.resolve({ rows: [], dates: [today, tomorrow] })
        : api(`/api/shifts/table?${tableParams}`),
      api(ownReqUrl("leave")).catch(() => ({ requests: [] })),
      api(ownReqUrl("shift-change")).catch(() => ({ requests: [] })),
      api(ownReqUrl("comp-off")).catch(() => ({ requests: [] })),
      fetchTodayTasks(),
      role === "employee" ? Promise.resolve({ requests: [] }) : api(managerDeptRequestsUrl("leave")).catch(() => ({ requests: [] })),
      role === "employee" ? Promise.resolve({ requests: [] }) : api(managerDeptRequestsUrl("shift-change")).catch(() => ({ requests: [] })),
      role === "employee" ? Promise.resolve({ requests: [] }) : api(managerDeptRequestsUrl("comp-off")).catch(() => ({ requests: [] })),
      api("/api/requests/comp-off/balance").catch(() => ({ available: 0 })),
    ]);
    if (table.shift_legend) {
      state.shiftLegend = { ...state.shiftLegend, ...table.shift_legend };
    }
    const ownRow = findOwnRosterRow(table, state.user.employee_id);
    const cells = ownRow?.cells || {};
    const duals = ownRow?.duals || {};
    const todayCode = cells[today] || "";
    const tomorrowCode = cells[tomorrow] || "";
    const myTasks = (tasks || []).filter(taskIsMine);
    const openMine = myTasks.filter((t) => t.column !== "done");
    const pendingMine = [...(lvMine.requests || []), ...(chMine.requests || []), ...(coMine.requests || [])].filter((r) => r.status === "pending");
    const pendingQueue = [...(lvQueue.requests || []), ...(chQueue.requests || []), ...(coQueue.requests || [])].filter((r) => r.status === "pending");
    const firstName = (state.user.full_name || "there").split(" ")[0];
    const taskHtml = openMine.length
      ? openMine
          .slice(0, 5)
          .map(
            (t) =>
              `<div class="today-task-item"><div><strong>${escapeHtml(t.title)}</strong><div class="hint">${escapeHtml(taskTableStatusLabel(t.column))} · P${escapeHtml(t.priority)}</div></div></div>`,
          )
          .join("")
      : '<p class="hint">No open tasks assigned to you.</p>';
    const reqHtml = pendingMine.length
      ? pendingMine
          .slice(0, 4)
          .map((r) => {
            const isCo = r.kind === "earn" || r.kind === "avail";
            const detail = isCo
              ? compOffDetail(r)
              : r.start_date
                ? `${r.start_date} → ${r.end_date}`
                : shiftChangeDetail(r);
            const label = isCo
              ? r.kind === "avail"
                ? "Avail comp-off"
                : "Earn comp-off"
              : r.start_date
                ? "Leave"
                : r.kind === "wo_move"
                  ? "Week-off move"
                  : "Shift change";
            return `<div class="today-req-item"><div><strong>${escapeHtml(label)}</strong><div class="hint">${escapeHtml(detail)}</div></div><span class="badge status-pending">pending</span></div>`;
          })
          .join("")
      : '<p class="hint">No pending requests.</p>';
    const queueCard =
      role === "employee"
        ? ""
        : `<section class="today-card">
            <h3>${role === "admin" ? "Approvals waiting" : "Pending in your department"}</h3>
            <div class="today-stat-grid">
              <div class="today-stat"><span class="hint">Pending</span><strong>${pendingQueue.length}</strong></div>
            </div>
            <div class="today-actions">
              <button type="button" class="btn" data-today-go="approvals">${role === "admin" ? "Review approvals" : "View requests"}</button>
            </div>
          </section>`;
    const coSummary = ownCompOffSummary(coBalance);
    if (role === "employee") {
      root.innerHTML = `
        <section class="today-hero emp-today-hero">
          <span class="eyebrow">Your shifts</span>
          <h2>${escapeHtml(firstName)}</h2>
          <p class="hint">${escapeHtml(state.user.department_name || "Your department")} · ${escapeHtml(formatFriendlyDay(today))}</p>
          <div class="today-shift-row">
            ${todayCodeCard("Today", today, todayCode, duals[today])}
            ${todayCodeCard("Tomorrow", tomorrow, tomorrowCode, duals[tomorrow])}
          </div>
        </section>
        ${dayWiseTaskPanelHtml()}
        <details class="emp-more-details">
          <summary>More activity · ${pendingMine.length} pending · ${coSummary.earned} earned CO</summary>
          <div class="today-stat-grid">
            <div class="today-stat"><span class="hint">Open tasks</span><strong>${openMine.length}</strong></div>
            <div class="today-stat"><span class="hint">Pending</span><strong>${pendingMine.length}</strong></div>
            <div class="today-stat"><span class="hint">CO earned / ready</span><strong>${coSummary.earned} / ${coSummary.available}</strong></div>
          </div>
          <div class="today-req-list">${reqHtml}</div>
          <div class="today-task-list">${taskHtml}</div>
          <div class="today-actions">
            <button type="button" class="btn secondary" data-today-go="schedule">My shifts</button>
            <button type="button" class="btn secondary" data-today-go="tasks">Kanban</button>
          </div>
        </details>`;
    } else {
    root.innerHTML = `
      <section class="today-hero">
        <span class="eyebrow">Good to see you</span>
        <h2>${escapeHtml(firstName)}, here’s today</h2>
        <p class="hint">${escapeHtml(state.user.department_name || "Your department")} · ${escapeHtml(formatFriendlyDay(today))}</p>
        <div class="today-shift-row">
          ${todayCodeCard("Today", today, todayCode, duals[today])}
          ${todayCodeCard("Tomorrow", tomorrow, tomorrowCode, duals[tomorrow])}
        </div>
        <div class="today-actions">
          <button type="button" class="btn" data-today-go="swap">Request swap / leave</button>
          <button type="button" class="btn secondary" data-today-go="tasks">Open Kanban</button>
          <button type="button" class="btn secondary" data-today-go="schedule">Full schedule</button>
        </div>
      </section>
      ${dayWiseTaskPanelHtml()}
      <section class="today-card">
        <h3>Your work</h3>
        <div class="today-stat-grid">
          <div class="today-stat"><span class="hint">Open tasks</span><strong>${openMine.length}</strong></div>
          <div class="today-stat"><span class="hint">My requests</span><strong>${pendingMine.length}</strong></div>
          <div class="today-stat"><span class="hint">CO earned / ready</span><strong>${ownCompOffSummary(coBalance).earned} / ${ownCompOffSummary(coBalance).available}</strong></div>
        </div>
        <div class="today-task-list">${taskHtml}</div>
      </section>
      <section class="today-card">
        <h3>Pending requests</h3>
        <div class="today-req-list">${reqHtml}</div>
        <div class="today-actions">
          <button type="button" class="btn secondary" data-today-go="requests">My requests</button>
        </div>
      </section>
      ${queueCard}`;
    }
    root.querySelectorAll("[data-today-go]").forEach((btn) => {
      btn.addEventListener("click", () =>
        handleTodayAction(btn.dataset.todayGo, btn.dataset.todayDate || today, btn.dataset.todayCode || todayCode),
      );
    });
    wireDayTaskPanel(root);
  } catch (e) {
    root.innerHTML = `<p class="error">${escapeHtml(e.message || String(e))}</p>`;
  }
}

function handleTodayAction(action, today, todayCode) {
  const dash = state.user?.role || "employee";
  if (action === "tasks") {
    activateDashTab(dash, "tasks");
    return;
  }
  if (action === "schedule") {
    activateDashTab(dash, "schedule");
    return;
  }
  if (action === "approvals") {
    activateDashTab(dash === "employee" ? "employee" : dash, "approvals");
    return;
  }
  if (action === "requests") {
    if (dash === "employee") {
      openEmployeeApply("status");
      return;
    }
    activateDashTab(dash === "admin" ? "admin" : dash, dash === "admin" ? "approvals" : "requests");
    return;
  }
  if (action === "leave" || action === "swap" || action === "compoff" || action === "status") {
    openEmployeeApply(action);
    return;
  }
  if (action === "swap-modal") {
    if (isRosterRequester()) {
      const fakeTd = document.createElement("td");
      fakeTd.dataset.date = today;
      fakeTd.dataset.shiftCode = todayCode || "";
      fakeTd.dataset.employeeId = state.user.employee_id;
      openRosterRequestModal(fakeTd);
      return;
    }
    activateDashTab(dash, dash === "admin" ? "schedule" : "requests");
  }
}

const EMP_PAGE_LABELS = {
  schedule: "Roster",
  today: "Today",
  infovalley: "Info-valley",
  tasks: "Project / Work updates",
  leave: "Apply leave",
  swap: "Apply swap",
  compoff: "Apply comp-off",
  status: "Request status",
};

function setEmpMoreMenuOpen(open) {
  const menu = $("emp-more-menu");
  const btn = $("emp-more-btn");
  show(menu, open);
  btn?.setAttribute("aria-expanded", open ? "true" : "false");
}

function updateEmpActionBar(tabId) {
  const label = $("emp-action-bar-label");
  if (label) label.textContent = EMP_PAGE_LABELS[tabId] || "My shifts";
}

function handleEmpMenuAction(action) {
  setEmpMoreMenuOpen(false);
  if (action === "leave" || action === "swap" || action === "compoff" || action === "status") {
    openEmployeeApply(action);
    return;
  }
  if (action === "meet") {
    setMeetModalOpen(true);
    return;
  }
  if (action === "password") {
    setPasswordModalOpen(true);
    return;
  }
  if (action === "logout") {
    logout();
    return;
  }
  setEmployeeApplyPanel(null);
  activateDashTab("employee", action || "schedule");
}

function syncEmployeeApplySheet(open) {
  const tools = $("employee-tools");
  if (state.user?.role !== "employee") return;
  show(tools, open);
  show($("emp-schedule-quick"), open);
}

function setEmployeeApplyPanel(panel) {
  const isEmployee = state.user?.role === "employee";
  const titles = {
    leave: "Apply leave",
    swap: "Apply swap",
    compoff: "Apply comp-off",
    status: "Request status",
  };

  if (!panel) {
    document.querySelectorAll("[data-apply-panel]").forEach((el) => el.classList.add("hidden"));
    document.querySelectorAll("#employee-tools .emp-apply-btn").forEach((btn) => {
      btn.classList.remove("active");
      btn.setAttribute("aria-expanded", "false");
    });
    syncEmployeeApplySheet(false);
    return;
  }

  const current = document.querySelector("#employee-tools .emp-apply-panel:not(.hidden)");
  const closing = !isEmployee && current && current.dataset.applyPanel === panel;
  if (closing) {
    document.querySelectorAll("[data-apply-panel]").forEach((el) => el.classList.add("hidden"));
    document.querySelectorAll("#employee-tools .emp-apply-btn").forEach((btn) => {
      btn.classList.remove("active");
      btn.setAttribute("aria-expanded", "false");
    });
    return;
  }

  document.querySelectorAll("[data-apply-panel]").forEach((el) => {
    el.classList.toggle("hidden", el.dataset.applyPanel !== panel);
  });
  document.querySelectorAll("#employee-tools .emp-apply-btn").forEach((btn) => {
    const on = btn.dataset.apply === panel;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-expanded", on ? "true" : "false");
  });
  if (isEmployee) {
    syncEmployeeApplySheet(true);
    if ($("emp-apply-sheet-title")) $("emp-apply-sheet-title").textContent = titles[panel] || "Apply";
    updateEmpActionBar(panel);
  }
  if (panel === "status") refreshEmployeeRequestLog().catch(() => {});
  if (panel === "compoff") refreshCompOffBalance().catch(() => {});
}

function openEmployeeApply(panel) {
  const dash = state.user?.role === "manager" ? "manager" : "employee";
  activateDashTab(dash, dash === "employee" ? "schedule" : "requests");
  requestAnimationFrame(() => {
    setEmployeeApplyPanel(panel);
    if (dash === "employee") {
      window.scrollTo(0, 0);
      return;
    }
    $("employee-tools")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function kanbanSeenKey() {
  return `rs_kanban_seen_${state.user?.employee_id || "anon"}`;
}

function readKanbanSeenAt() {
  return localStorage.getItem(kanbanSeenKey()) || "";
}

function writeKanbanSeenAt(iso) {
  localStorage.setItem(kanbanSeenKey(), iso || new Date().toISOString());
}

function closeNotifyPanel() {
  state.taskNotifyOpen = false;
  show($("notify-panel"), false);
  $("notify-bell-btn")?.setAttribute("aria-expanded", "false");
}

function combinedNotifyItems() {
  const kanban = (state.taskNotifyItems || []).map((t) => ({
    ...t,
    kind: t.kind || "kanban",
    sort_at: t.updated_at || t.created_at || "",
  }));
  const dayTasks = (state.dayTaskPollItems || []).map((t) => ({
    ...t,
    kind: "day_task",
    sort_at: t.updated_at || "",
  }));
  return [...dayTasks, ...kanban]
    .sort((a, b) => String(b.sort_at).localeCompare(String(a.sort_at)))
    .slice(0, 10);
}

function renderNotifyPanel() {
  const list = $("notify-list");
  if (!list) return;
  const items = combinedNotifyItems();
  if (!items.length) {
    list.innerHTML = '<p class="hint">No new updates.</p>';
    return;
  }
  list.innerHTML = items
    .map((t) => {
      if (t.kind === "day_task") {
        const by = t.created_by_name ? `From ${t.created_by_name}` : "Day wise task";
        return `<button type="button" class="notify-item" data-notify-day-task="${escapeHtml(t.id)}">
          <strong>${escapeHtml((t.title || "").slice(0, 90))}</strong>
          <span>${escapeHtml(by)} · ${escapeHtml(fmtShortDateTime(t.updated_at))}</span>
        </button>`;
      }
      return `<button type="button" class="notify-item" data-notify-task="${escapeHtml(t.id)}">
          <strong>${escapeHtml(t.title)}</strong>
          <span>${escapeHtml(taskTableStatusLabel(t.column))} · ${escapeHtml(fmtShortDateTime(t.updated_at || t.created_at))}</span>
        </button>`;
    })
    .join("");
  list.querySelectorAll("[data-notify-task]").forEach((btn) => {
    btn.addEventListener("click", () => {
      markKanbanActivitySeen();
      closeNotifyPanel();
      activateDashTab(state.user?.role || "employee", "tasks");
    });
  });
  list.querySelectorAll("[data-notify-day-task]").forEach((btn) => {
    btn.addEventListener("click", () => {
      markDayTaskActivitySeen();
      closeNotifyPanel();
      activateDashTab(state.user?.role || "employee", "today");
      requestAnimationFrame(() => {
        document.querySelector(".day-task-card")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    });
  });
}

function updateNotifyBadge(count) {
  const badge = $("notify-bell-count");
  if (!badge) return;
  if (count > 0) {
    badge.textContent = count > 9 ? "9+" : String(count);
    badge.classList.remove("hidden");
  } else {
    badge.textContent = "0";
    badge.classList.add("hidden");
  }
}

function refreshCombinedNotifyBadge() {
  updateNotifyBadge(combinedNotifyItems().length);
  if (state.taskNotifyOpen) renderNotifyPanel();
}

function markKanbanActivitySeen() {
  writeKanbanSeenAt(new Date().toISOString());
  state.taskNotifyItems = [];
  refreshCombinedNotifyBadge();
}

function markDayTaskActivitySeen() {
  writeDayTaskSeenAt(new Date().toISOString());
  state.dayTaskPollItems = [];
  refreshCombinedNotifyBadge();
}

function markAllNotifySeen() {
  markKanbanActivitySeen();
  markDayTaskActivitySeen();
}

async function pollDayTaskActivity() {
  if (!state.user || document.hidden) return;
  const params = new URLSearchParams();
  if (state.user.role === "admin") {
    const did = dayTaskDeptId();
    if (!did) return;
    params.set("department_id", did);
  }
  const seen = readDayTaskSeenAt();
  if (seen) params.set("since", seen);
  const qs = params.toString();
  try {
    const ping = await api(`/api/day-tasks/activity${qs ? `?${qs}` : ""}`);
    const items = ping.items || [];
    state.dayTaskPollItems = items.slice(0, 8);
    refreshCombinedNotifyBadge();
    if (items.length && "Notification" in window && Notification.permission === "granted") {
      const newest = items[0];
      const notificationKey = `rs_last_day_task_notice_${state.user.employee_id}`;
      if (localStorage.getItem(notificationKey) !== newest.id + newest.updated_at) {
        const notice = new Notification("You were tagged in a day-wise task", {
          body: `${newest.created_by_name ? newest.created_by_name + ": " : ""}${(newest.title || "").slice(0, 120)}`,
          icon: "/static/icon.svg",
          tag: `rotashift-day-task-${newest.id}`,
        });
        notice.onclick = () => {
          window.focus();
          activateDashTab(state.user.role, "today");
          notice.close();
        };
        localStorage.setItem(notificationKey, newest.id + newest.updated_at);
      }
    }
  } catch {
    /* keep last badge */
  }
}

async function pollKanbanActivity() {
  if (!state.user || document.hidden) return;
  const role = state.user.role;
  const params = new URLSearchParams();
  if (role === "admin") {
    const did = $("tasks-admin-dept")?.value || state.departments[0]?.id;
    if (!did) return;
    params.set("department_id", did);
  }
  const seen = readKanbanSeenAt();
  if (seen) params.set("since", seen);
  const qs = params.toString();
  try {
    const ping = await api(`/api/tasks/activity${qs ? `?${qs}` : ""}`);
    const items = ping.items || [];
    state.taskNotifyItems = items.slice(0, 8);
    refreshCombinedNotifyBadge();
    if (items.length && "Notification" in window && Notification.permission === "granted") {
      const newest = items[0];
      const notificationKey = `rs_last_system_notice_${state.user.employee_id}`;
      if (localStorage.getItem(notificationKey) !== newest.id + newest.updated_at) {
        const notice = new Notification("New RotaShift assignment", {
          body: `${newest.title}${newest.due_date ? ` · due ${newest.due_date}` : ""}`,
          icon: "/static/icon.svg",
          tag: `rotashift-${newest.id}`,
        });
        notice.onclick = () => { window.focus(); activateDashTab(state.user.role, "tasks"); notice.close(); };
        localStorage.setItem(notificationKey, newest.id + newest.updated_at);
      }
    }
  } catch {
    /* keep last badge */
  }
  pollDayTaskActivity();
}

function startKanbanActivityPolling() {
  show($("notify-wrap"), true);
  if (!readKanbanSeenAt()) writeKanbanSeenAt(new Date().toISOString());
  if (!readDayTaskSeenAt()) writeDayTaskSeenAt(new Date().toISOString());
  pollKanbanActivity();
  if (state.taskNotifyPoll) clearInterval(state.taskNotifyPoll);
  state.taskNotifyPoll = setInterval(pollKanbanActivity, 60000);
}

function stopKanbanActivityPolling() {
  if (state.taskNotifyPoll) clearInterval(state.taskNotifyPoll);
  state.taskNotifyPoll = null;
  state.taskNotifyItems = [];
  state.dayTaskPollItems = [];
}

function activateDashTab(dashId, tabId) {
  // Employee request tools live beside the roster; use the same entry point as Quick actions.
  if (dashId === "employee" && tabId === "requests") {
    openEmployeeApply("leave");
    return;
  }
  if (tabId === "tasks" && !IS_PROJECT_WORKSPACE) {
    window.open("/app?view=work", "rotashift-project-workspace");
    return;
  }
  document.querySelectorAll(`[data-dash="${dashId}"].dash-tab`).forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabId);
    if (b.dataset.tab === tabId) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  document.querySelectorAll(`[data-dash="${dashId}"].dash-pane`).forEach((p) => {
    show(p, p.dataset.tab === tabId);
  });
  if (tabId === "today") {
    refreshTodayHome().catch(() => {});
  }
  if (tabId === "schedule") {
    if ($("table-start")?.value && $("table-end")?.value) refreshTable().catch(() => {});
    refreshCompOffBalance().catch(() => {});
    if (state.user?.role === "admin") {
      if (!state.calendar) initCalendar().catch(() => {});
      else requestAnimationFrame(() => requestAnimationFrame(() => state.calendar.updateSize()));
    }
  }
  if ((dashId === "employee" || dashId === "manager") && tabId === "requests") {
    refreshEmployeeRequestLog();
    refreshCompOffBalance().catch(() => {});
  }
  if (dashId === "admin" && tabId === "records" && state.user?.role === "admin") {
    refreshAdminRequestLog();
  }
  if (dashId === "admin" && tabId === "approvals" && state.user?.role === "admin") {
    refreshManagerQueues();
  }
  if (dashId === "manager" && tabId === "approvals") {
    refreshManagerQueues();
    refreshManagerInlineApprovalsLog().catch(() => {});
  }
  if (dashId === "admin" && tabId === "compoff" && state.user?.role === "admin") {
    refreshCompOffLedger().catch(() => {});
  }
  if (dashId === "manager" && tabId === "records" && state.user?.role === "manager") {
    refreshManagerRequestLog();
    refreshCompOffLedger().catch(() => {});
  }
  if (dashId === "admin" && tabId === "org" && state.user?.role === "admin") {
    refreshAdminDeptList();
  }
  if (dashId === "admin" && tabId === "people" && state.user?.role === "admin") {
    refreshRegistrationRequests();
    refreshAdminUsers();
  }
  if (dashId === "admin" && tabId === "shifts") {
    refreshManagerRoster().catch(() => {});
  }
  if (tabId === "tasks") {
    updateTasksBoardUiForRole();
    Promise.allSettled([refreshProjects(), refreshTasksBoard()]);
    markKanbanActivitySeen();
  }
  if (tabId === "infovalley") {
    updateInfoValleyUiForRole();
    refreshInfoValleyBoard().catch(() => {});
  }
  if (dashId === "employee") {
    if (tabId !== "schedule") setEmployeeApplyPanel(null);
    const openApply = document.querySelector("#employee-tools .emp-apply-panel:not(.hidden)");
    updateEmpActionBar(openApply?.dataset.applyPanel || tabId);
  }
}

function applyRoleVisibility() {
  const role = state.user?.role || "employee";
  document.documentElement.classList.toggle("role-employee", role === "employee");
  document.documentElement.classList.toggle("role-manager", role === "manager");
  document.documentElement.classList.toggle("role-admin", role === "admin");
  show($("dash-employee"), role === "employee");
  show($("dash-manager"), role === "manager");
  show($("dash-admin"), role === "admin");
  show($("admin-dash-overview"), role === "admin");
  show($("admin-calendar-view"), role === "admin");
  show($("admin-cal-ctl"), role === "admin");
  show($("admin-table-ctl"), role === "admin");
  show($("bulk-dept-row"), role === "admin");
  show($("mgr-admin-dept-row"), role === "admin");
  show($("emp-schedule-quick"), false);
  show($("emp-action-bar"), role === "employee");
  show($("emp-co-own"), role === "employee" || role === "manager");
  const mgrShiftsTab = document.querySelector('.dash-tab[data-dash="manager"][data-tab="shifts"]');
  const mgrShiftsPane = document.querySelector('.dash-pane[data-dash="manager"][data-tab="shifts"]');
  show(mgrShiftsTab, false);
  show(mgrShiftsPane, false);
  const empNav = document.querySelector(".emp-dash-nav");
  if (empNav) {
    empNav.hidden = false;
    empNav.removeAttribute("aria-hidden");
  }
  const empApplyTab = document.querySelector('.dash-tab[data-dash="employee"][data-tab="requests"]');
  const empApplyPane = document.querySelector('.dash-pane[data-dash="employee"][data-tab="requests"]');
  show(empApplyTab, role === "employee");
  show(empApplyPane, false);
  updateTasksBoardUiForRole();
  updateInfoValleyUiForRole();

  const calHint = $("cal-scope-hint");
  if (calHint) {
    calHint.textContent =
      role === "admin"
        ? "Choose a department to load its shared calendar."
        : "You see everyone in your department — shifts and approved leave.";
  }
  const apprHint = $("approvals-scope-hint");
  if (apprHint) {
    apprHint.textContent =
      role === "admin"
        ? "Pending leave, shift-change, and comp-off requests from every department. Approve or reject here. Full history is under the Activity tab."
        : role === "manager"
          ? "Pending requests from your department only. An administrator must approve leave, swaps, and comp-off. The audit trail is in the Department activity log and Approval log tab."
          : "";
  }
  const mgrActLog = $("mgr-approvals-activity-log");
  if (mgrActLog) show(mgrActLog, role === "manager");

  const apprHist = $("approvals-history-lead");
  if (apprHist) {
    if (role === "manager") {
      apprHist.textContent =
        "Every decision is saved below in the department activity log, and on the Approval log tab (same data).";
      apprHist.classList.remove("hidden");
    } else if (role === "admin") {
      apprHist.textContent =
        "Every decision is saved. Open the Activity tab for organisation-wide leave, shift-change, and comp-off history.";
      apprHist.classList.remove("hidden");
    } else {
      apprHist.textContent = "";
      apprHist.classList.add("hidden");
    }
  }
  updateDashboardBanner();
  if (IS_PROJECT_WORKSPACE) {
    activateDashTab(role, "tasks");
  } else {
  if (role === "employee") activateDashTab("employee", "schedule");
  if (role === "manager") activateDashTab("manager", "schedule");
  if (role === "admin") activateDashTab("admin", "schedule");
}
}

document.querySelectorAll(".dash-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    activateDashTab(btn.dataset.dash, btn.dataset.tab);
  });
});

async function bootAuthenticated() {
  const me = await api("/api/auth/me");
  state.user = me;
  startIncomingCallPolling();
  show($("auth-section"), false);
  show($("app-section"), true);
  show($("logout-btn"), true);
  show($("change-password-btn"), true);
  show($("meet-call-btn"), true);
  show($("assistant-fab"), true);
  restoreAssistantPosition();
  $("user-slot").innerHTML = `<span class="badge ${me.role}">${me.role}</span> <strong>${escapeHtml(
    me.full_name,
  )}</strong> · ${escapeHtml(me.employee_id)} · ${escapeHtml(me.department_name || "")}`;

  const softFail = (label, err) => {
    console.error(`[RotaShift boot] ${label}:`, err);
  };

  await Promise.all([
    loadMeta().catch((e) => softFail("loadMeta", e)),
    loadDepartments().catch((e) => softFail("loadDepartments", e)),
  ]);

  mountScheduleForRole(state.user.role);
  mountRequestTools(state.user.role);
  mountShiftPanels(state.user.role);
  initAutoRoster();
  mountTasksModule(state.user.role);
  mountInfoValleyModule(state.user.role);

  if (state.user.role === "admin") {
    const pick = $("cal-dept");
    if (pick) {
      pick.onchange = () => {
        state.calendar?.refetchEvents();
      };
      if (!pick.value && state.departments[0]) pick.value = state.departments[0].id;
    }
    const tableDept = $("table-dept");
    if (tableDept) {
      tableDept.onchange = () => {
        refreshTable();
        refreshAutoRosterStatus().catch(() => {});
      };
      if (!tableDept.value && state.departments[0]) tableDept.value = state.departments[0].id;
    }
    const mgrDept = $("mgr-roster-dept");
    if (mgrDept && state.departments[0] && !mgrDept.value) mgrDept.value = state.departments[0].id;
    if (mgrDept) {
      mgrDept.onchange = () => {
        refreshManagerRoster();
      };
    }
    const taskDept = $("tasks-admin-dept");
    if (taskDept && state.departments[0] && !taskDept.value) taskDept.value = state.departments[0].id;
    if (taskDept) {
      taskDept.onchange = () => {
        state.projects = [];
        state.projectScope = null;
        Promise.allSettled([refreshProjects(true), refreshTasksBoard()]);
      };
    }
    const infoDept = $("infovalley-admin-dept") || $("infovally-admin-dept");
    if (infoDept && state.departments[0] && !infoDept.value) infoDept.value = state.departments[0].id;
    if (infoDept) {
      infoDept.onchange = () => {
        refreshInfoValleyBoard().catch(() => {});
      };
    }
  }

  setDefaultTableRange();
  applyRoleVisibility();
  startKanbanActivityPolling();

  if ($("mgr-assign-date") && !$("mgr-assign-date").value) {
    $("mgr-assign-date").value = new Date().toISOString().slice(0, 10);
  }
  const infoDateEl = $("infovalley-date") || $("infovally-date");
  if (infoDateEl && !infoDateEl.value) {
    infoDateEl.value = new Date().toISOString().slice(0, 10);
  }
  if (state.user.role === "manager" && $("mgr-roster-hint")) {
    $("mgr-roster-hint").textContent = `Everyone registered under your department (${escapeHtml(me.department_name || "")}).`;
  }

  const tr = $("table-refresh");
  if (tr) tr.onclick = () => refreshTable();
  $("table-month")?.addEventListener("change", () => {
    applyTableMonth($("table-month").value, { refresh: true });
  });
  $("table-month-prev")?.addEventListener("click", () => {
    applyTableMonth(shiftMonthValue($("table-month")?.value || currentMonthValue(), -1), { refresh: true });
  });
  $("table-month-next")?.addEventListener("click", () => {
    applyTableMonth(shiftMonthValue($("table-month")?.value || currentMonthValue(), 1), { refresh: true });
  });
  $("table-month-this")?.addEventListener("click", () => {
    applyTableMonth(currentMonthValue(), { refresh: true });
  });
  $("table-start")?.addEventListener("change", () => {
    syncMonthControlFromRange();
    refreshTable().catch(() => {});
  });
  $("table-end")?.addEventListener("change", () => {
    syncMonthControlFromRange();
    refreshTable().catch(() => {});
  });

  $("mgr-records-refresh")?.addEventListener("click", () => {
    refreshManagerRequestLog();
    refreshCompOffLedger().catch(() => {});
  });

  const auf = $("admin-user-dept-filter");
  if (auf) auf.onchange = () => refreshAdminUsers();
  const ard = $("admin-records-dept");
  if (ard) ard.onchange = () => refreshAdminRequestLog();
  const acd = $("admin-co-dept");
  if (acd) acd.onchange = () => refreshCompOffLedger();
  $("admin-co-refresh")?.addEventListener("click", () => refreshCompOffLedger());

  if (!state.adminShortcutsWired && state.user.role === "admin") {
    state.adminShortcutsWired = true;
    $("admin-go-schedule")?.addEventListener("click", () => activateDashTab("admin", "schedule"));
    $("admin-go-people")?.addEventListener("click", () => activateDashTab("admin", "people"));
    $("admin-go-approvals")?.addEventListener("click", () => activateDashTab("admin", "approvals"));
    $("admin-go-compoff")?.addEventListener("click", () => activateDashTab("admin", "compoff"));
    $("admin-go-records")?.addEventListener("click", () => activateDashTab("admin", "records"));
    $("admin-go-shifts")?.addEventListener("click", () => activateDashTab("admin", "shifts"));
    $("admin-go-today")?.addEventListener("click", () => activateDashTab("admin", "today"));
  }
}

async function tryRestoreSession() {
  if (!state.token) return;
  try {
    await bootAuthenticated();
  } catch (e) {
    logout();
    const le = $("login-err");
    if (le && e?.message) {
      le.textContent = e.message;
      le.classList.remove("hidden");
    }
  }
}

/* Auth UI */
$("tab-login").addEventListener("click", () => {
  $("tab-login").classList.add("active");
  $("tab-register").classList.remove("active");
  show($("panel-login"), true);
  show($("panel-register"), false);
  const ler = $("login-err");
  if (ler) {
    ler.classList.add("hidden");
    ler.textContent = "";
  }
});
$("tab-register").addEventListener("click", () => {
  $("tab-register").classList.add("active");
  $("tab-login").classList.remove("active");
  show($("panel-login"), false);
  show($("panel-register"), true);
  $("reg-err")?.classList.add("hidden");
  (async () => {
    try {
      await loadDepartments();
    } catch {
      /* e.g. cold start / network; department list may come from registration meta */
    }
    await loadRegistrationMeta();
  })();
});

document.querySelectorAll("#reg-role-tabs button").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.disabled) return;
    regState.role = btn.dataset.role;
    document.querySelectorAll("#reg-role-tabs button").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    updateRegistrationFormUi();
  });
});

function bindPasswordVisibility(wrap) {
  const input = wrap.querySelector("input");
  const btn = wrap.querySelector(".password-toggle, .reg-code-toggle");
  if (!input || !btn) return;
  btn.addEventListener("click", () => {
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.textContent = show ? "Hide" : "Show";
    btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
  });
}

document.querySelectorAll(".password-input-wrap, .reg-code-input-wrap").forEach(bindPasswordVisibility);

$("login-btn").addEventListener("click", async () => {
  $("login-err").classList.add("hidden");
  try {
    const body = {
      employee_id: $("login-emp").value.trim(),
      password: $("login-pass").value,
    };
    const data = await api("/api/auth/login", { method: "POST", body: JSON.stringify(body) });
    setToken(data.access_token, data.user);
    try {
      await bootAuthenticated();
      $("app-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (bootErr) {
      logout();
      throw bootErr;
    }
  } catch (e) {
    $("login-err").textContent = e.message;
    $("login-err").classList.remove("hidden");
  }
});

$("register-btn").addEventListener("click", async () => {
  const regBtn = $("register-btn");
  $("reg-err").classList.add("hidden");
  const prevLabel = regBtn?.textContent;
  if (regBtn) {
    regBtn.disabled = true;
    regBtn.textContent = "Submitting request…";
  }
  try {
    await loadRegistrationMeta({ downgradeRole: false });

    const deptName = ($("reg-dept").value || "").trim().toLowerCase();
    if (!deptName) throw new Error("Select a department.");
    if (regState.role === "manager" && !regState.meta.manager_registration_enabled) {
      throw new Error(
        "Manager registration is not enabled on this server. Set ROTASHIFT_REGISTER_CODE_MANAGER in .env or environment and restart.",
      );
    }
    if (regState.role === "admin" && !regState.meta.admin_registration_enabled) {
      throw new Error(
        "Administrator registration is not enabled on this server. Set ROTASHIFT_REGISTER_CODE_ADMIN in .env or environment and restart.",
      );
    }
    const empId = $("reg-emp").value.trim();
    if (!empId) throw new Error("Enter an employee ID.");
    const fullName = $("reg-name").value.trim();
    if (!fullName) throw new Error("Enter your full name.");
    const pw = $("reg-pass").value;
    if (!pw || pw.length < 6) throw new Error("Password must be at least 6 characters.");
    const body = {
      employee_id: empId,
      password: pw,
      full_name: fullName,
      department_name: deptName,
      role: regState.role,
      gmail: $("reg-gmail").value.trim() || null,
    };
    if (regState.role === "manager" || regState.role === "admin") {
      const code = $("reg-code")?.value?.trim() || "";
      if (!code) {
        throw new Error("Enter your organisation invite code in the highlighted section above.");
      }
      body.registration_code = code;
    }
    const data = await api("/api/auth/register", { method: "POST", body: JSON.stringify(body) });
    $("reg-err").textContent = data.message || "Registration submitted for administrator approval.";
    $("reg-err").classList.remove("hidden", "error");
    $("reg-err").classList.add("success");
    if (regBtn) regBtn.textContent = "Request submitted";
  } catch (e) {
    $("reg-err").textContent = e.message;
    $("reg-err").classList.remove("hidden");
  } finally {
    if (regBtn) {
      regBtn.disabled = false;
      regBtn.textContent = prevLabel || "Submit registration request";
    }
  }
});

$("logout-btn").addEventListener("click", () => logout());

$("co-trace-close")?.addEventListener("click", closeCompOffTrace);
$("co-trace-done")?.addEventListener("click", closeCompOffTrace);
$("co-trace-modal")?.addEventListener("click", (event) => {
  if (event.target === $("co-trace-modal")) closeCompOffTrace();
});
$("roster-request-close")?.addEventListener("click", closeRosterRequestModal);
$("roster-request-cancel")?.addEventListener("click", closeRosterRequestModal);
$("roster-request-to")?.addEventListener("change", () => syncWoMoveFields());
$("roster-request-submit")?.addEventListener("click", () => submitRosterCellRequest().catch((e) => {
  const msg = $("roster-request-msg");
  if (msg) msg.textContent = e.message || String(e);
}));
$("roster-request-modal")?.addEventListener("click", (event) => {
  if (event.target === $("roster-request-modal")) closeRosterRequestModal();
});

$("notify-bell-btn")?.addEventListener("click", (event) => {
  event.stopPropagation();
  const open = !state.taskNotifyOpen;
  state.taskNotifyOpen = open;
  show($("notify-panel"), open);
  $("notify-bell-btn")?.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) {
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
    renderNotifyPanel();
    pollKanbanActivity();
  }
});
$("notify-mark-read")?.addEventListener("click", (event) => {
  event.stopPropagation();
  markAllNotifySeen();
});
document.addEventListener("click", (event) => {
  if (!state.taskNotifyOpen) return;
  if (event.target.closest("#notify-wrap")) return;
  closeNotifyPanel();
});

$("registration-requests-refresh")?.addEventListener("click", refreshRegistrationRequests);
$("registration-requests")?.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-registration-action]");
  const card = event.target.closest("[data-registration-id]");
  if (!button || !card) return;
  const action = button.dataset.registrationAction;
  const requestId = card.dataset.registrationId;
  if (action === "reject" && !confirm("Reject this registration request?")) return;
  card.querySelectorAll("button").forEach((item) => { item.disabled = true; });
  try {
    await api(`/api/auth/registration-requests/${encodeURIComponent(requestId)}/${action}`, { method: "POST" });
    await Promise.all([refreshRegistrationRequests(), refreshAdminUsers(), refreshManagerRoster().catch(() => {})]);
  } catch (error) {
    alert(error.message || "The registration request could not be updated.");
    card.querySelectorAll("button").forEach((item) => { item.disabled = false; });
  }
});

/* Employee */
$("leave-submit").addEventListener("click", async () => {
  try {
    if (!$("leave-start").value || !$("leave-end").value) {
      showEmployeeRequestNotice("Please choose start and end dates for leave.", "error");
      return;
    }
    const useCompOff = Boolean($("leave-use-compoff")?.checked);
    const path = useCompOff ? "/api/requests/comp-off/avail" : "/api/requests/leave";
    const res = await api(path, {
      method: "POST",
      body: JSON.stringify({
        start_date: $("leave-start").value,
        end_date: $("leave-end").value,
        reason: $("leave-reason").value,
      }),
    });
    showEmployeeRequestNotice(
      useCompOff
        ? `Comp-off applied (${res.days || "those"} day(s)). The roster shows CO now so your department can see it. After approval it stays paid CO.`
        : `Leave request submitted successfully. Reference id: ${res.id}. Status: ${res.status ?? "pending"} — an administrator will review it. You can track it in the log below.`,
      "success",
    );
    $("leave-reason").value = "";
    if ($("leave-use-compoff")) $("leave-use-compoff").checked = false;
    await refreshEmployeeRequestLog();
    await refreshCompOffBalance();
    await refreshManagerQueues();
    await refreshTodayHome().catch(() => {});
    await refreshTable().catch(() => {});
    setEmployeeApplyPanel("status");
  } catch (e) {
    showEmployeeRequestNotice(e.message, "error");
  }
});

$("co-earn-submit")?.addEventListener("click", async () => {
  try {
    if (!$("co-earn-date")?.value) {
      showEmployeeRequestNotice("Choose the date you worked extra.", "error");
      return;
    }
    const res = await api("/api/requests/comp-off/earn", {
      method: "POST",
      body: JSON.stringify({
        work_date: $("co-earn-date").value,
        earn_type: $("co-earn-type").value,
        worked_shift: $("co-earn-shift").value,
        reason: $("co-earn-reason")?.value || "",
      }),
    });
    const earnType = $("co-earn-type").value;
    showEmployeeRequestNotice(
      earnType === "joint_ca"
        ? `Overnight C then A submitted (${res.work_date || $("co-earn-date").value} → ${res.span_end_date || "next morning"}). After approval the roster shows C, then A the next day. You can still apply B or C after that A.`
        : `Comp-off earn submitted. Reference id: ${res.id}. After approval, one paid day is added to your bank.`,
      "success",
    );
    if ($("co-earn-reason")) $("co-earn-reason").value = "";
    await refreshEmployeeRequestLog();
    await refreshCompOffBalance();
    await refreshManagerQueues();
    await refreshTodayHome().catch(() => {});
    await refreshTable().catch(() => {});
    setEmployeeApplyPanel("status");
  } catch (e) {
    showEmployeeRequestNotice(e.message, "error");
  }
});

$("chg-from")?.addEventListener("change", () => fillSwapToSelect($("chg-from").value));

$("chg-submit").addEventListener("click", async () => {
  try {
    if (!$("chg-date").value) {
      showEmployeeRequestNotice("Please choose the date for the shift change.", "error");
      return;
    }
    const toCode = $("chg-to").value;
    const fromCode = $("chg-from").value;
    const date = $("chg-date").value;
    const reason = $("chg-reason").value;
    if (toCode === "__avail") {
      const res = await api("/api/requests/comp-off/avail", {
        method: "POST",
        body: JSON.stringify({ start_date: date, end_date: date, reason }),
      });
      showEmployeeRequestNotice(
        `Comp-off avail requested for ${date}. After administrator approval the roster shows CO (no loss of pay). Reference id: ${res.id}.`,
        "success",
      );
    } else {
      const res = await api("/api/requests/shift-change", {
        method: "POST",
        body: JSON.stringify({
          date,
          from_shift: fromCode,
          to_shift: toCode,
          reason,
        }),
      });
      showEmployeeRequestNotice(
        `Shift change request submitted successfully. Reference id: ${res.id}. Status: ${res.status ?? "pending"} — an administrator will review it. You can track it in the log below.`,
        "success",
      );
    }
    $("chg-reason").value = "";
    await refreshEmployeeRequestLog();
    await refreshManagerQueues();
    await refreshTodayHome().catch(() => {});
    await refreshTable().catch(() => {});
    setEmployeeApplyPanel("status");
  } catch (e) {
    showEmployeeRequestNotice(e.message, "error");
  }
});

$("emp-log-refresh").addEventListener("click", () => {
  refreshEmployeeRequestLog();
});

$("mgr-roster-refresh").addEventListener("click", () => {
  refreshManagerRoster().catch((e) => {
    $("mgr-assign-msg").textContent = e.message;
  });
});

$("mgr-assign-submit").addEventListener("click", async () => {
  $("mgr-assign-msg").textContent = "";
  if (state.user?.role !== "admin") {
    $("mgr-assign-msg").textContent = "Only an administrator can assign shifts.";
    return;
  }
  const emp = $("mgr-assign-member").value.trim();
  const date = $("mgr-assign-date").value;
  const shift = $("mgr-assign-shift").value;
  if (!emp) {
    $("mgr-assign-msg").textContent = "Select a team member.";
    return;
  }
  if (!date) {
    $("mgr-assign-msg").textContent = "Pick a date.";
    return;
  }
  const payload = {
    overwrite_existing: true,
    assignments: [{ employee_id: emp, date, shift_code: shift }],
  };
  if (state.user.role === "admin") {
    payload.department_id = $("mgr-roster-dept").value;
    if (!payload.department_id) {
      $("mgr-assign-msg").textContent = "Choose a department first.";
      return;
    }
  }
  $("mgr-assign-msg").textContent = "Saving…";
  try {
    const res = await api("/api/shifts/bulk", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    $("mgr-assign-msg").textContent = `Saved. (${res.upserted || 0} assignment(s))`;
    if (state.calendar) state.calendar.refetchEvents();
    await refreshTable();
  } catch (e) {
    $("mgr-assign-msg").textContent = e.message;
  }
});

/* Bulk */
const MONTH_ABBR = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function pad2(n) {
  return String(n).padStart(2, "0");
}

// Parse a header cell into an ISO date (YYYY-MM-DD), or null if it is not a date.
// Supports: 2026-07-07, 07-Jul, 7 Jul, Jul-07, 07-Jul-2026, 07/07/2026, 7/7.
function parseHeaderDate(raw, fallbackYear) {
  const s = String(raw || "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/); // ISO
  if (m) return `${m[1]}-${pad2(+m[2])}-${pad2(+m[3])}`;
  // day + month name (either order), optional year
  m = s.match(/^(\d{1,2})[\s\-/]([A-Za-z]{3,})\.?(?:[\s\-/](\d{2,4}))?$/);
  if (!m) {
    const m2 = s.match(/^([A-Za-z]{3,})\.?[\s\-/](\d{1,2})(?:[\s\-/](\d{2,4}))?$/);
    if (m2) m = [m2[0], m2[2], m2[1], m2[3]];
  }
  if (m) {
    const day = +m[1];
    const mon = MONTH_ABBR[String(m[2]).slice(0, 3).toLowerCase()];
    if (!mon || day < 1 || day > 31) return null;
    let year = m[3] ? +m[3] : fallbackYear;
    if (m[3] && String(m[3]).length === 2) year += 2000;
    return `${year}-${pad2(mon)}-${pad2(day)}`;
  }
  // numeric day/month(/year) — assume day-first (DD/MM) as in the pasted grid
  m = s.match(/^(\d{1,2})[/\-.](\d{1,2})(?:[/\-.](\d{2,4}))?$/);
  if (m) {
    const day = +m[1];
    const mon = +m[2];
    if (mon < 1 || mon > 12 || day < 1 || day > 31) return null;
    let year = m[3] ? +m[3] : fallbackYear;
    if (m[3] && String(m[3]).length === 2) year += 2000;
    return `${year}-${pad2(mon)}-${pad2(day)}`;
  }
  return null;
}

function splitRow(line) {
  // Excel/Sheets copy is tab-separated; comma for CSV; otherwise treat runs of
  // 2+ spaces as column gaps (single spaces stay inside names like "Aviseka Acharya").
  // Keep empty leading/interior cells for tab/comma so column alignment (e.g. blank
  // Name + Employee ID above the dates) is preserved — only strip a trailing CR.
  const clean = line.replace(/\r$/, "");
  let cells;
  if (clean.includes("\t")) cells = clean.split("\t");
  else if (clean.includes(",")) cells = clean.split(",");
  else {
    const t = clean.trim();
    cells = /\s{2,}/.test(t) ? t.split(/\s{2,}/) : t.split(/\s+/);
  }
  return cells.map((c) => c.trim());
}

const MONTH_NAME = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11,
  december: 12, dec: 12,
};
const WEEKDAY_INDEX = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2,
  wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6,
};

function parseDayNumber(raw) {
  const s = String(raw || "").trim();
  if (!/^\d{1,2}$/.test(s)) return null;
  const day = +s;
  return day >= 1 && day <= 31 ? day : null;
}

function parseWeekdayName(raw) {
  const key = String(raw || "").trim().toLowerCase().replace(/\.$/, "");
  if (!key) return null;
  if (Object.prototype.hasOwnProperty.call(WEEKDAY_INDEX, key)) return WEEKDAY_INDEX[key];
  return Object.prototype.hasOwnProperty.call(WEEKDAY_INDEX, key.slice(0, 3))
    ? WEEKDAY_INDEX[key.slice(0, 3)]
    : null;
}

function parseMonthYearText(raw, fallbackYear) {
  const s = String(raw || "").trim();
  if (!s) return null;
  const iso = s.match(/\b(\d{4})-(\d{1,2})\b/);
  if (iso) {
    const month = +iso[2];
    if (month >= 1 && month <= 12) return { year: +iso[1], month };
  }
  const named = s.match(
    /\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\b\.?(?:[\s,/-]+(\d{2,4}))?/i
  );
  if (!named) return null;
  const month = MONTH_NAME[named[1].toLowerCase()];
  if (!month) return null;
  let year = named[2] ? +named[2] : fallbackYear;
  if (named[2] && String(named[2]).length === 2) year += 2000;
  return { year, month };
}

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function isoFromParts(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function addMonths(year, month, delta) {
  const idx = year * 12 + (month - 1) + delta;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

function firstMonthDayCols(dayCols) {
  const first = [];
  let prev = 0;
  for (const col of dayCols) {
    if (prev && col.day < prev) break;
    first.push(col);
    prev = col.day;
  }
  return first;
}

function inferMonthFromWeekdays(year, dayCols, weekdayByCol) {
  if (!dayCols.length) return null;
  const matches = [];
  for (let month = 1; month <= 12; month++) {
    let ok = true;
    for (const col of dayCols) {
      const iso = isoFromParts(year, month, col.day);
      if (!iso) {
        ok = false;
        break;
      }
      const expected = weekdayByCol[col.idx];
      if (expected != null) {
        const actual = new Date(year, month - 1, col.day).getDay();
        if (actual !== expected) {
          ok = false;
          break;
        }
      }
    }
    if (ok) matches.push(month);
  }
  return matches.length === 1 ? matches[0] : null;
}

function validShiftCodes() {
  return new Set(Object.keys(state.shiftLegend || {}).map((c) => c.toUpperCase()));
}

function collectGridAssignments(rows, headerIdx, dateCols, idCol, errors) {
  const validCodes = validShiftCodes();
  const assignments = [];
  rows.forEach((cells, i) => {
    if (i <= headerIdx) return;
    const emp = ((idCol >= 0 ? cells[idCol] : "") || cells[cells.length - dateCols.length - 1] || "").trim();
    if (!emp) return;
    if (/^(employee|emp|name|id)\b/i.test(emp) || parseHeaderDate(emp, 2000) || parseDayNumber(emp) || parseWeekdayName(emp)) {
      return;
    }
    dateCols.forEach((col, k) => {
      const cell = cells[col.idx] != null ? cells[col.idx] : cells[cells.length - dateCols.length + k];
      const code = String(cell || "").trim().toUpperCase();
      if (!code) return;
      if (validCodes.size && !validCodes.has(code)) {
        errors.push(`Row ${i + 1} ${emp}: unknown code "${code}"`);
        return;
      }
      assignments.push({ employee_id: emp, date: col.iso, shift_code: code });
    });
  });
  return assignments;
}

function findEmployeeIdCol(headerCells, firstDateIdx) {
  const named = headerCells.findIndex((c) => /employee|\bemp\b|\bid\b/i.test(c || ""));
  if (named >= 0) return named;
  return firstDateIdx > 0 ? firstDateIdx - 1 : 0;
}

function excelSerialToIso(serial) {
  if (!Number.isFinite(serial) || serial < 20000 || serial > 80000) return null;
  const utc = Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000;
  const d = new Date(utc);
  if (Number.isNaN(d.getTime())) return null;
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function parseRosterHeaderCell(raw, fallbackYear) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^\d{5}$/.test(s)) {
    const iso = excelSerialToIso(+s);
    if (iso) return { type: "date", iso };
  }
  const iso = parseHeaderDate(s, fallbackYear);
  if (iso) return { type: "date", iso };
  let m = s.match(/^(\d{1,2})[\s\-/]+([A-Za-z]{3,})$/);
  if (m && parseWeekdayName(m[2]) != null) {
    const day = +m[1];
    if (day >= 1 && day <= 31) return { type: "day", day, weekday: parseWeekdayName(m[2]) };
  }
  m = s.match(/^([A-Za-z]{3,})[\s\-/]+(\d{1,2})$/);
  if (m && parseWeekdayName(m[1]) != null) {
    const day = +m[2];
    if (day >= 1 && day <= 31) return { type: "day", day, weekday: parseWeekdayName(m[1]) };
  }
  const day = parseDayNumber(s);
  return day ? { type: "day", day } : null;
}

function isSequentialDayHeaders(days) {
  if (days.length < 2) return false;
  let steps = 0;
  for (let i = 1; i < days.length; i++) {
    if (days[i] === days[i - 1] + 1 || (days[i - 1] >= 28 && days[i] === 1)) steps += 1;
  }
  return steps >= Math.min(2, days.length - 1);
}

function isRosterHeaderRow(cells, nextCells, fallbackYear) {
  const parsed = cells.map((c) => parseRosterHeaderCell(c, fallbackYear)).filter(Boolean);
  if (parsed.length < 2) return false;
  if (parsed.filter((p) => p.type === "date").length >= 2) return true;
  const days = parsed.filter((p) => p.type === "day").map((p) => p.day);
  if (days.length < 2) return false;
  const hasIdHeader = cells.some((c) => /employee|\bname\b/i.test(c || ""));
  const nextWeekdays = (nextCells || []).filter((c) => parseWeekdayName(c) != null).length >= 2;
  const combinedWeekdays = parsed.filter((p) => p.weekday != null).length >= 2;
  return hasIdHeader || nextWeekdays || combinedWeekdays || isSequentialDayHeaders(days);
}

function blockTitleYear(rows, headerIdx, fallbackYear) {
  for (const cells of rows.slice(0, headerIdx)) {
    const parsed = parseMonthYearText(cells.join(" "), fallbackYear);
    if (parsed?.year) return parsed.year;
  }
  return fallbackYear;
}

function looksLikeEmployeeDataRow(cells) {
  if (!cells || cells.length < 3) return false;
  const idLike = cells.find((c) => c && !parseWeekdayName(c) && !parseDayNumber(c) && !parseHeaderDate(c, 2000));
  if (!idLike || /^(employee|emp|name|id|shift|total)\b/i.test(idLike)) return false;
  return cells.some((c) => /^(A|B|C|G|L|WO|CO)$/i.test(String(c || "").trim()));
}

// Classic grid: date headers such as 31-Aug, 01-Jan-2027, 01/01/2027 or 2027-01-01.
function parseClassicDateGrid(rows, fallbackYear) {
  const headerGuess = rows.findIndex((cells, i) => isRosterHeaderRow(cells, rows[i + 1], fallbackYear));
  const year = blockTitleYear(rows, headerGuess < 0 ? 0 : headerGuess, fallbackYear);
  let headerIdx = -1;
  let dateCols = [];
  rows.forEach((cells, i) => {
    if (!isRosterHeaderRow(cells, rows[i + 1], year)) return;
    const found = [];
    cells.forEach((c, idx) => {
      const parsed = parseRosterHeaderCell(c, year);
      if (parsed?.type === "date") found.push({ idx, iso: parsed.iso });
    });
    if (found.length > dateCols.length) {
      dateCols = found;
      headerIdx = i;
    }
  });
  if (headerIdx < 0 || dateCols.length < 2) return null;
  const errors = [];
  const idCol = findEmployeeIdCol(rows[headerIdx], dateCols[0].idx);
  const assignments = collectGridAssignments(rows, headerIdx, dateCols, idCol, errors);
  return { assignments, errors, detectedMonth: dateCols[0].iso.slice(0, 7) };
}

// Team Excel format: Name | Employee ID | 01 | 02 | … plus a weekday row,
// optional title (Shift Rota — Jan 2027) and optional month banners.
function parseDayNumberGrid(rows, fallbackYear) {
  let headerIdx = -1;
  let dayCols = [];
  const headerGuess = rows.findIndex((cells, i) => isRosterHeaderRow(cells, rows[i + 1], fallbackYear));
  const yearHint = blockTitleYear(rows, headerGuess < 0 ? 0 : headerGuess, fallbackYear);
  rows.forEach((cells, i) => {
    if (!isRosterHeaderRow(cells, rows[i + 1], yearHint)) return;
    const found = [];
    cells.forEach((c, idx) => {
      const parsed = parseRosterHeaderCell(c, yearHint);
      if (parsed?.type === "day") found.push({ idx, day: parsed.day, weekday: parsed.weekday });
    });
    if (found.length > dayCols.length) {
      dayCols = found;
      headerIdx = i;
    }
  });
  if (headerIdx < 0 || dayCols.length < 2) return null;

  const weekdayByCol = {};
  const weekdayRow = rows[headerIdx + 1] || [];
  let weekdayHits = 0;
  weekdayRow.forEach((c, idx) => {
    const wd = parseWeekdayName(c);
    if (wd != null) {
      weekdayByCol[idx] = wd;
      weekdayHits += 1;
    }
  });
  dayCols.forEach((col) => {
    if (col.weekday != null && weekdayByCol[col.idx] == null) {
      weekdayByCol[col.idx] = col.weekday;
      weekdayHits += 1;
    }
  });
  if (weekdayHits < 2) {
    Object.keys(weekdayByCol).forEach((k) => delete weekdayByCol[k]);
  }

  const banners = [];
  let titleMonth = null;
  rows.slice(0, headerIdx).forEach((cells) => {
    const joined = parseMonthYearText(cells.join(" "), yearHint);
    if (joined && !titleMonth) titleMonth = joined;
    cells.forEach((c, idx) => {
      const parsed = parseMonthYearText(c, yearHint);
      if (!parsed) return;
      const hasYear = /\d{2,4}/.test(c);
      const fullName = /\b(january|february|march|april|june|july|august|september|october|november|december)\b/i.test(c);
      if (!hasYear && !fullName) return;
      banners.push({ col: idx, year: parsed.year, month: parsed.month });
      if (!titleMonth) titleMonth = parsed;
    });
  });

  const fallbackMonth = bulkFallbackMonthNumber();
  let year = titleMonth?.year || yearHint;
  let month =
    titleMonth?.month ||
    inferMonthFromWeekdays(year, firstMonthDayCols(dayCols), weekdayByCol) ||
    fallbackMonth;

  const errors = [];
  if (!month) {
    errors.push("Day headers like 01, 02 need a month. Include a title such as Jan 2027, or set the month above.");
    return { assignments: [], errors };
  }

  const dateCols = [];
  let prevDay = 0;
  dayCols.forEach((col) => {
    const banner = [...banners].reverse().find((b) => b.col <= col.idx);
    if (banner) {
      year = banner.year;
      month = banner.month;
    } else if (prevDay && col.day < prevDay) {
      const next = addMonths(year, month, 1);
      year = next.year;
      month = next.month;
    }
    const iso = isoFromParts(year, month, col.day);
    if (!iso) {
      errors.push(`No date for day ${pad2(col.day)} in ${year}-${pad2(month)}`);
    } else {
      dateCols.push({ idx: col.idx, iso });
    }
    prevDay = col.day;
  });
  if (dateCols.length < 2) {
    return { assignments: [], errors: errors.length ? errors : ["Could not read day headers from the pasted roster."] };
  }

  const idCol = findEmployeeIdCol(rows[headerIdx], dayCols[0].idx);
  const assignments = collectGridAssignments(rows, headerIdx, dateCols, idCol, errors);
  return { assignments, errors, detectedMonth: dateCols[0].iso.slice(0, 7) };
}

function splitRosterBlocks(rows, fallbackYear) {
  const headerIdxs = [];
  rows.forEach((cells, i) => {
    if (isRosterHeaderRow(cells, rows[i + 1], fallbackYear)) headerIdxs.push(i);
  });
  if (!headerIdxs.length) return [rows];
  return headerIdxs.map((headerIdx, i) => {
    let start = headerIdx;
    const minStart = i === 0 ? 0 : headerIdxs[i - 1] + 1;
    while (start > minStart && !looksLikeEmployeeDataRow(rows[start - 1])) start -= 1;
    const end = i + 1 < headerIdxs.length ? headerIdxs[i + 1] : rows.length;
    let blockEnd = end;
    if (i + 1 < headerIdxs.length) {
      let nextStart = headerIdxs[i + 1];
      while (nextStart > headerIdx + 1 && !looksLikeEmployeeDataRow(rows[nextStart - 1])) nextStart -= 1;
      blockEnd = nextStart;
    }
    return rows.slice(start, blockEnd);
  });
}

function parseRosterBlock(rows, fallbackYear) {
  return parseClassicDateGrid(rows, fallbackYear) || parseDayNumberGrid(rows, fallbackYear);
}

// Grid paste (Excel/Sheets): one or more month blocks, each with a date or day header.
// Returns { assignments, errors } or null when the text is not a grid.
function parseRosterGrid(raw, fallbackYear) {
  const rows = raw
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map(splitRow);
  if (!rows.length) return null;
  const blocks = splitRosterBlocks(rows, fallbackYear);
  const assignments = [];
  const errors = [];
  let detectedMonth = "";
  let parsedAny = false;
  blocks.forEach((block) => {
    const parsed = parseRosterBlock(block, fallbackYear);
    if (!parsed) return;
    parsedAny = true;
    assignments.push(...parsed.assignments);
    errors.push(...parsed.errors);
    if (!detectedMonth && parsed.detectedMonth) detectedMonth = parsed.detectedMonth;
  });
  if (!parsedAny) return parseRosterBlock(rows, fallbackYear);
  return { assignments, errors, detectedMonth };
}

function looksLikeRosterGrid(raw) {
  return raw.includes("\t") || raw.split(/\r?\n/).some((line) => splitRow(line).length >= 4);
}

// Shared by the live preview and the submit handler: try the grid parser first,
// fall back to one-assignment-per-line CSV (EMPLOYEE_ID,YYYY-MM-DD,CODE).
function parseBulkInput(raw, fallbackYear) {
  const grid = parseRosterGrid(raw, fallbackYear);
  if (grid) {
    return {
      assignments: grid.assignments,
      errs: grid.errors.slice(),
      mode: "grid",
      detectedMonth: grid.detectedMonth || "",
    };
  }
  if (looksLikeRosterGrid(raw)) {
    return {
      assignments: [],
      errs: ["Paste the Excel roster grid with Name, Employee ID, and date or day columns (01-Jan, 01/01/2027, or 01, 02, …)."],
      mode: "grid",
    };
  }
  const assignments = [];
  const errs = [];
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  lines.forEach((line, i) => {
    const parts = line.split(",").map((x) => x.trim());
    if (parts.length < 3) {
      errs.push(`Line ${i + 1}: need EMPLOYEE_ID,YYYY-MM-DD,CODE`);
      return;
    }
    assignments.push({
      employee_id: parts[0],
      date: parts[1],
      shift_code: parts[2].toUpperCase(),
    });
  });
  return { assignments, errs, mode: "csv" };
}

function bulkFallbackMonthValue() {
  const monthVal = $("bulk-month") && $("bulk-month").value;
  if (monthVal && /^\d{4}-\d{2}$/.test(monthVal)) return monthVal;
  const tableMonth = $("table-month") && $("table-month").value;
  if (tableMonth && /^\d{4}-\d{2}$/.test(tableMonth)) return tableMonth;
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
}

function bulkFallbackYear() {
  return parseInt(bulkFallbackMonthValue().slice(0, 4), 10);
}

function bulkFallbackMonthNumber() {
  return parseInt(bulkFallbackMonthValue().slice(5, 7), 10);
}

// Employee IDs currently loaded into the team picker (populated by
// refreshManagerRoster) — used only as a client-side hint in the preview;
// the server is still the authority on who is actually in-department.
function currentTeamEmployeeIds() {
  const sel = $("mgr-assign-member");
  if (!sel) return null;
  const ids = Array.from(sel.options)
    .map((o) => (o.value || "").trim().toUpperCase())
    .filter(Boolean);
  return ids.length ? new Set(ids) : null;
}

let bulkPreviewTimer = null;
function scheduleBulkPreview() {
  clearTimeout(bulkPreviewTimer);
  bulkPreviewTimer = setTimeout(renderBulkPreview, 150);
}

function renderBulkPreview() {
  const box = $("bulk-preview");
  if (!box) return;
  const raw = $("bulk-lines").value.trim();
  if (!raw) {
    box.className = "bulk-preview hidden";
    box.innerHTML = "";
    return;
  }

  const { assignments, errs, mode, detectedMonth } = parseBulkInput(raw, bulkFallbackYear());
  if (detectedMonth && $("bulk-month") && $("bulk-month").value !== detectedMonth) {
    $("bulk-month").value = detectedMonth;
  }

  if (!assignments.length) {
    box.className = "bulk-preview bulk-preview--error";
    box.innerHTML = `<strong>Nothing to apply yet.</strong> ${
      errs.length
        ? escapeHtml(errs.slice(0, 5).join(" "))
        : "Check the pasted format against the example above."
    }`;
    return;
  }

  const empIds = [...new Set(assignments.map((a) => a.employee_id.trim().toUpperCase()))];
  const dates = [...new Set(assignments.map((a) => a.date))].sort();
  const known = currentTeamEmployeeIds();
  const unknown = known ? empIds.filter((id) => !known.has(id)) : [];

  let cls = "bulk-preview bulk-preview--ok";
  const parts = [
    `<strong>${assignments.length}</strong> shift code${assignments.length === 1 ? "" : "s"} for ` +
      `<strong>${empIds.length}</strong> employee${empIds.length === 1 ? "" : "s"}, ` +
      `<strong>${dates.length}</strong> date${dates.length === 1 ? "" : "s"} ` +
      `(${escapeHtml(dates[0])} → ${escapeHtml(dates[dates.length - 1])})` +
      `${
        new Set(dates.map((d) => d.slice(0, 7))).size > 1
          ? `, <strong>${new Set(dates.map((d) => d.slice(0, 7))).size}</strong> months`
          : ""
      }. ` +
      `Parsed as ${mode === "grid" ? "a roster grid" : "CSV lines"}.`,
  ];

  if (errs.length) {
    cls = "bulk-preview bulk-preview--warn";
    parts.push(
      `<div><strong>${errs.length}</strong> row${errs.length === 1 ? "" : "s"} skipped:</div>` +
        `<ul>${errs
          .slice(0, 5)
          .map((e) => `<li>${escapeHtml(e)}</li>`)
          .join("")}${errs.length > 5 ? `<li>…and ${errs.length - 5} more</li>` : ""}</ul>`
    );
  }

  if (unknown.length) {
    cls = "bulk-preview bulk-preview--warn";
    parts.push(
      `<div><strong>${unknown.length}</strong> employee ID${unknown.length === 1 ? "" : "s"} not in the ` +
        `currently loaded team — double-check the department/IDs:</div>` +
        `<ul>${unknown
          .slice(0, 8)
          .map((id) => `<li>${escapeHtml(id)}</li>`)
          .join("")}${unknown.length > 8 ? `<li>…and ${unknown.length - 8} more</li>` : ""}</ul>`
    );
  }

  box.className = cls;
  box.innerHTML = parts.join("");
}

$("bulk-submit").addEventListener("click", async () => {
  if (state.user?.role !== "admin") {
    $("bulk-msg").textContent = "Only an administrator can assign shifts.";
    return;
  }
  const raw = $("bulk-lines").value.trim();
  if (!raw) {
    $("bulk-msg").textContent = "Paste a roster grid or CSV lines first.";
    return;
  }
  const fallbackYear = bulkFallbackYear();
  const { assignments, errs } = parseBulkInput(raw, fallbackYear);
  if (!assignments.length) {
    $("bulk-msg").textContent = errs.length
      ? errs.join(" ")
      : "Nothing to apply — check the pasted format.";
    return;
  }
  if (errs.length) {
    $("bulk-msg").textContent = errs.join(" ");
    return;
  }
  const overwrite = $("bulk-overwrite") ? $("bulk-overwrite").checked : true;
  const payload = { assignments, overwrite_existing: overwrite, preserve_leave: true };
  if (state.user.role === "admin") {
    payload.department_id = $("bulk-dept").value;
    if (!payload.department_id) {
      $("bulk-msg").textContent = "Select department for bulk assignment.";
      return;
    }
  }

  const empCount = new Set(assignments.map((a) => a.employee_id.trim().toUpperCase())).size;
  const dates = [...new Set(assignments.map((a) => a.date))].sort();
  const confirmed = window.confirm(
    `Apply ${assignments.length} shift code${assignments.length === 1 ? "" : "s"} for ${empCount} ` +
      `employee${empCount === 1 ? "" : "s"} from ${dates[0]} to ${dates[dates.length - 1]}?\n\n` +
      (overwrite
        ? `Shifts already allotted on these dates will be REPLACED. Approved leave is kept.`
        : `Existing employee/date cells will be preserved. Only empty roster cells will be filled.`)
  );
  if (!confirmed) {
    $("bulk-msg").textContent = "Cancelled — nothing was saved.";
    return;
  }

  $("bulk-msg").textContent = "Saving…";
  const res = await api("/api/shifts/bulk", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const serverErrs = res.errors || [];
  let msg = `Added ${res.upserted} new shift${res.upserted === 1 ? "" : "s"}.`;
  if (res.updated) {
    msg += ` Changed ${res.updated} existing shift${res.updated === 1 ? "" : "s"}.`;
  }
  if (res.leave_kept) {
    msg += ` Kept ${res.leave_kept} approved leave day${res.leave_kept === 1 ? "" : "s"}.`;
  } else if (res.preserved) {
    msg += ` Preserved ${res.preserved} existing roster cell${res.preserved === 1 ? "" : "s"}.`;
  }
  if (serverErrs.length) {
    const shown = serverErrs
      .slice(0, 5)
      .map((e) => `${e.employee_id}: ${e.error}`)
      .join("; ");
    msg += ` ${serverErrs.length} skipped — ${shown}${serverErrs.length > 5 ? "…" : ""}`;
  }
  $("bulk-msg").textContent = msg;
  if (!serverErrs.length) {
    $("bulk-lines").value = "";
    renderBulkPreview();
  }
  if (state.calendar) state.calendar.refetchEvents();
  await refreshTable();
});

if ($("bulk-lines")) {
  $("bulk-lines").addEventListener("input", scheduleBulkPreview);
}
if ($("bulk-month")) {
  $("bulk-month").addEventListener("input", scheduleBulkPreview);
}

if ($("bulk-month") && !$("bulk-month").value) {
  $("bulk-month").value = bulkFallbackMonthValue();
}

/* Admin — create user */
$("admin-add-submit").addEventListener("click", async () => {
  const msg = $("admin-add-msg");
  msg.textContent = "";
  try {
    const deptId = $("admin-add-dept").value;
    if (!deptId) throw new Error("Select a department.");
    await api("/api/users", {
      method: "POST",
      body: JSON.stringify({
        employee_id: $("admin-add-emp").value.trim(),
        full_name: $("admin-add-name").value.trim(),
        password: $("admin-add-pass").value,
        department_id: deptId,
        role: $("admin-add-role").value,
        gmail: $("admin-add-gmail").value.trim() || null,
      }),
    });
    msg.textContent = "User created. They can log in with their Employee ID and password.";
    $("admin-add-emp").value = "";
    $("admin-add-name").value = "";
    $("admin-add-pass").value = "";
    $("admin-add-gmail").value = "";
    await refreshAdminUsers();
  } catch (e) {
    msg.textContent = e.message;
  }
});

/* Admin — bulk add employees */

// Random temp password: 10 chars, drops 0/O/1/l/I to avoid look-alike mistakes
// when a password is read aloud or copied from a printed list.
function generateTempPassword() {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(10);
  if (window.crypto && window.crypto.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += chars[bytes[i] % chars.length];
  return out;
}

// Name + Employee ID, one row per person. Tolerates a header row, a blank-ID
// row (e.g. the weekday row from a shift-grid paste), and extra trailing
// columns (e.g. someone pastes the whole shift grid here by mistake) — only
// the first two columns are used.
function parseNameIdRows(raw) {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  const rows = [];
  const errs = [];
  lines.forEach((line, i) => {
    const cells = splitRow(line);
    if (cells.length < 2) {
      errs.push(`Row ${i + 1}: need Name and Employee ID (tab- or comma-separated).`);
      return;
    }
    const name = (cells[0] || "").trim();
    const emp = (cells[1] || "").trim();
    if (!emp) return; // blank Employee ID cell — header/weekday row, skip silently
    if (/^(employee|emp|id)\b/i.test(emp)) return; // "Employee ID" header cell itself
    if (!name || /^name$/i.test(name)) {
      if (/^name$/i.test(name)) return; // "Name" header cell
      errs.push(`Row ${i + 1}: missing name for ${emp}.`);
      return;
    }
    rows.push({ full_name: name, employee_id: emp });
  });
  // De-dupe by employee ID, keeping the first occurrence.
  const seen = new Set();
  const deduped = [];
  let dupes = 0;
  rows.forEach((r) => {
    const key = r.employee_id.trim().toUpperCase();
    if (seen.has(key)) {
      dupes++;
      return;
    }
    seen.add(key);
    deduped.push(r);
  });
  return { rows: deduped, errs, dupes };
}

let adminBulkAddPreviewTimer = null;
function scheduleAdminBulkAddPreview() {
  clearTimeout(adminBulkAddPreviewTimer);
  adminBulkAddPreviewTimer = setTimeout(renderAdminBulkAddPreview, 150);
}

function renderAdminBulkAddPreview() {
  const box = $("admin-bulk-add-preview");
  if (!box) return;
  const raw = $("admin-bulk-add-lines").value.trim();
  if (!raw) {
    box.className = "bulk-preview hidden";
    box.innerHTML = "";
    return;
  }
  const { rows, errs, dupes } = parseNameIdRows(raw);
  if (!rows.length) {
    box.className = "bulk-preview bulk-preview--error";
    box.innerHTML = `<strong>Nothing to create yet.</strong> ${
      errs.length
        ? escapeHtml(errs.slice(0, 5).join(" "))
        : "Check the pasted format against the example above."
    }`;
    return;
  }
  let cls = "bulk-preview bulk-preview--ok";
  const parts = [
    `<strong>${rows.length}</strong> employee${rows.length === 1 ? "" : "s"} ready to create.`,
  ];
  if (dupes) {
    cls = "bulk-preview bulk-preview--warn";
    parts.push(`<div><strong>${dupes}</strong> duplicate Employee ID row${dupes === 1 ? "" : "s"} ignored.</div>`);
  }
  if (errs.length) {
    cls = "bulk-preview bulk-preview--warn";
    parts.push(
      `<div><strong>${errs.length}</strong> row${errs.length === 1 ? "" : "s"} skipped:</div>` +
        `<ul>${errs
          .slice(0, 5)
          .map((e) => `<li>${escapeHtml(e)}</li>`)
          .join("")}${errs.length > 5 ? `<li>…and ${errs.length - 5} more</li>` : ""}</ul>`
    );
  }
  box.className = cls;
  box.innerHTML = parts.join("");
}

function renderAdminBulkAddResults(results) {
  const box = $("admin-bulk-add-results");
  if (!box) return;
  const created = results.filter((r) => r.status === "created");
  const rowsHtml = results
    .map(
      (r) =>
        `<tr><td>${escapeHtml(r.employee_id)}</td><td>${escapeHtml(r.full_name)}</td>` +
        `<td>${escapeHtml(r.status === "created" ? "Created" : r.status === "exists" ? "Already existed" : "Error")}</td>` +
        `<td>${r.password ? `<code>${escapeHtml(r.password)}</code>` : "—"}</td>` +
        `<td>${r.error ? escapeHtml(r.error) : ""}</td></tr>`
    )
    .join("");
  box.className = "table-scroll";
  box.innerHTML =
    `<table class="matrix log-table"><thead><tr><th>Employee ID</th><th>Name</th><th>Status</th>` +
    `<th>Temp password</th><th>Detail</th></tr></thead><tbody>${rowsHtml}</tbody></table>` +
    (created.length
      ? `<button type="button" id="admin-bulk-add-copy" class="btn secondary" style="margin-top: 0.5rem">Copy new logins</button>`
      : "");
  const copyBtn = $("admin-bulk-add-copy");
  if (copyBtn) {
    copyBtn.addEventListener("click", async () => {
      const text = created.map((r) => `${r.employee_id}\t${r.full_name}\t${r.password}`).join("\n");
      try {
        await navigator.clipboard.writeText(text);
        copyBtn.textContent = "Copied!";
        setTimeout(() => (copyBtn.textContent = "Copy new logins"), 1500);
      } catch {
        alert(text); // clipboard blocked — fall back to showing it for manual copy
      }
    });
  }
}

if ($("admin-bulk-add-lines")) {
  $("admin-bulk-add-lines").addEventListener("input", scheduleAdminBulkAddPreview);
}

$("admin-bulk-add-submit").addEventListener("click", async () => {
  const msg = $("admin-bulk-add-msg");
  const resultsBox = $("admin-bulk-add-results");
  msg.textContent = "";
  if (resultsBox) {
    resultsBox.className = "table-scroll hidden";
    resultsBox.innerHTML = "";
  }
  const deptId = $("admin-bulk-add-dept").value;
  if (!deptId) {
    msg.textContent = "Select a department.";
    return;
  }
  const role = $("admin-bulk-add-role").value || "employee";
  const raw = $("admin-bulk-add-lines").value.trim();
  if (!raw) {
    msg.textContent = "Paste Name + Employee ID rows first.";
    return;
  }
  const { rows, errs } = parseNameIdRows(raw);
  if (!rows.length) {
    msg.textContent = errs.length ? errs.join(" ") : "Nothing to create — check the pasted format.";
    return;
  }
  if (errs.length) {
    msg.textContent = errs.join(" ");
    return;
  }

  const deptLabel = $("admin-bulk-add-dept").selectedOptions[0]?.textContent || "the selected department";
  const confirmed = window.confirm(
    `Create ${rows.length} ${role} account${rows.length === 1 ? "" : "s"} in ${deptLabel}? ` +
      `Each gets a random temporary password shown in a list afterward.`
  );
  if (!confirmed) {
    msg.textContent = "Cancelled — no accounts were created.";
    return;
  }

  msg.textContent = `Creating 0 / ${rows.length}…`;
  const results = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const password = generateTempPassword();
    try {
      await api("/api/users", {
        method: "POST",
        body: JSON.stringify({
          employee_id: row.employee_id,
          full_name: row.full_name,
          password,
          department_id: deptId,
          role,
        }),
      });
      results.push({ ...row, status: "created", password });
    } catch (e) {
      if (e.message === "Employee ID already exists") {
        results.push({ ...row, status: "exists" });
      } else {
        results.push({ ...row, status: "error", error: e.message });
      }
    }
    msg.textContent = `Creating ${i + 1} / ${rows.length}…`;
  }

  const createdCount = results.filter((r) => r.status === "created").length;
  const existsCount = results.filter((r) => r.status === "exists").length;
  const errorCount = results.filter((r) => r.status === "error").length;
  let summary = `Created ${createdCount} account${createdCount === 1 ? "" : "s"}.`;
  if (existsCount) summary += ` ${existsCount} already existed (skipped).`;
  if (errorCount) summary += ` ${errorCount} failed.`;
  msg.textContent = summary;

  renderAdminBulkAddResults(results);
  if (createdCount) {
    $("admin-bulk-add-lines").value = "";
    renderAdminBulkAddPreview();
  }
  await refreshAdminUsers();
});

/* Admin */
$("create-dept-btn").addEventListener("click", async () => {
  const msg = $("dept-msg");
  const name = $("new-dept-name").value.trim();
  if (!name) return;
  if (msg) msg.textContent = "";
  try {
    await api("/api/departments", { method: "POST", body: JSON.stringify({ name }) });
    $("new-dept-name").value = "";
    if (msg) msg.textContent = "Department created.";
    await loadDepartments();
    await refreshAdminDeptList();
  } catch (e) {
    if (msg) msg.textContent = e.message || String(e);
  }
});

$("tasks-refresh-btn")?.addEventListener("click", () => {
  Promise.allSettled([refreshProjects(true), refreshTasksBoard()]);
});

show($("project-workspace-close"), IS_PROJECT_WORKSPACE);
$("project-workspace-close")?.addEventListener("click", () => {
  window.close();
  setTimeout(() => { window.location.href = "/app"; }, 120);
});

$("projects-refresh-btn")?.addEventListener("click", () => refreshProjects(true));
$("projects-toggle-btn")?.addEventListener("click", () => {
  const button = $("projects-toggle-btn");
  const body = $("project-tracker-body");
  if (!button || !body) return;
  const open = button.getAttribute("aria-expanded") !== "true";
  button.setAttribute("aria-expanded", String(open));
  show(body, open);
  renderProjects();
});

$("project-create-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const message = $("project-form-msg");
  if (message) message.textContent = "Creating…";
  const body = {
    name: $("project-new-name")?.value?.trim() || "",
    summary: $("project-new-summary")?.value?.trim() || "",
    start_date: $("project-new-start")?.value,
    due_date: $("project-new-due")?.value,
    assignee_employee_ids: [...($("project-new-assignees")?.selectedOptions || [])].map((option) => option.value),
    department_id: taskScopeKey(),
  };
  try {
    await api("/api/projects", { method: "POST", body: JSON.stringify(body) });
    form.reset();
    renderPeoplePicker("project");
    if (message) message.textContent = "Project created.";
    await refreshProjects(true);
  } catch (error) {
    if (message) message.textContent = error.message || String(error);
  }
});

$("tasks-kanban-banner-dismiss")?.addEventListener("click", () => {
  setTasksKanbanBanner("", "");
});

$("task-create-btn")?.addEventListener("click", async () => {
  const msg = $("task-form-msg");
  if (msg) msg.textContent = "";
  const title = $("task-new-title")?.value?.trim();
  if (!title) {
    if (msg) msg.textContent = "Enter a title.";
    return;
  }
  const body = {
    title,
    description: $("task-new-desc")?.value || "",
    column: $("task-new-column")?.value || "todo",
    priority: parseInt($("task-new-priority")?.value || "3", 10),
    assignee_employee_ids: [...($("task-new-assignees")?.selectedOptions || [])].map((o) => o.value),
    project_id: $("task-new-project")?.value || null,
    due_date: $("task-new-due")?.value || null,
  };
  if (state.user.role === "admin") {
    body.department_id = $("tasks-admin-dept")?.value;
    if (!body.department_id) {
      if (msg) msg.textContent = "Pick a department for this task.";
      return;
    }
  }
  try {
    const created = await postTaskCreate(body);
    $("task-new-title").value = "";
    $("task-new-desc").value = "";
    [...($("task-new-assignees")?.options || [])].forEach((option) => { option.selected = false; });
    if ($("task-assignee-search")) $("task-assignee-search").value = "";
    renderPeoplePicker("task");
    if (msg) msg.textContent = "Task added.";
    state.tasks = [...state.tasks, created];
    state.taskScope = taskScopeKey();
    renderKanbanFromTasks(state.tasks);
    refreshProjects(true).catch(() => {});
    pollKanbanActivity().catch(() => {});
    refreshTodayHome().catch(() => {});
    closeTaskCreateOverlay();
  } catch (e) {
    if (msg) msg.textContent = e.message || String(e);
  }
});

$("task-create-close")?.addEventListener("click", closeTaskCreateOverlay);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeTaskCreateOverlay();
});

$("infovalley-refresh")?.addEventListener("click", () => {
  refreshInfoValleyBoard().catch((e) => alert(e.message || String(e)));
});
$("infovally-refresh")?.addEventListener("click", () => {
  refreshInfoValleyBoard().catch((e) => alert(e.message || String(e)));
});

async function submitInfoValleyActivity() {
  const msg = $("infovalley-msg") || $("infovally-msg");
  if (msg) msg.textContent = "";
  const titleEl = $("infovalley-activity-title") || $("infovalley-title") || $("infovally-title");
  const detailsEl = $("infovalley-details") || $("infovally-details");
  const dateEl = $("infovalley-date") || $("infovally-date");
  const imageEl = $("infovalley-image");
  const title = titleEl?.value?.trim() || "";
  const details = detailsEl?.value?.trim() || "";
  const activityDate = dateEl?.value || "";
  if (!activityDate || !title || !details) {
    if (msg) msg.textContent = "Fill date, title, and details.";
    return;
  }
  const body = { activity_date: activityDate, title, details };
  const deptIdForScope = state.user?.role === "admin" ? infovalleyScopeDeptId() : null;
  if (state.user?.role === "admin") {
    body.department_id = deptIdForScope;
    if (!body.department_id) {
      if (msg) msg.textContent = "Pick a department first.";
      return;
    }
  }
  try {
    const selectedImage = imageEl?.files?.[0];
    if (selectedImage) {
      const uploaded = await uploadInfoValleyImage(selectedImage, deptIdForScope);
      body.image_url = uploaded.url;
      body.image_original_name = uploaded.original_name;
      body.image_stored_name = uploaded.stored_name;
    }
    await postActivityCreate(body);
    if (titleEl) titleEl.value = "";
    if (detailsEl) detailsEl.value = "";
    if (imageEl) imageEl.value = "";
    if (msg) msg.textContent = "Activity posted.";
    await refreshInfoValleyBoard();
  } catch (e) {
    if (msg) msg.textContent = e.message || String(e);
  }
}

async function handleInfoValleyCommentClick(ev) {
  const btn = ev.target.closest("[data-infovalley-comment-btn]");
  if (!btn) return;
  const id = btn.getAttribute("data-infovalley-comment-btn");
  const input = document.querySelector(`[data-infovalley-comment-input="${id}"]`);
  const comment = input?.value?.trim() || "";
  if (!comment) return;
  try {
    await api(`/api/activities/${id}/comments`, {
      method: "POST",
      body: JSON.stringify({ comment }),
    });
    input.value = "";
    await refreshInfoValleyBoard();
  } catch (e) {
    alert(e.message || String(e));
  }
}

$("infovalley-submit")?.addEventListener("click", submitInfoValleyActivity);
$("infovally-submit")?.addEventListener("click", submitInfoValleyActivity);
$("infovalley-table")?.addEventListener("click", handleInfoValleyCommentClick);
$("infovally-table")?.addEventListener("click", handleInfoValleyCommentClick);
$("manpower-summary")?.addEventListener("click", handleManpowerSummaryClick);

$("export-btn")?.addEventListener("click", async () => {
  const button = $("export-btn");
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Preparing report…";
  try {
    const data = await api("/api/admin/export");
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `rotashift-report-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    alert(`Report could not be downloaded: ${error.message || error}`);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
});

$("admin-records-refresh")?.addEventListener("click", () => refreshAdminRequestLog());

document.querySelectorAll("#employee-tools .emp-apply-btn").forEach((btn) => {
  btn.addEventListener("click", () => setEmployeeApplyPanel(btn.dataset.apply));
});
["emp-go-leave", "emp-go-shift-change", "emp-go-compoff", "emp-go-status"].forEach((id) => {
  $(id)?.addEventListener("click", () => openEmployeeApply($(id).dataset.apply));
});
$("emp-co-chip")?.addEventListener("click", () => {
  setEmpMoreMenuOpen(false);
  setEmployeeApplyPanel(null);
  activateDashTab("employee", "schedule");
  requestAnimationFrame(() => {
    $("emp-co-own")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
});
$("emp-more-btn")?.addEventListener("click", (event) => {
  event.stopPropagation();
  const menu = $("emp-more-menu");
  setEmpMoreMenuOpen(Boolean(menu?.classList.contains("hidden")));
});
document.querySelectorAll("#emp-more-menu [data-emp-menu]").forEach((btn) => {
  btn.addEventListener("click", () => handleEmpMenuAction(btn.dataset.empMenu));
});
$("emp-apply-close")?.addEventListener("click", () => {
  setEmployeeApplyPanel(null);
  updateEmpActionBar("schedule");
});
document.addEventListener("click", (event) => {
  const bar = $("emp-action-bar");
  if (bar && !bar.contains(event.target)) setEmpMoreMenuOpen(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    setEmpMoreMenuOpen(false);
    if (state.user?.role === "employee") {
      setEmployeeApplyPanel(null);
      updateEmpActionBar(document.querySelector('.dash-pane[data-dash="employee"].active')?.dataset.tab || "schedule");
    }
  }
});

initMatrixTableCellEditor();

function setPasswordModalOpen(open) {
  show($("password-modal"), open);
  if (!open) {
    ["password-current", "password-new", "password-confirm"].forEach((id) => {
      if ($(id)) $(id).value = "";
    });
    if ($("password-message")) $("password-message").textContent = "";
  } else {
    setTimeout(() => $("password-current")?.focus(), 50);
  }
}

function renderTaskAssigneeOptions(users) {
  [$("task-new-assignees"), $("project-new-assignees")].filter(Boolean).forEach((sel) => {
    const selected = new Set([...sel.selectedOptions].map((option) => option.value));
    sel.innerHTML = "";
    (users || []).forEach((user) => {
      const option = document.createElement("option");
      option.value = user.employee_id;
      option.textContent = `${user.full_name} (${user.employee_id})`;
      option.selected = selected.has(user.employee_id);
      sel.appendChild(option);
    });
  });
  renderPeoplePicker("task");
  renderPeoplePicker("project");
}

const PEOPLE_PICKERS = {
  task: {
    search: "task-assignee-search",
    results: "task-assignee-results",
    selected: "task-assignee-selected",
    source: "task-new-assignees",
  },
  project: {
    search: "project-assignee-search",
    results: "project-assignee-results",
    selected: "project-assignee-selected",
    source: "project-new-assignees",
  },
};

function renderPeoplePicker(kind) {
  const config = PEOPLE_PICKERS[kind];
  if (!config) return;
  const search = $(config.search);
  const results = $(config.results);
  const selectedRoot = $(config.selected);
  const source = $(config.source);
  if (!search || !results || !selectedRoot || !source) return;
  const options = [...source.options];
  const selected = options.filter((option) => option.selected);
  selectedRoot.innerHTML = selected.length
    ? selected.map((option) => `<button type="button" class="people-chip" data-picker-remove="${escapeHtml(option.value)}" data-picker-kind="${kind}" aria-label="Remove ${escapeHtml(option.textContent)}"><span>${escapeHtml(option.textContent)}</span><b aria-hidden="true">×</b></button>`).join("")
    : '<span class="hint">No people selected yet.</span>';

  const query = search.value.trim().toLowerCase();
  if (query.length < 3) {
    results.innerHTML = query.length ? '<span class="hint">Type 3 letters to search.</span>' : "";
    show(results, Boolean(query.length));
    return;
  }
  const matches = options.filter((option) => !option.selected && option.textContent.toLowerCase().includes(query)).slice(0, 8);
  results.innerHTML = matches.length
    ? matches.map((option) => `<button type="button" data-picker-add="${escapeHtml(option.value)}" data-picker-kind="${kind}"><strong>${escapeHtml(option.textContent.replace(/\s*\([^)]*\)\s*$/, ""))}</strong><span>${escapeHtml(option.value)}</span></button>`).join("")
    : '<span class="hint">No matching person in this department.</span>';
  show(results, true);
}

Object.entries(PEOPLE_PICKERS).forEach(([kind, config]) => {
  $(config.search)?.addEventListener("input", () => renderPeoplePicker(kind));
  $(config.results)?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-picker-add]");
    if (!button) return;
    const source = $(config.source);
    const option = [...source.options].find((item) => item.value === button.dataset.pickerAdd);
    if (option) option.selected = true;
    $(config.search).value = "";
    renderPeoplePicker(kind);
  });
  $(config.selected)?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-picker-remove]");
    if (!button) return;
    const source = $(config.source);
    const option = [...source.options].find((item) => item.value === button.dataset.pickerRemove);
    if (option) option.selected = false;
    renderPeoplePicker(kind);
  });
});

async function changeOwnPassword() {
  const currentPassword = $("password-current")?.value || "";
  const newPassword = $("password-new")?.value || "";
  const confirmPassword = $("password-confirm")?.value || "";
  const message = $("password-message");
  if (message) message.textContent = "";
  if (newPassword.length < 8) {
    if (message) message.textContent = "New password must contain at least 8 characters.";
    return;
  }
  if (newPassword !== confirmPassword) {
    if (message) message.textContent = "The new passwords do not match.";
    return;
  }
  const save = $("password-save");
  if (save) save.disabled = true;
  try {
    const result = await api("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
    if (message) message.textContent = result.message || "Password changed successfully.";
    setTimeout(() => setPasswordModalOpen(false), 900);
  } catch (error) {
    if (message) message.textContent = error.message || "Password could not be changed.";
  } finally {
    if (save) save.disabled = false;
  }
}

$("change-password-btn")?.addEventListener("click", () => setPasswordModalOpen(true));
$("password-close")?.addEventListener("click", () => setPasswordModalOpen(false));
$("password-cancel")?.addEventListener("click", () => setPasswordModalOpen(false));
$("password-save")?.addEventListener("click", changeOwnPassword);

function setMeetModalOpen(open) {
  show($("meet-modal"), open);
  if (!open) return;
  $("meet-my-gmail").value = state.user?.gmail || "";
  $("meet-message").textContent = "";
  refreshGoogleStatus();
  refreshMeetDirectory();
}

async function copyText(value) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const area = document.createElement("textarea");
  area.value = value;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  document.execCommand("copy");
  area.remove();
}

async function startMeetWith(person) {
  const msg = $("meet-message");
  if (!state.googleConnected) {
    msg.textContent = "Connect your Google account first, then press Call again.";
    await connectGoogle();
    return;
  }
  try {
    msg.textContent = `Creating a Meet and emailing ${person.gmail}…`;
    const data = await api("/api/google/meet-invite", {
      method: "POST",
      body: JSON.stringify({ target_user_id: person.id }),
    });
    msg.textContent = `Invitation emailed automatically to ${data.recipient}. Opening Meet…`;
    window.open(data.meet_url, "_blank", "noopener,noreferrer");
  } catch (e) {
    msg.textContent = e.message;
    if (e.status === 409) state.googleConnected = false;
  }
}

async function refreshGoogleStatus() {
  const label = $("meet-google-status");
  const button = $("meet-google-connect");
  try {
    const data = await api("/api/google/status");
    state.googleConnected = Boolean(data.connected);
    label.textContent = data.connected
      ? `Connected as ${data.email || "Google user"}`
      : data.configured
        ? "Connect once to send Meet invitations automatically."
        : "Google calling is not configured on this server.";
    button.textContent = data.connected ? "Reconnect Google" : "Connect Google";
    button.disabled = !data.configured;
  } catch (e) {
    label.textContent = e.message;
  }
}

async function connectGoogle() {
  const data = await api("/api/google/connect", { method: "POST" });
  window.location.assign(data.authorization_url);
}

function emailMeetInvite(person) {
  const subject = encodeURIComponent("Google Meet call invitation");
  const body = encodeURIComponent(
    `Hi ${person.full_name},\n\nI'd like to speak with you on Google Meet. I'll send the meeting link as soon as the room opens.\n\nThanks`,
  );
  window.open(
    `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(person.gmail)}&su=${subject}&body=${body}`,
    "_blank",
    "noopener,noreferrer",
  );
}

async function refreshMeetDirectory() {
  const root = $("meet-directory");
  const picker = $("meet-person-select");
  const callSelected = $("meet-start-selected");
  if (!root) return;
  root.innerHTML = loadingSpinnerHTML("Loading Gmail contacts…");
  if (picker) picker.innerHTML = '<option value="">Select a team member…</option>';
  if (callSelected) callSelected.disabled = true;
  try {
    const data = await api("/api/users/meet-directory");
    const people = (data.users || []).filter((person) => !person.is_me);
    state.meetPeople = people;
    root.innerHTML = "";
    if (!people.length) {
      root.innerHTML = '<p class="hint">No colleagues have added a Gmail address yet.</p>';
      return;
    }
    people.forEach((person) => {
      if (picker) {
        const option = document.createElement("option");
        option.value = person.id;
        option.textContent = `${person.full_name} (${person.employee_id}) — ${person.gmail}`;
        picker.appendChild(option);
      }
      const row = document.createElement("div");
      row.className = "meet-person";
      row.innerHTML = `<div class="meet-person-info"><strong>${escapeHtml(person.full_name)}</strong><span class="hint">${escapeHtml(person.employee_id)} · ${escapeHtml(person.gmail)}</span></div>`;
      const actions = document.createElement("div");
      actions.className = "meet-person-actions";
      const call = document.createElement("button");
      call.type = "button";
      call.className = "btn";
      call.textContent = "Start Meet";
      call.addEventListener("click", () => startMeetWith(person));
      const email = document.createElement("button");
      email.type = "button";
      email.className = "btn secondary";
      email.textContent = "Email invite";
      email.addEventListener("click", () => emailMeetInvite(person));
      actions.append(call, email);
      row.appendChild(actions);
      root.appendChild(row);
    });
  } catch (e) {
    root.innerHTML = `<p class="error">${escapeHtml(e.message)}</p>`;
  }
}

async function saveMyGmail() {
  const msg = $("meet-message");
  try {
    const gmail = $("meet-my-gmail").value.trim() || null;
    const data = await api("/api/users/me/gmail", {
      method: "PATCH",
      body: JSON.stringify({ gmail }),
    });
    state.user.gmail = data.gmail;
    msg.textContent = data.gmail ? "Gmail address saved." : "Gmail address removed.";
    await refreshMeetDirectory();
  } catch (e) {
    msg.textContent = e.message;
  }
}

$("meet-call-btn")?.addEventListener("click", () => setMeetModalOpen(true));
$("meet-close")?.addEventListener("click", () => setMeetModalOpen(false));
$("meet-refresh")?.addEventListener("click", refreshMeetDirectory);
$("meet-save-gmail")?.addEventListener("click", saveMyGmail);
$("meet-google-connect")?.addEventListener("click", () => connectGoogle().catch((e) => {
  $("meet-message").textContent = e.message;
}));
$("meet-person-select")?.addEventListener("change", () => {
  $("meet-start-selected").disabled = !$("meet-person-select").value;
});
$("meet-start-selected")?.addEventListener("click", () => {
  const person = (state.meetPeople || []).find((item) => item.id === $("meet-person-select").value);
  if (person) startMeetWith(person);
});
$("meet-modal")?.addEventListener("click", (event) => {
  if (event.target === $("meet-modal")) setMeetModalOpen(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("meet-modal")?.classList.contains("hidden")) setMeetModalOpen(false);
});

async function checkIncomingCall() {
  if (!state.user || state.incomingCallId) return;
  try {
    const data = await api("/api/google/incoming-call");
    const call = data.call;
    if (!call) return;
    state.incomingCallId = call.id;
    $("incoming-call-from").textContent = `${call.caller_name} (${call.caller_employee_id}) is calling you.`;
    show($("incoming-call-modal"), true);
  } catch (e) {
    console.error("Incoming call check failed:", e);
  }
}

function startIncomingCallPolling() {
  if (state.incomingCallPoll) clearInterval(state.incomingCallPoll);
  checkIncomingCall();
  state.incomingCallPoll = setInterval(() => {
    if (!document.hidden) checkIncomingCall();
  }, 12000);
}

async function answerIncomingCall(decision) {
  const callId = state.incomingCallId;
  if (!callId) return;
  try {
    const data = await api(`/api/google/incoming-call/${encodeURIComponent(callId)}`, {
      method: "PATCH",
      body: JSON.stringify({ decision }),
    });
    show($("incoming-call-modal"), false);
    state.incomingCallId = null;
    if (decision === "accepted" && data.meet_url) {
      window.open(data.meet_url, "_blank", "noopener,noreferrer");
    }
  } catch (e) {
    $("incoming-call-from").textContent = e.message;
  }
}

$("incoming-call-accept")?.addEventListener("click", () => answerIncomingCall("accepted"));
$("incoming-call-decline")?.addEventListener("click", () => answerIncomingCall("declined"));
$("password-modal")?.addEventListener("click", (event) => {
  if (event.target === $("password-modal")) setPasswordModalOpen(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("password-modal")?.classList.contains("hidden")) setPasswordModalOpen(false);
});

function assistantDepartmentId() {
  if (state.user?.role !== "admin") return null;
  return $("cal-dept")?.value || $("table-dept")?.value || $("tasks-admin-dept")?.value || state.departments[0]?.id || null;
}

function setAssistantOpen(open) {
  show($("assistant-drawer"), open);
  $("assistant-fab")?.setAttribute("aria-expanded", String(open));
  document.body.classList.toggle("assistant-open", open);
  if (open) setTimeout(() => $("assistant-input")?.focus(), 80);
}

function appendAssistantMessage(kind, message, items = []) {
  const root = $("assistant-messages");
  if (!root) return null;
  const row = document.createElement("div");
  row.className = `assistant-message assistant-message-${kind}`;
  const avatar = kind === "bot" ? '<div class="assistant-avatar" aria-hidden="true">R</div>' : "";
  const cards = items.length
    ? `<div class="assistant-result-list">${items.map((item) => `<div class="assistant-result"><strong>${escapeHtml(item.title || "")}</strong><span>${escapeHtml(item.detail || "")}</span>${item.meta ? `<small>${escapeHtml(item.meta)}</small>` : ""}</div>`).join("")}</div>`
    : "";
  const body = kind === "bot" ? formatAssistantMarkdown(message) : escapeHtml(message);
  row.innerHTML = `${avatar}<div class="assistant-bubble">${body}${cards}</div>`;
  root.appendChild(row);
  root.scrollTop = root.scrollHeight;
  return row;
}

function renderAssistantSuggestions(suggestions = []) {
  const root = $("assistant-suggestions");
  if (!root) return;
  root.innerHTML = suggestions.slice(0, 3).map((prompt) => `<button type="button" data-assistant-prompt="${escapeHtml(prompt)}">${escapeHtml(prompt)}</button>`).join("");
}

async function askRotaAssistant(message) {
  const clean = message.trim();
  if (!clean) return;
  appendAssistantMessage("user", clean);
  $("assistant-input").value = "";
  const send = $("assistant-send");
  if (send) send.disabled = true;
  const loading = appendAssistantMessage("bot", "Checking live RotaShift data…");
  try {
    const payload = { message: clean };
    const departmentId = assistantDepartmentId();
    if (departmentId) payload.department_id = departmentId;
    const data = await api("/api/assistant/query", { method: "POST", body: JSON.stringify(payload) });
    loading?.remove();
    appendAssistantMessage("bot", data.answer || "I could not find an answer.", data.items || []);
    renderAssistantSuggestions(data.suggestions || []);
  } catch (error) {
    loading?.remove();
    appendAssistantMessage("bot", error.message || "I could not complete that request.");
  } finally {
    if (send) send.disabled = false;
    $("assistant-input")?.focus();
  }
}

// Store a relative position per user on this device so rotation keeps the button reachable.
function assistantPositionKey() {
  return `rs_assistant_position_${state.user?.employee_id || "default"}`;
}

function assistantPositionBounds() {
  const button = $("assistant-fab");
  const viewport = window.visualViewport;
  const left = (viewport?.offsetLeft || 0) + 12;
  const top = (viewport?.offsetTop || 0) + 12;
  return {
    left, top,
    right: Math.max(left, left + (viewport?.width || window.innerWidth) - 24 - button.offsetWidth),
    bottom: Math.max(top, top + (viewport?.height || window.innerHeight) - 24 - button.offsetHeight),
  };
}

function placeAssistantButton(x, y) {
  const button = $("assistant-fab");
  const bounds = assistantPositionBounds();
  const left = Math.min(bounds.right, Math.max(bounds.left, x));
  const top = Math.min(bounds.bottom, Math.max(bounds.top, y));
  Object.assign(button.style, { left: `${left}px`, top: `${top}px`, right: "auto", bottom: "auto" });
  return {
    x: (left - bounds.left) / (bounds.right - bounds.left || 1),
    y: (top - bounds.top) / (bounds.bottom - bounds.top || 1),
  };
}

function restoreAssistantPosition() {
  const button = $("assistant-fab");
  if (!button || button.classList.contains("hidden")) return;
  let saved;
  try { saved = JSON.parse(localStorage.getItem(assistantPositionKey())); } catch { /* Storage may be unavailable. */ }
  if (!saved || !Number.isFinite(saved.x) || !Number.isFinite(saved.y)) {
    for (const name of ["left", "top", "right", "bottom"]) button.style.removeProperty(name);
    return;
  }
  const bounds = assistantPositionBounds();
  placeAssistantButton(bounds.left + saved.x * (bounds.right - bounds.left), bounds.top + saved.y * (bounds.bottom - bounds.top));
}

function saveAssistantPosition(position) {
  try { localStorage.setItem(assistantPositionKey(), JSON.stringify(position)); } catch { /* Dragging still works without persistence. */ }
}

(() => {
  const button = $("assistant-fab");
  if (!button) return;
  let drag = null;
  let suppressClickUntil = 0;
  button.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    const rect = button.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moved: false };
    button.setPointerCapture(event.pointerId);
  });
  button.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    button.classList.add("is-dragging");
    drag.position = placeAssistantButton(drag.left + dx, drag.top + dy);
  });
  const finishDrag = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    if (drag.moved) {
      suppressClickUntil = performance.now() + 500;
      saveAssistantPosition(drag.position);
    }
    drag = null;
    button.classList.remove("is-dragging");
    if (button.hasPointerCapture(event.pointerId)) button.releasePointerCapture(event.pointerId);
  };
  button.addEventListener("pointerup", finishDrag);
  button.addEventListener("pointercancel", finishDrag);
  button.addEventListener("lostpointercapture", finishDrag);
  button.addEventListener("click", (event) => {
    if (event.detail !== 0 && performance.now() < suppressClickUntil) return;
    setAssistantOpen($("assistant-drawer")?.classList.contains("hidden"));
  });
  button.addEventListener("keydown", (event) => {
    if (event.key === "Home") {
      event.preventDefault();
      try { localStorage.removeItem(assistantPositionKey()); } catch { /* Optional preference. */ }
      restoreAssistantPosition();
      return;
    }
    const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (!directions[event.key]) return;
    event.preventDefault();
    const [dx, dy] = directions[event.key];
    const rect = button.getBoundingClientRect();
    const step = event.shiftKey ? 48 : 16;
    saveAssistantPosition(placeAssistantButton(rect.left + dx * step, rect.top + dy * step));
  });
  window.addEventListener("resize", restoreAssistantPosition);
  window.visualViewport?.addEventListener("resize", restoreAssistantPosition);
})();
$("assistant-close")?.addEventListener("click", () => setAssistantOpen(false));
$("assistant-form")?.addEventListener("submit", (event) => {
  event.preventDefault();
  askRotaAssistant($("assistant-input")?.value || "");
});
$("assistant-input")?.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    $("assistant-form")?.requestSubmit();
  }
});
$("assistant-suggestions")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-assistant-prompt]");
  if (button) askRotaAssistant(button.dataset.assistantPrompt || "");
});

/* ---------- Monthly auto-roster, staff categories, holidays, week-off moves ---------- */

const ROSTER_CATEGORY_LABELS = {
  M: "Manager",
  S: "Supervisor",
  I: "Incharge",
  G: "Girl",
  20: "Facility-20",
  W: "Worker",
};

function shiftChangeDetail(r) {
  if (r.kind === "wo_move") {
    return `Work ${r.to_shift} on week off ${r.date} · week off moves to ${r.new_off_date} (was ${r.new_off_from_shift || "duty"})`;
  }
  return `${r.date}: ${r.from_shift} → ${r.to_shift}`;
}

function syncWoMoveFields() {
  const on = $("roster-request-to")?.value === "__wo_move";
  show($("roster-wo-move"), on);
}

function buildRosterCategoryCell(u) {
  const td = document.createElement("td");
  td.className = "admin-user-cat-cell";
  const sel = document.createElement("select");
  sel.setAttribute("aria-label", `Roster category for ${u.full_name}`);
  [["", "— not set —"], ...Object.entries(ROSTER_CATEGORY_LABELS).map(([k, v]) => [k, `${k} · ${v}`])].forEach(([val, label]) => {
    const o = document.createElement("option");
    o.value = val;
    o.textContent = label;
    if ((u.roster_category || "") === val) o.selected = true;
    sel.appendChild(o);
  });
  const flagWrap = document.createElement("label");
  flagWrap.className = "admin-cat-flag";
  const flag = document.createElement("input");
  flag.type = "checkbox";
  flag.checked = Boolean(u.roster_fixed_g_non_batch);
  flagWrap.appendChild(flag);
  flagWrap.appendChild(document.createTextNode(" G in Non-Batch"));
  flagWrap.title = "Keep this Worker on fixed G (WO Sunday) in Non-Batch months";
  const status = document.createElement("span");
  status.className = "hint admin-cat-status";
  const save = async () => {
    status.textContent = "Saving…";
    try {
      await api(`/api/users/${u.id}/roster-profile`, {
        method: "PATCH",
        body: JSON.stringify({ roster_category: sel.value, roster_fixed_g_non_batch: flag.checked }),
      });
      status.textContent = "Saved";
      refreshAutoRosterStatus().catch(() => {});
    } catch (e) {
      status.textContent = e.message || String(e);
    }
  };
  sel.addEventListener("change", save);
  flag.addEventListener("change", save);
  td.appendChild(sel);
  td.appendChild(flagWrap);
  td.appendChild(status);
  return td;
}

function autoRosterDeptId() {
  return $("table-dept")?.value || state.departments?.[0]?.id || "";
}

function selectedAutoRosterMode() {
  return document.querySelector(".autoroster-mode.is-selected")?.dataset.arMode || "";
}

function setAutoRosterMode(mode) {
  document.querySelectorAll(".autoroster-mode").forEach((b) => {
    const on = b.dataset.arMode === mode;
    b.classList.toggle("is-selected", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
  });
}

function initAutoRoster() {
  const card = $("autoroster-card");
  const isAdmin = state.user?.role === "admin";
  show(card, isAdmin);
  if (!isAdmin || !card) return;
  const monthInput = $("ar-month");
  if (monthInput && !monthInput.value) monthInput.value = isoLocalDate().slice(0, 7);
  if (card.dataset.bound !== "1") {
    card.dataset.bound = "1";
    document.querySelectorAll(".autoroster-mode").forEach((b) =>
      b.addEventListener("click", () => setAutoRosterMode(b.dataset.arMode)),
    );
    monthInput?.addEventListener("change", () => refreshAutoRosterStatus().catch(() => {}));
    $("ar-preview")?.addEventListener("click", () => runAutoRoster(true));
    $("ar-apply")?.addEventListener("click", () => runAutoRoster(false));
    $("ar-cat-save")?.addEventListener("click", () => saveBulkCategories());
    $("hol-add")?.addEventListener("click", () => addHoliday());
    $("ar-holidays-panel")?.addEventListener("toggle", (ev) => {
      if (ev.target.open) refreshHolidayList().catch(() => {});
    });
  }
  refreshAutoRosterStatus().catch(() => {});
}

async function refreshAutoRosterStatus() {
  if (state.user?.role !== "admin") return;
  const dept = autoRosterDeptId();
  const month = $("ar-month")?.value;
  const status = $("ar-status");
  const deptName = (state.departments || []).find((d) => d.id === dept)?.name || "—";
  if ($("ar-dept-name")) $("ar-dept-name").textContent = deptName;
  if (!dept || !month || !status) return;
  status.textContent = "Checking…";
  const data = await api(`/api/roster/month?department_id=${encodeURIComponent(dept)}&month=${encodeURIComponent(month)}`);
  const s = data.setting;
  if (s) {
    status.className = "autoroster-status is-set";
    status.textContent = `${month}: ${s.mode_label} · generated ${fmtShortDateTime(s.generated_at)}`;
    setAutoRosterMode(s.mode);
  } else {
    status.className = "autoroster-status is-unset";
    status.textContent = `${month}: no mode chosen yet — pick Batch or Non-Batch`;
  }
  const missing = $("ar-cat-missing");
  if (missing) {
    missing.textContent = data.people_without_category ? `${data.people_without_category} not set` : "";
    show(missing, Boolean(data.people_without_category));
  }
}

async function runAutoRoster(dryRun) {
  const msg = $("ar-msg");
  const dept = autoRosterDeptId();
  const month = $("ar-month")?.value;
  const mode = selectedAutoRosterMode();
  if (!dept || !month) {
    if (msg) msg.textContent = "Choose a month and a department first.";
    return;
  }
  if (!mode) {
    if (msg) msg.textContent = "Pick Batch or Non-Batch first.";
    return;
  }
  const label = mode === "BATCH" ? "Batch" : "Non-Batch";
  if (!dryRun) {
    const ok = confirm(
      `Generate the ${month} roster for this department in ${label} mode?\n\nExisting A/B/C/G/WO cells in ${month} are replaced. Leave, comp-off and approved swaps are kept.`,
    );
    if (!ok) return;
  }
  if (msg) msg.textContent = dryRun ? "Building preview…" : "Generating and saving…";
  try {
    const data = await api("/api/roster/month/generate", {
      method: "POST",
      body: JSON.stringify({
        department_id: dept,
        month,
        mode,
        dry_run: dryRun,
      }),
    });
    renderAutoRosterResult(data);
    if (msg) {
      msg.textContent = dryRun
        ? `Preview of ${month} in ${label} mode — nothing saved yet.`
        : `Saved ${data.written} roster cells for ${month} (${label}).`;
    }
    if (!dryRun) {
      const [y, m] = month.split("-").map(Number);
      const last = new Date(y, m, 0).getDate();
      if ($("table-start")) $("table-start").value = `${month}-01`;
      if ($("table-end")) $("table-end").value = `${month}-${String(last).padStart(2, "0")}`;
      await refreshTable().catch(() => {});
      state.calendar?.refetchEvents();
      await refreshAutoRosterStatus().catch(() => {});
    }
  } catch (e) {
    if (msg) msg.textContent = e.message || String(e);
  }
}

function renderAutoRosterResult(data) {
  const root = $("ar-result");
  if (!root) return;
  const warnings = (data.warnings || [])
    .map((w) => `<li>${escapeHtml(w)}</li>`)
    .join("");
  const targets = data.targets || {};
  const codes = ["A", "B", "C", "G", "WO"];
  const dailyRows = codes
    .map((code) => {
      const t = targets[code];
      const cells = (data.daily || [])
        .map((d) => {
          const n = d[code] || 0;
          const low = t && n < t[0];
          return `<td class="${low ? "ar-low" : ""}">${n}</td>`;
        })
        .join("");
      const tLabel = t ? (t[0] === t[1] ? `${t[0]}` : `${t[0]}–${t[1]}`) : "";
      return `<tr><th scope="row" class="sticky">${code}${tLabel ? ` <span class="hint">target ${tLabel}</span>` : ""}</th>${cells}</tr>`;
    })
    .join("");
  const head = (data.dates || [])
    .map((d) => `<th scope="col"><span class="matrix-th-date">${escapeHtml(d.slice(8))}</span><span class="matrix-th-dow">${escapeHtml(formatMatrixWeekdayShort(d))}</span></th>`)
    .join("");
  const cycleLabel = {
    "fixed-g": "Fixed G",
    "batch-supervisor-7": "7-day A/B",
    "batch-rotator-11": "11-day A/B/C",
    "nonbatch-rotator-17": "17-day B/G/A/C",
  };
  const roleLabel = (r) => (r.role === "skipped" ? "No category" : cycleLabel[r.cycle] || r.role) + (r.phase != null ? ` · phase ${r.phase}` : "");
  const people = (data.rows || [])
    .map((r) => {
      const cells = r.cells.length
        ? r.cells
            .map((c, i) => {
              const kept = (r.kept || []).includes(i);
              return `<td class="cell-${escapeHtml((c || "").toLowerCase())}${kept ? " ar-kept" : ""}" title="${kept ? "kept (leave / comp-off / approved change)" : ""}">${escapeHtml(c || "")}</td>`;
            })
            .join("")
        : `<td colspan="${(data.dates || []).length}" class="hint">Not changed — set a category to include</td>`;
      const cat = r.category ? `${r.category}` : "—";
      return `<tr><th scope="row" class="sticky"><strong>${escapeHtml(r.full_name)}</strong> <span class="hint">${escapeHtml(r.employee_id)} · ${escapeHtml(cat)} · ${escapeHtml(roleLabel(r))}</span>${(r.notes || []).length ? `<br/><span class="hint ar-note">${escapeHtml(r.notes.join("; "))}</span>` : ""}</th>${cells}</tr>`;
    })
    .join("");
  root.innerHTML = `
    ${warnings ? `<div class="ar-warnings"><strong>Check before saving</strong><ul>${warnings}</ul></div>` : `<p class="hint">All rules and daily targets met.</p>`}
    <h3 class="ar-sub">Daily head-count</h3>
    <div class="table-scroll ar-scroll"><table class="matrix ar-table"><thead><tr><th class="sticky">Shift</th>${head}</tr></thead><tbody>${dailyRows}</tbody></table></div>
    <h3 class="ar-sub">${data.dry_run ? "Preview" : "Saved roster"} · ${escapeHtml(data.mode_label || "")}</h3>
    <div class="table-scroll ar-scroll"><table class="matrix ar-table"><thead><tr><th class="sticky">Staff</th>${head}</tr></thead><tbody>${people}</tbody></table></div>`;
}

function parseCategoryLines(text) {
  const items = [];
  const bad = [];
  String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .forEach((line) => {
      const parts = line.split(/[\t,;]+|\s{2,}|\s+/).filter(Boolean);
      const catIdx = parts.findIndex((p, i) => i > 0 && /^(M|S|I|G|20|W)$/i.test(p));
      const emp = parts.find((p) => /\d{4,}/.test(p) || /^[A-Z]{1,4}\d{2,}$/i.test(p));
      if (!emp || catIdx < 0) {
        bad.push(line);
        return;
      }
      const rest = parts.slice(catIdx + 1).map((p) => p.toUpperCase());
      items.push({
        employee_id: emp,
        roster_category: parts[catIdx].toUpperCase(),
        roster_fixed_g_non_batch: rest.includes("G") || rest.includes("YES") || rest.includes("Y"),
      });
    });
  return { items, bad };
}

async function saveBulkCategories() {
  const msg = $("ar-cat-msg");
  const { items, bad } = parseCategoryLines($("ar-cat-lines")?.value);
  if (!items.length) {
    if (msg) msg.textContent = "Paste rows like: 80400114  W";
    return;
  }
  if (msg) msg.textContent = "Saving…";
  try {
    const res = await api("/api/users/roster-categories", { method: "POST", body: JSON.stringify({ items }) });
    const parts = [`Saved ${res.updated} categories.`];
    if (res.missing?.length) parts.push(`Not found: ${res.missing.join(", ")}.`);
    if (bad.length) parts.push(`Could not read ${bad.length} line(s): ${bad.slice(0, 3).join(" | ")}`);
    if (msg) msg.textContent = parts.join(" ");
    refreshAutoRosterStatus().catch(() => {});
    refreshAdminUsers().catch(() => {});
  } catch (e) {
    if (msg) msg.textContent = e.message || String(e);
  }
}

async function refreshHolidayList() {
  const root = $("hol-list");
  if (!root) return;
  root.innerHTML = loadingSpinnerHTML("Loading holidays…");
  const data = await api("/api/holidays");
  const items = (data.holidays || []).slice().sort((a, b) => (a.date || `9999-${a.month_day}`).localeCompare(b.date || `9999-${b.month_day}`));
  if (!items.length) {
    root.innerHTML = '<p class="hint">No holidays yet.</p>';
    return;
  }
  root.innerHTML = "";
  items.forEach((h) => {
    const row = document.createElement("div");
    row.className = "hol-item";
    const when = h.recurring ? `Every year · ${h.month_day}` : h.date;
    row.innerHTML = `<span><strong>${escapeHtml(h.name)}</strong> <span class="hint">${escapeHtml(when || "")}</span></span>`;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn secondary";
    del.textContent = "Remove";
    del.addEventListener("click", async () => {
      if (!confirm(`Remove ${h.name} from the roster?`)) return;
      await api(`/api/holidays/${h.id}`, { method: "DELETE" });
      await refreshHolidayList();
      refreshTable().catch(() => {});
      state.calendar?.refetchEvents();
    });
    row.appendChild(del);
    root.appendChild(row);
  });
}

async function addHoliday() {
  const msg = $("hol-msg");
  const date = $("hol-date")?.value;
  const name = ($("hol-name")?.value || "").trim();
  if (!date || !name) {
    if (msg) msg.textContent = "Enter a date and a name.";
    return;
  }
  try {
    await api("/api/holidays", {
      method: "POST",
      body: JSON.stringify({ date, name, recurring: Boolean($("hol-recurring")?.checked) }),
    });
    if (msg) msg.textContent = `Added ${name}.`;
    $("hol-name").value = "";
    await refreshHolidayList();
    refreshTable().catch(() => {});
    state.calendar?.refetchEvents();
  } catch (e) {
    if (msg) msg.textContent = e.message || String(e);
  }
}

tryRestoreSession();
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !state.user) return;
  pollKanbanActivity().catch(() => {});
  checkIncomingCall().catch(() => {});
});
if (!state.token) {
  loadDepartments().catch(() => {});
  loadRegistrationMeta().catch(() => {});
}
