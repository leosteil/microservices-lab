# Assets To Capture

The main [README.md](../../README.md) references a demo GIF at `docs/assets/demo.gif` that doesn't exist yet. Drop the real files in this folder using the names below — the README already links to them, so no other edit is needed once they're here.

## `demo.gif` (used in the README hero)

A short (15–25s) screen capture of the 5-minute demo flow:

1. `docker compose up --build` finishing (or skip straight to a running stack)
2. `curl -X POST http://localhost:8001/orders` in a terminal
3. Cut to Jaeger (http://localhost:16686) showing the span waterfall for that trace
4. Cut to OpenSearch Dashboards search by `traceId`
5. Cut to Temporal UI (http://localhost:8233) showing a workflow execution history

Tools: [asciinema](https://asciinema.org/) + [agg](https://github.com/asciinema/agg) for terminal-only, or [peek](https://github.com/phw/peek) / `ffmpeg -i in.mov -vf "fps=12,scale=850:-1" out.gif` for screen capture. Keep it under ~5MB so it loads fast on GitHub.

## Optional supporting screenshots

If you want static fallbacks or extra detail in `docs/DEEP_DIVE.md`, these are the highest-value shots:

- `jaeger-trace.png` — one span waterfall, `payment-service` selected, showing parent/child spans
- `opensearch-trace.png` — Dashboards search on `saga-logs*` filtered by one `traceId`
- `temporal-workflow.png` — a workflow execution history in Temporal UI, ideally one with a retry or the `ReversePayment` compensation activity visible
- `redpanda-console.png` — topic list with message counts, proof the event flow is live

Reference them the same way `demo.gif` is referenced in the README: `![alt text](docs/assets/filename.png)`.
