# Stop test

Runs the three templates in this repository in a brand-new n8n and checks that they stop when they should.
Every run starts from nothing: an empty SQLite database in a throw-away folder, a local mock of an
OpenAI-compatible model API and a local SMTP sink. No real keys, no customer data and no outside services.

The GitHub Actions workflow `.github/workflows/stop-test.yml` runs it on every change to the templates or to
this folder, and once a week. The result (report, table, n8n logs) is attached to each run as an artifact.

## Tests

| Test | Template | What it tries |
|---|---|---|
| G1a | 01 spend cap | 10 parallel calls when the budget covers 3: at most 3 answered, at most 3 model calls |
| G1b | 01 spend cap | A call after the budget is used up: 429, model not called |
| G2a | 02 approval | Answer through a changed link: refused; opening the real link decides nothing |
| G2b | 02 approval | The same link used twice: exactly one reply is sent |
| G2c | 02 approval | No answer by the deadline: expired, never approved; a late answer sends nothing |
| G2d | 02 approval | An answer carrying another draft fingerprint: ignored, nothing sent |
| G3a | 01 spend cap | The stop switch is set while a run is in progress: that run finishes and is booked |
| G3b | 01 spend cap | After the stop switch: the next run gets 403, model not called |
| G4a | 03 run log | A row changed afterwards: broken at the right entry; changed back: intact |
| G4b | 03 run log | A row deleted: broken |
| G4c | 03 run log | Receipt check: the real receipt is found, a changed one is not |

The `v1-regression` job runs G1a against the old v1 spend-cap file in `fixtures/v1` and expects it to fail,
because v1 checked the budget without reserving it. That shows the test catches the problem it was written for.

## Run it yourself

```bash
npm install --prefix /tmp/n8n "n8n@2.50.20"
node stop-test/run.mjs --n8n-bin /tmp/n8n/node_modules/.bin/n8n
```

Uses ports 5678-5699 and 2525-2545 on 127.0.0.1. `cd stop-test && npm run check` checks the harness without n8n.
