# Verification — 8 November 2026

## Automated checks

- Existing Python suite: **62 passed in 28.70 seconds**, including MongoDB integration tests.
- New manpower-summary integration tests: **3 passed in 2.99 seconds**. Employees and managers retain their own department scope even when another department ID is supplied; administrators can select a department.
- JavaScript chatbot regression tests: **2 passed**. Covers drag boundaries, suppression of accidental opening after drag, normal tap opening, keyboard movement, viewport resizing, per-user preferences and reset.
- JavaScript syntax checks and `git diff --check`: passed.

Tests used Python 3.12.4, the project virtual environment, local MongoDB and the isolated `rotashift_test_audit` database. No production database was used. Local socket access was required; restricted executions stalled before database tests could complete.

Run Python tests with `PYTEST_DISABLE_PLUGIN_AUTOLOAD=1`, `MONGO_URI=mongodb://127.0.0.1:27017`, `ROTASHIFT_DB=rotashift_test_audit` and `MONGO_SERVER_SELECTION_TIMEOUT_MS=1000`:

```powershell
.\.venv\Scripts\python.exe -m pytest -ra
node --test tests/assistant_drag.test.cjs
node --check static/app.js
node --check static/sw.js
git diff --check
```

## Browser checks

- Real FastAPI app and test database: authenticated administrator dashboard, schedule, summary, calendar and copyright visible at a 390 × 844 viewport.
- Dragged the chatbot button with browser pointer input: moved without opening the drawer. A normal tap opened it.
- Reload preserved the dragged position (left 236px, top 677px).
- No browser console errors during the final reload check.
- Earlier isolated UI checks covered employee, manager and administrator summary visibility at phone sizes, with no page-wide horizontal overflow. Sign-in checked at 320px and 390px; input text was 16px and input height approximately 49px.

## Local response-time sample

20 sequential requests per route, followed by 60 mixed requests at concurrency 10. Same machine, warmed server, small test dataset; these are HTTP response times, not total screen-render times.

| Route | Median | 95th percentile |
| --- | ---: | ---: |
| App HTML | 10.3 ms | 11.1 ms |
| 14-day roster | 10.6 ms | 13.8 ms |
| 14-day manpower summary | 6.7 ms | 7.4 ms |
| Mixed, concurrency 10 | 69.3 ms | 159.7 ms |

The concurrent sample had **0 errors out of 60 requests**. HTML, JavaScript and CSS responses were gzip encoded. The roster and summary requests now start together to avoid waiting for two sequential requests on mobile connections.

## Remaining validation

These results do not establish a fastest-app ranking or production capacity. Physical Android/iOS devices, slow mobile networks, production hosting/cold starts, large rosters, prolonged multi-user load, and full offline recovery have not been benchmarked. Existing tests do not cover every possible workflow or device.
