import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { generateSecret, generateSync } from "otplib";
import { Store } from "../store.js";
import { action, check } from "../ops.js";
import { build } from "../server.js";
const reading = {
  cpu: 35,
  memory: 37,
  disk: 94,
  containers: [],
  bytes: 25,
  uptime: 500,
  temp: null,
};
test("rollup retains weighted averages", () => {
  const store = new Store(":memory:");
  for (const [cpu, t] of [
    [12, 0],
    [18, 1000],
    [60, 70000],
  ])
    store.record("host", { ...reading, cpu }, t);
  store.rollup(32 * 86400000);
  const rows = store.db.prepare("select * from buckets").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cpu, 30);
  assert.equal(rows[0].span, 3600000);
});
test("quiet hours, duration, recovery and deduplication", async () => {
  const s = new Store(":memory:"),
    events = [];
  const sample = (v, t) =>
    s.alert(
      "atlas",
      v,
      { threshold: 90, duration: 100, quiet: [0] },
      (e) => events.push(e),
      t,
    );
  await sample(92, 0);
  await sample(94, 200);
  assert.equal(events.length, 0);
  await sample(98, 3600000);
  await sample(92, 3600100);
  assert.equal(events.length, 1);
  await sample(50, 3600200);
  await sample(97, 3600300);
  await sample(97, 3600400);
  assert.equal(events.length, 2);
});
test("allowlist executor uses separate arguments", async () => {
  let args;
  await action(
    { type: "restart", container: "web" },
    async (...input) => (args = input),
  );
  assert.deepEqual(args.slice(0, 2), ["docker", ["restart", "web"]]);
  await assert.rejects(action({ type: "restart", container: "--help" }));
  await assert.rejects(action({ type: "backup", path: "relative" }));
});
test("authenticated ingest, webhook alert, login, replay rejection and audit", async (t) => {
  let calls = 0;
  const hook = createServer((req, res) => {
    calls++;
    res.end("OK");
  });
  hook.listen(0, "127.0.0.1");
  await once(hook, "listening");
  const webhook = "http://127.0.0.1:" + hook.address().port;
  const secret = generateSecret(),
    agent = generateSecret(),
    store = new Store(":memory:");
  const origin = "http://127.0.0.1:8788";
  let executed = 0;
  let target = "web";
  const real =
    process.env.GITHUB_ACTIONS === "true" &&
    process.env.ISOLATED_DOCKER_TEST === "1";
  const { execFileSync } = await import("node:child_process");
  const docker = (...args) =>
    execFileSync("docker", args, { encoding: "utf8" }).trim();
  if (real) {
    target = docker(
      "run",
      "-d",
      "--network",
      "none",
      "alpine:3.22.1",
      "sleep",
      "120",
    );
    t.after(() => docker("rm", "-f", target));
  }
  const app = build(
    { MODE: "live", TOTP_SECRET: secret, WEBHOOK: webhook },
    {
      agents: { atlas: agent },
      disk: { threshold: 90, duration: 0 },
      actions: { safe: { type: "restart", container: target } },
    },
    store,
    async (spec) => {
      if (real) {
        const before = docker("inspect", "-f", "{{.State.StartedAt}}", target);
        await action(spec);
        assert.notEqual(
          docker("inspect", "-f", "{{.State.StartedAt}}", target),
          before,
        );
      }
      executed++;
    },
  );
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => {
    app.close();
    hook.close();
  });
  const url = "http://127.0.0.1:" + app.address().port;
  const request = async (path, data, headers = {}) => {
    const { request } = await import("node:http");
    return new Promise((resolve, reject) => {
      const req = request(
        url + path,
        {
          method: data ? "POST" : "GET",
          headers: { host: "127.0.0.1:8788", origin, ...headers },
        },
        (r) => {
          r.resume();
          resolve(r);
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify(data));
    });
  };
  assert.equal((await request("/state")).statusCode, 401);
  assert.equal((await request("/ingest", reading)).statusCode, 403);
  for (let i = 0; i < 2; i++)
    assert.equal(
      (await request("/ingest", reading, { authorization: "Bearer " + agent }))
        .statusCode,
      200,
    );
  assert.equal(calls, 1);
  t.mock.timers.enable({ apis: ["Date"], now: 1800000000000 });
  const token = generateSync({ secret });
  const login = await request("/login", { token });
  assert.equal(login.statusCode, 200);
  const cookie = login.headers["set-cookie"][0].split(";")[0];
  assert.equal(
    (await request("/state", undefined, { cookie })).statusCode,
    200,
  );
  assert.equal(
    (await request("/action", { name: "safe", token }, { cookie })).statusCode,
    403,
  );
  assert.equal(
    (await request("/action", { name: "other", token }, { cookie })).statusCode,
    403,
  );
  assert.equal(executed, 0);
  t.mock.timers.tick(30000);
  const fresh = generateSync({ secret });
  assert.equal(
    (await request("/action", { name: "safe", token: fresh }, { cookie }))
      .statusCode,
    200,
  );
  assert.equal(executed, 1);
  assert.equal(
    store.db
      .prepare("select count(*) n from audit where result='completed'")
      .get().n,
    1,
  );
  assert.equal(
    store.db.prepare("select count(*) n from audit where result='denied'").get()
      .n,
    2,
  );
  assert.equal((await request("/logout", {}, { cookie })).statusCode, 200);
  assert.equal(
    (await request("/state", undefined, { cookie })).statusCode,
    401,
  );
  assert.equal(await check({ type: "http", url: webhook }), true);
  assert.equal(
    await check({ type: "tcp", host: "127.0.0.1", port: hook.address().port }),
    true,
  );
});
