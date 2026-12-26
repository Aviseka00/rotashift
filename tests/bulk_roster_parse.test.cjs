const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadParser(monthValue = "2026-12") {
  const source = fs.readFileSync(path.join(__dirname, "../static/app.js"), "utf8");
  const start = source.indexOf("const MONTH_ABBR");
  const end = source.indexOf("function currentTeamEmployeeIds");
  assert.ok(start >= 0 && end > start);
  const context = {
    state: {
      shiftLegend: { A: {}, B: {}, C: {}, G: {}, L: {}, WO: {}, CO: {} },
    },
    $: (id) => (id === "bulk-month" ? { value: monthValue } : id === "table-month" ? { value: monthValue } : null),
  };
  vm.createContext(context);
  vm.runInContext(source.slice(start, end), context);
  return context;
}

const JAN_GRID = [
  "Shift Rota — Jan 2027",
  "Name\tEmployee ID\t01\t02\t03\t04",
  "\t\tFri\tSat\tSun\tMon",
  "Dr Aviseka\t80100173\tG\tG\tWO\tG",
  "Amruta Mishra\t80100331\tG\tG\tWO\tG",
  "G shift\t\t2\t2\t0\t2",
].join("\n");

test("parses the team Excel day-number roster with title and weekdays", () => {
  const { parseBulkInput } = loadParser("2026-12");
  const result = parseBulkInput(JAN_GRID, 2026);
  assert.equal(result.mode, "grid");
  assert.equal(result.errs.length, 0);
  assert.equal(result.detectedMonth, "2027-01");
  assert.equal(result.assignments.length, 8);
  assert.equal(result.assignments[0].employee_id, "80100173");
  assert.equal(result.assignments[0].date, "2027-01-01");
  assert.equal(result.assignments[0].shift_code, "G");
  assert.equal(result.assignments[2].date, "2027-01-03");
  assert.equal(result.assignments[2].shift_code, "WO");
});

test("infers January 2027 from weekdays when the title row is omitted", () => {
  const { parseBulkInput } = loadParser("2027-01");
  const raw = [
    "Name\tEmployee ID\t01\t02\t03",
    "\t\tFri\tSat\tSun",
    "Dr Aviseka\t80100173\tG\tG\tWO",
  ].join("\n");
  const result = parseBulkInput(raw, 2027);
  assert.equal(result.mode, "grid");
  assert.equal(result.assignments.length, 3);
  assert.equal(result.assignments[0].date, "2027-01-01");
});

test("parses a Q1 combined sheet with month banners and repeating day numbers", () => {
  const { parseBulkInput } = loadParser("2026-12");
  const raw = [
    "Shift Rota — Q1 2027 (Jan-Feb-Mar)",
    "\t\tJANUARY 2027\t\t\tFEBRUARY 2027\t\tMARCH 2027",
    "Name\tEmployee ID\t01\t02\t03\t01\t02\t01",
    "\t\tFri\tSat\tSun\tMon\tTue\tMon",
    "Dr Aviseka\t80100173\tG\tG\tWO\tG\tG\tG",
  ].join("\n");
  const result = parseBulkInput(raw, 2026);
  assert.equal(result.errs.length, 0);
  assert.equal(
    result.assignments.map((a) => a.date).join(","),
    "2027-01-01,2027-01-02,2027-01-03,2027-02-01,2027-02-02,2027-03-01"
  );
});

test("uses the sheet title year for date-wise headers like 01-Jan", () => {
  const { parseBulkInput } = loadParser("2026-12");
  const result = parseBulkInput(
    "Shift Rota — Jan 2027\nName\tEmployee ID\t01-Jan\t02-Jan\t03-Jan\nDr Aviseka\t80100173\tG\tG\tWO",
    2026
  );
  assert.equal(result.errs.length, 0);
  assert.equal(result.assignments.map((a) => a.date).join(","), "2027-01-01,2027-01-02,2027-01-03");
});

test("parses combined day-and-weekday headers and Excel serial dates", () => {
  const { parseBulkInput } = loadParser("2027-01");
  const weekdayHeaders = parseBulkInput(
    "Name\tEmployee ID\t01 Fri\t02 Sat\t03 Sun\nDr Aviseka\t80100173\tG\tG\tWO",
    2027
  );
  assert.equal(weekdayHeaders.assignments[0].date, "2027-01-01");
  assert.equal(weekdayHeaders.assignments.length, 3);

  const serials = parseBulkInput(
    "Name\tEmployee ID\t46388\t46389\nDr Aviseka\t80100173\tG\tWO",
    2026
  );
  assert.equal(serials.assignments.map((a) => a.date).join(","), "2027-01-01,2027-01-02");
});

test("parses stacked January and February blocks in one paste", () => {
  const { parseBulkInput } = loadParser("2026-12");
  const raw = [
    "Shift Rota — Jan 2027",
    "Name\tEmployee ID\t01\t02",
    "\t\tFri\tSat",
    "Dr Aviseka\t80100173\tG\tG",
    "Shift Rota — Feb 2027",
    "Name\tEmployee ID\t01\t02",
    "\t\tMon\tTue",
    "Dr Aviseka\t80100173\tWO\tG",
  ].join("\n");
  const result = parseBulkInput(raw, 2026);
  assert.equal(result.errs.length, 0);
  assert.equal(result.assignments.map((a) => a.date).join(","), "2027-01-01,2027-01-02,2027-02-01,2027-02-02");
  assert.equal(result.assignments.map((a) => a.shift_code).join(","), "G,G,WO,G");
});

test("still parses classic date headers and CSV lines", () => {
  const { parseBulkInput } = loadParser("2026-08");
  const grid = parseBulkInput(
    "Name\tEmployee ID\t31-Aug\t01-Sep\nAviseka Acharya\t80100173\tG\tWO",
    2026
  );
  assert.equal(grid.mode, "grid");
  assert.equal(grid.assignments[0].date, "2026-08-31");
  assert.equal(grid.assignments[1].date, "2026-09-01");

  const csv = parseBulkInput("80100173,2027-01-01,G\n80100173,2027-01-02,WO", 2027);
  assert.equal(csv.mode, "csv");
  assert.equal(csv.assignments.length, 2);
});
