import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { connect } from "node:net";
import { createSocket } from "node:dgram";
import { isAbsolute } from "node:path";
import nodemailer from "nodemailer";
import * as push from "web-push";
const run = promisify(execFile);
export async function check(c) {
  try {
    if (c.type === "http")
      return (
        await fetch(c.url, {
          signal: AbortSignal.timeout(4000),
          redirect: "manual",
        })
      ).ok;
    if (c.type === "tcp")
      return await new Promise((resolve) => {
        const s = connect({ host: c.host, port: c.port });
        const done = (value) => {
          s.destroy();
          resolve(value);
        };
        s.setTimeout(4000, () => done(false));
        s.once("connect", () => done(true));
        s.once("error", () => done(false));
      });
    if (c.type === "ping" && /^[a-zA-Z0-9][.a-zA-Z0-9-]*$/.test(c.host)) {
      await run(
        "ping",
        [process.platform === "win32" ? "-n" : "-c", "1", c.host],
        { timeout: 4000 },
      );
      return true;
    }
  } catch {}
  return false;
}
export async function action(a, execute = run) {
  const opts = {
    timeout: 60000,
    env: { PATH: process.env.PATH },
    maxBuffer: 65536,
  };
  if (a.type === "restart" && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(a.container))
    return execute("docker", ["restart", a.container], opts);
  if (a.type === "backup" && isAbsolute(a.path))
    return execute(a.path, [], opts);
  if (a.type === "wake" && /^([a-f0-9]{2}:){5}[a-f0-9]{2}$/i.test(a.mac)) {
    const packet = Buffer.concat([
      Buffer.alloc(6, 255),
      Buffer.from(a.mac.replaceAll(":", "").repeat(16), "hex"),
    ]);
    const socket = createSocket("udp4");
    try {
      await new Promise((resolve, reject) => {
        socket.once("error", reject);
        socket.bind(() => {
          socket.setBroadcast(true);
          socket.send(packet, 9, a.address || "255.255.255.255", (err) =>
            err ? reject(err) : resolve(true),
          );
        });
      });
    } finally {
      socket.close();
    }
    return;
  }
  throw Error("Invalid action");
}
export async function notify(message, env, subscriptions) {
  const jobs = [];
  if (env.WEBHOOK)
    jobs.push(
      fetch(env.WEBHOOK, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
        signal: AbortSignal.timeout(5000),
      }).then((r) => {
        if (!r.ok) throw Error();
      }),
    );
  if (env.SMTP_URL)
    jobs.push(
      nodemailer.createTransport(env.SMTP_URL).sendMail({
        from: env.ALERT_FROM,
        to: env.ALERT_TO,
        subject: "Homebase disk alert",
        text: message,
      }),
    );
  if (env.VAPID_PUBLIC && env.VAPID_PRIVATE) {
    push.setVapidDetails(
      env.VAPID_CONTACT,
      env.VAPID_PUBLIC,
      env.VAPID_PRIVATE,
    );
    for (const sub of subscriptions.values())
      jobs.push(
        push.sendNotification(sub, JSON.stringify({ message }), {
          timeout: 5000,
        }),
      );
  }
  if (!jobs.length) throw Error("No delivery channel");
  await Promise.all(jobs);
}
