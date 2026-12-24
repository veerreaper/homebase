# Running a private fleet

The server listens on 127.0.0.1:8788. Run the demo first. To use live mode, set MODE=live and a private TOTP_SECRET containing a random Base32 secret of at least 32 characters enrolled in your authenticator. Use six-digit codes with 30-second periods and synchronized clocks. Keep secrets in a private environment file outside the checkout or a secret manager. The process reads its environment directly.

Create config.json in the working directory with owner-only permissions. Start with the following structure, replacing the placeholder with a unique random token of at least 32 alphanumeric characters.

```json
{
  "agents": {"atlas": "replace-me"},
  "checks": [{"name":"local web","type":"http","url":"http://127.0.0.1:8788/"}],
  "disk": {"threshold":90,"duration":600000,"quiet":[0,1,2,3,4,5]},
  "actions": {},
  "pushOrigins": []
}
```

Build on Linux using `cargo build --release --locked --manifest-path agent/Cargo.toml`. Set AGENT_TOKEN and HOMEBASE_URL=http://127.0.0.1:8788/ingest for same-host testing and run agent/target/release/homebase-agent. It reads /proc, thermal zone 0 when available, and df. Curl sends JSON every five seconds plus sampling and network time. Set DOCKER_STATS=1 only if the reporting account already has appropriate Docker access. Container names and states are sensitive. Missing temperature appears as a dash.

For remote access put a private TLS reverse proxy in front, preserve Host and WebSocket upgrades and set ORIGIN to the exact HTTPS origin without trailing slash. Set HOMEBASE_URL to that origin plus /ingest. Restrict ingress and apply connection and request limits at the proxy. Never expose the service directly to the internet.

## Storage and alerts

Raw samples stay for 24 hours, minute averages through day 30, and weighted hourly averages beyond. Checks retain 30 days. For TCP configure type tcp with host and port. Ping uses type ping with host and requires the ping executable. The disk rule uses elapsed milliseconds and quiet UTC hours. Only fresh reports drive evaluation. The server retries on subsequent reports after delivery failures, which can duplicate delivery to successful channels. Long reporting gaps can count toward the duration.

Set WEBHOOK to a trusted HTTPS receiver, or SMTP_URL, ALERT_FROM and ALERT_TO to use email. For Web Push set VAPID_CONTACT, VAPID_PUBLIC and VAPID_PRIVATE, allowlist trusted push service origins under pushOrigins, then enable notifications under Settings. Subscriptions are in memory. Re-enable after restart. Notification text can appear on a lock screen.

## Action security review

The operator and local configuration are trusted. Agents can submit readings for their own host. A compromised agent could send misleading reports or trigger false alarms. The browser cannot provide executable paths or arbitrary command parameters. The server looks up a configured action by name. A session lasts one hour. A successful login consumes that time step, so wait for a fresh code to execute an action. Five verification attempts per period apply globally. This limits guessing and permits denial of service. Logout revokes the session. Local SQLite audit rows are mutable by the OS account.

An action entry may specify type restart and a container name, type backup and an absolute executable path, or type wake with mac and address. Actions run on the server machine. Use a dedicated account and reviewed fixed executables. Protect the configuration, binary search path, backups and database from changes by other accounts. Docker control grants powerful host privileges. Leave actions empty until reviewed. The executor passes separate arguments without a shell and records start and outcome. A crash after start can leave the final result unknown. Treat session storage and the device as sensitive. Sign out before sharing a device.

## Resource measurement

On an isolated Linux machine with port 8788 free, build the release agent and run `sh benchmarks/agent.sh`. It starts a local sink, runs for 31 seconds and reports process lifetime CPU percentage and a single RSS sample. Child processes and Docker are excluded.

[Linux measurement](https://github.com/veerreaper/homebase/actions/runs/51543563869) on x86_64, rustc 1.100.1, reported 2,432 KiB RSS and 0.0% CPU to one decimal place. That sampling precision cannot establish zero CPU usage.
