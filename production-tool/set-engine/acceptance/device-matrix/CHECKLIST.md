# Set engine: the device matrix (manual, not CI)

CI runs the acceptance suites on SwiftShader, a software GPU. Real GPUs differ: precision, texture limits,
shader compilers, driver bugs (PLAN §8 risk 6). This run is a person's, on their own machines, and it is the
first M1 task of `set-engine` (features/set-engine.clan, done_when). Each run writes a record to
`device-matrix/records/`; commit the records and log each run on the feature.

## Once per machine

```sh
cd production-tool/set-engine
npm ci
npx playwright install chromium firefox     # Playwright's own browsers (or SET_CHANNEL=chrome / msedge, below)
```

## The matrix

| # | Machine | Command (from `production-tool/set-engine`) | The GPU line must name |
|---|---|---|---|
| 1 | Intel integrated (Windows or Linux laptop) | `node acceptance/device-matrix/run.mjs --device chrome-gpu` | Intel (UHD, Iris Xe, Arc) |
| 2 | Apple integrated (M-series Mac) | `node acceptance/device-matrix/run.mjs --device chrome-metal` | Apple M… (ANGLE Metal) |
| 3 | Windows, ANGLE on D3D11 | `node acceptance/device-matrix/run.mjs --device chrome-d3d11` | Direct3D11 and the real GPU |
| 4 | Firefox on Linux | `node acceptance/device-matrix/run.mjs --device firefox` | the real GPU (Mesa Intel/AMD, NVIDIA) |

Options: `--only round8,fuzz` to rerun part; `--headed` to watch (and where headless gets no GPU, e.g. Linux
without a display server); `SET_CHANNEL=chrome` or `msedge` to use the installed browser instead of
Playwright's Chromium; `--target prototype` to compare with the prototype engine.

## For each run, check

- [ ] The first line names the machine's GPU. If it says SwiftShader, llvmpipe or "Basic Render", the run did
      not test the device: try `--headed`, update the driver, or check the browser's `chrome://gpu` /
      `about:support`.
- [ ] `RESULT:` at the end. Hard rows (B1-B5, B7, B6 settles) must pass as they do in CI. A failure here and not
      in CI is a device finding: note the row, the GPU and the observed value.
- [ ] Timing rows are measured and gated in this run (`SET_BENCH_TIMING=1`): a laptop is not the fixed
      timing machine, so an over-budget timing row is a finding to note, not a blocker by itself.
- [ ] Look at two screenshots against CI's for the same rows: `acceptance/out/device-<device>-<host>/round8/shots/`
      (art and the crowd) and `round6/shots/` (fence wraps). Wrong colours, black art, missing people or
      flickering shadows are findings even when the rows pass.
- [ ] Firefox: rows that read Chromium-only measures (the long-task observer, `performance.memory`) come out
      "not run" or 0 ms. Note them; they are not engine failures.
- [ ] Commit the record (`acceptance/device-matrix/records/<day>-<device>-<host>.json`) and log the run:
      `FEATURE_AGENT=<you> scripts/feature log set-engine "device matrix <device> (<GPU>): <result>"` (the
      script prints this line).

## When a device fails a row

Open a question on the feature (`clan patch-data features/set-engine.clan`, `open_questions`) with the row, the
GPU, the observed value and the record's path. A real-GPU failure is an engine bug unless the row itself reads a
SwiftShader-only behaviour; then the row is disputed through the round's adjudication file, with the reason,
never by editing the row.
