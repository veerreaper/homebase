# Homebase

[![CI](https://github.com/veerreaper/homebase/actions/workflows/ci.yml/badge.svg)](https://github.com/veerreaper/homebase/actions/workflows/ci.yml)

A mobile fleet monitor with Linux telemetry, disk alerts and audited, allowlisted actions.

![Mobile browser recording of the synthetic fleet, details and theme change](docs/demo.gif)

Small fleets often spread health data across multiple tools. A failing disk can hide behind otherwise healthy CPU and memory readings. Administrative shortcuts also need a clear boundary between observing a host and changing it.

## Quickstart

Use Node 24. The default synthetic demo uses memory only and has no administrative commands.

```sh
npm ci
npm test
npm run dev
```

Open http://127.0.0.1:8788. Expand a machine, reorder its tiles or switch themes. Use Settings to rotate tiles on touch devices. See [deployment and threat model](docs/design.md) before enabling live mode.

```mermaid
flowchart LR
 Linux -->|authenticated reports| Node
 Node --> SQLite
 Node --> Alerts
 Node <-->|WebSocket and HTTPS| PWA
 Node -->|fresh TOTP| Allowlist
```

## Evidence

[Linux CI run 51544078016](https://github.com/veerreaper/homebase/actions/runs/51544078016) created an isolated Docker container, authenticated to the server, rejected a reused code and restarted that container with a fresh test code. The test checked the changed start timestamp and the completed audit entry. Lighthouse 13.9.1 measured 83/100 performance and 100/100 accessibility on the synthetic demo in that run. One run cannot establish accessibility on every device.

The test suite exercises rollups, disk threshold timing, quiet hours, authenticated ingestion, local webhook delivery, service checks, one-time codes and a simulated action with audit records. Run `cargo test --release --locked --manifest-path agent/Cargo.toml` for the Linux agent calculation test. For browser checks install Chromium with Playwright (Windows uses Edge) and run `node benchmarks/browser.js`. Append --record for the mobile README capture.

## Limits

Development release. A desktop mobile viewport does not verify physical installation. Real-device push delivery, external SMTP and independent security review remain pending. The UI shows recent readings from memory and keeps an offline copy for the current tab. Historical rollups are in SQLite. No guest access, multi-user roles or public hosting configuration. The agent requires system utilities. The dashboard health ring uses a fixed 90% threshold and a 30-second freshness check.
