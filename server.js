import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { WebSocketServer } from "ws";
import { verifySync } from "otplib";
import { Store } from "./store.js";
import { action, check, notify } from "./ops.js";
const assets = {
  "/": ["index.html", "text/html"],
  "/app.js": ["app.js", "text/javascript"],
  "/sw.js": ["sw.js", "text/javascript"],
  "/app.webmanifest": ["app.webmanifest", "application/manifest+json"],
  "/icon.svg": ["icon.svg", "image/svg+xml"],
};
export function build(
  env = process.env,
  cfg = {},
  store = new Store(":memory:"),
  perform = action,
) {
  const demo = env.MODE !== "live";
  const origin = env.ORIGIN || "http://127.0.0.1:8788";
  if (
    !demo &&
    (!env.TOTP_SECRET ||
      env.TOTP_SECRET.length < 32 ||
      (!origin.startsWith("https://") && origin !== "http://127.0.0.1:8788"))
  )
    throw Error("Configure secure origin and TOTP");
  const sessions = new Map(),
    fleet = new Map(),
    subscriptions = new Map(),
    clients = new Map();
  const db = store.db;
  const actions = demo ? {} : cfg.actions || {};
  let tries = 0,
    window = 0;
  function confirm(token) {
    const step = Math.floor(Date.now() / 30000);
    if (step !== window) {
      window = step;
      tries = 0;
    }
    if (
      ++tries > 5 ||
      !/^\d{6}$/.test(token) ||
      !verifySync({ secret: env.TOTP_SECRET, token }).valid
    )
      return false;
    return !!db.prepare("INSERT OR IGNORE INTO used VALUES(?)").run(step)
      .changes;
  }
  function session(req) {
    const key = req.headers.cookie?.match(/(?:^|; )hb=([a-f0-9]+)/)?.[1];
    return key && sessions.get(key) > Date.now() ? key : null;
  }
  function update(host, m) {
    const old = fleet.get(host);
    const time = Date.now();
    const bandwidth = old
      ? Math.max(0, (m.bytes - old.bytes) / Math.max(1, time - old.time))
      : 0;
    fleet.set(host, {
      cpu: m.cpu,
      memory: m.memory,
      disk: m.disk,
      bytes: m.bytes,
      bandwidth,
      temp: m.temp,
      uptime: m.uptime,
      containers: m.containers || [],
      host,
      time,
      trend: [...(old?.trend || []), m.cpu].slice(-36),
    });
  }
  function state() {
    return JSON.stringify({
      demo,
      fleet: [...fleet.values()],
      actions: Object.keys(actions),
      audit: db
        .prepare("SELECT * FROM audit ORDER BY rowid DESC LIMIT 20")
        .all(),
      services: db
        .prepare(
          "SELECT name,AVG(ok) as uptime,MAX(t) as last FROM checks GROUP BY name",
        )
        .all(),
      push: demo ? null : env.VAPID_PUBLIC,
    });
  }
  function tick() {
    if (demo)
      ["Atlas", "Cedar", "Nova"].forEach((name, i) =>
        update(name, {
          cpu: 15 + i * 20 + Math.random() * 20,
          memory: 45 + i * 12,
          disk: [51, 92, 42][i],
          temp: 38 + i * 8,
          bytes: Date.now() * (i + 1),
          uptime: 86400 * (i + 2),
          containers: ["proxy running", "worker running"],
        }),
      );
    for (const [key, until] of sessions)
      if (until <= Date.now()) sessions.delete(key);
    for (const [socket, key] of clients) {
      if (!demo && !sessions.has(key)) socket.close();
      else if (socket.bufferedAmount < 65536) socket.send(state());
    }
  }
  const server = createServer(async (req, res) => {
    const reply = (code, value = {}) =>
      res
        .writeHead(code, { "Content-Type": "application/json" })
        .end(JSON.stringify(value));
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' " +
        origin.replace(/^http/, "ws"),
    );
    try {
      if (req.headers.host !== new URL(origin).host) return reply(403);
      const route = req.url;
      if (Object.hasOwn(assets, route)) {
        const [file, type] = assets[route];
        return res
          .writeHead(200, { "Content-Type": type + "; charset=utf-8" })
          .end(readFileSync("web/" + file));
      }
      const key = session(req);
      if (route === "/state")
        return demo || key ? reply(200, JSON.parse(state())) : reply(401);
      if (demo || req.method !== "POST") return reply(404);
      if (route !== "/ingest" && req.headers.origin !== origin)
        return reply(403);
      let text = "";
      for await (const chunk of req) {
        text += chunk;
        if (text.length > 16384) return reply(413);
      }
      const data = JSON.parse(text);
      if (route === "/ingest") {
        const token = Buffer.from(req.headers.authorization || "");
        const host = Object.keys(cfg.agents || {}).find((k) => {
          const t = Buffer.from("Bearer " + cfg.agents[k]);
          return (
            t.length >= 39 &&
            token.length === t.length &&
            timingSafeEqual(t, token)
          );
        });
        if (!host) return reply(403);
        if (
          !Array.isArray(data.containers) ||
          !data.containers.every((s) => typeof s === "string") ||
          !Number.isFinite(data.bytes) ||
          !Number.isFinite(data.uptime) ||
          !(data.temp === null || Number.isFinite(data.temp))
        )
          return reply(400);
        store.record(host, data);
        update(host, data);
        await store.alert(
          host,
          data.disk,
          cfg.disk || { threshold: 90, duration: 600000 },
          (msg) => notify(msg, env, subscriptions),
        );
        return reply(200);
      }
      if (route === "/login") {
        if (!confirm(data.token)) return reply(401);
        const sid = randomBytes(32).toString("hex");
        sessions.set(sid, Date.now() + 3600000);
        res.setHeader(
          "Set-Cookie",
          "hb=" +
            sid +
            "; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600" +
            (origin.startsWith("https:") ? "; Secure" : ""),
        );
        return reply(200);
      }
      if (!key) return reply(401);
      if (route === "/logout") {
        sessions.delete(key);
        return reply(200);
      }
      if (route === "/subscribe") {
        const target = new URL(data.endpoint);
        if (
          target.protocol !== "https:" ||
          !cfg.pushOrigins?.includes(target.origin) ||
          subscriptions.size >= 10
        )
          return reply(403);
        subscriptions.set(data.endpoint, data);
        return reply(200);
      }
      if (route === "/action") {
        const name = data.name;
        if (
          typeof name !== "string" ||
          !Object.hasOwn(actions, name) ||
          !confirm(data.token)
        ) {
          store.log("action", "denied");
          return reply(403);
        }
        store.log(name, "started");
        try {
          await perform(actions[name]);
          store.log(name, "completed");
          return reply(200);
        } catch {
          store.log(name, "failed");
          return reply(502);
        }
      }
      return reply(404);
    } catch {
      return reply(400);
    }
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 });
  server.on("upgrade", (req, socket, head) => {
    const key = session(req);
    if (
      req.url !== "/live" ||
      req.headers.origin !== origin ||
      req.headers.host !== new URL(origin).host ||
      (!demo && !key) ||
      clients.size >= 32
    )
      return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.set(ws, key);
      ws.on("error", () => ws.terminate());
      ws.on("close", () => clients.delete(ws));
    });
  });
  tick();
  const timers = [setInterval(tick, 3000)];
  if (!demo) {
    store.rollup();
    timers.push(
      setInterval(() => store.rollup(), 3600000),
      setInterval(async () => {
        for (const c of cfg.checks || [])
          db.prepare("INSERT INTO checks VALUES(?,?,?)").run(
            Date.now(),
            c.name,
            Number(await check(c)),
          );
      }, 30000),
    );
  }
  server.once("close", () => {
    timers.forEach(clearInterval);
    wss.close();
  });
  return server;
}
if (import.meta.main) {
  const live = process.env.MODE === "live";
  const cfg = live ? JSON.parse(readFileSync("config.json", "utf8")) : {};
  build(
    process.env,
    cfg,
    new Store(live ? "homebase.sqlite" : ":memory:"),
  ).listen(8788, "127.0.0.1", () =>
    console.log("Homebase http://127.0.0.1:8788"),
  );
}
