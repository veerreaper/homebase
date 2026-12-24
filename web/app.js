const $ = (id) => document.getElementById(id),
  root = $("main");
const element = (tag, text = "", cls = "") => {
  const n = document.createElement(tag);
  n.textContent = text;
  n.className = cls;
  return n;
};
let data,
  page = "Fleet",
  socket,
  offline = false,
  dragging = false;
const openHosts = new Set();
let order = JSON.parse(
  localStorage.order || '["Temperature","Containers","Network"]',
);
const status = (t) => ($("status").textContent = t);
const post = (path, body = {}) =>
  fetch("/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
function button(text, fn) {
  const b = element("button", text);
  b.onclick = async () => {
    try {
      await fn();
    } catch {
      status("Request failed");
    }
  };
  return b;
}
function card(m) {
  const card = element("details"),
    head = element("summary"),
    title = element("div", "", "row");
  card.open = openHosts.has(m.host);
  card.ontoggle = () => {
    if (!card.isConnected) return;
    card.open ? openHosts.add(m.host) : openHosts.delete(m.host);
  };
  title.append(element("h3", m.host + "  ›"));
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg"),
    line = document.createElementNS(ns, "polyline");
  line.setAttribute(
    "points",
    m.trend
      .map(
        (v, i) =>
          (i * 98) / Math.max(1, m.trend.length - 1) + "," + (40 - v * 0.38),
      )
      .join(" "),
  );
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "var(--accent)");
  line.setAttribute("stroke-width", "2");
  svg.append(line);
  title.append(svg);
  head.append(title);
  const gauges = element("div", "", "row");
  for (const key of ["cpu", "memory", "disk"]) {
    const n = element(
        "section",
        key.toUpperCase() + " " + Math.round(m[key]) + "%",
      ),
      track = element("div", "", "gauge"),
      bar = element("i");
    track.append(bar);
    n.append(track);
    gauges.append(n);
    bar.style.width = m[key] + "%";
    if (m[key] >= 90) bar.style.background = "#ed9655";
  }
  head.append(gauges);
  card.append(head);
  const tiles = element("div", "", "tiles");
  const values = {
    Temperature: m.temp == null ? "—" : m.temp.toFixed(1) + "°C",
    Containers: m.containers.length,
    Network: m.bandwidth.toFixed(1) + " kB/s",
  };
  for (const name of order) {
    const tile = element("aside");
    tile.append(element("small", name), element("b", String(values[name])));
    tile.draggable = true;
    tile.ondragstart = (e) => {
      dragging = true;
      e.dataTransfer.setData("text/plain", name);
    };
    tile.ondragover = (e) => e.preventDefault();
    tile.ondragend = () => (dragging = false);
    tile.ondrop = (e) => {
      e.preventDefault();
      dragging = false;
      const from = order.indexOf(e.dataTransfer.getData("text/plain"));
      if (from < 0) return;
      const to = order.indexOf(name);
      order.splice(to, 0, order.splice(from, 1)[0]);
      localStorage.order = JSON.stringify(order);
      render();
    };
    tiles.append(tile);
  }
  card.append(
    tiles,
    element(
      "p",
      "Uptime " +
        Math.floor(m.uptime / 3600) +
        " h · " +
        new Date(m.time).toLocaleTimeString(),
    ),
    element("small", m.containers.join(" · ")),
  );
  return card;
}
function render() {
  if (!data || dragging) return;
  root.replaceChildren();
  for (const b of document.querySelectorAll("nav button"))
    b.setAttribute("aria-current", String(page === b.textContent));
  if (page === "Fleet") {
    const hosts = data.fleet,
      n = hosts.length;
    if (!n) {
      root.append(
        element("h2", "Waiting for the first report"),
        element("p", "Start the agent and check its server address."),
      );
      return;
    }
    const ok = hosts.filter(
      (m) =>
        Date.now() - m.time < 30000 && Math.max(m.cpu, m.disk, m.memory) < 90,
    ).length;
    const ring = element("section"),
      center = element("div");
    ring.id = "ring";
    ring.style.background =
      "conic-gradient(var(--accent) " +
      (ok * 100) / n +
      "%, " +
      (ok ? "#edac61" : "#fa7474") +
      " 0)";
    center.append(
      element("strong", ok + " / " + n),
      element("small", "Healthy hosts"),
    );
    ring.append(center);
    root.append(ring, element("h2", "Machines"), ...hosts.map(card));
  } else if (page === "Checks") {
    root.append(element("h2", "Service uptime"));
    for (const c of data.services)
      root.append(
        element("article", c.name + " · " + (c.uptime * 100).toFixed(2) + "%"),
      );
    if (!data.services.length)
      root.append(element("p", "No service checks recorded."));
  } else if (page === "Activity") {
    root.append(element("h2", "Recent events"));
    for (const a of data.audit)
      root.append(
        element(
          "article",
          new Date(a.t).toLocaleString() + " · " + a.name + " · " + a.result,
        ),
      );
    if (!data.audit.length) root.append(element("p", "No events recorded."));
  } else {
    root.append(
      element("h2", "Preferences"),
      button("Refresh", refresh),
      button("Rotate tiles", () => {
        order.push(order.shift());
        localStorage.order = JSON.stringify(order);
        render();
      }),
    );
    if (data.demo || offline) return;
    root.append(
      button("Sign out", async () => {
        await post("logout");
        sessionStorage.removeItem("snapshot");
        location.reload();
      }),
    );
    if (data.push)
      root.append(
        button("Enable notifications", async () => {
          const reg = await navigator.serviceWorker.ready;
          const sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: data.push,
          });
          status(
            (await post("subscribe", sub)).ok
              ? "Enabled"
              : "Check push allowlist",
          );
        }),
      );
    root.append(element("h2", "Server actions"));
    for (const name of data.actions)
      root.append(
        button(name, async () => {
          const token = prompt(
            "Confirm " + name + " with a fresh authenticator code",
          );
          if (!token) return;
          const r = await post("action", { name, token });
          status(r.ok ? "Completed" : "Denied or failed. Check activity.");
        }),
      );
  }
}
function receive(d) {
  data = d;
  offline = false;
  sessionStorage.snapshot = JSON.stringify({
    demo: d.demo,
    fleet: d.fleet,
    services: d.services,
    actions: [],
    audit: [],
  });
  $("login").hidden = true;
  status(
    data.demo
      ? "DEMO · Synthetic fleet"
      : "Live · " + new Date().toLocaleTimeString(),
  );
  render();
}
async function refresh() {
  try {
    const r = await fetch("/state");
    if (r.status === 401) {
      sessionStorage.removeItem("snapshot");
      data = null;
      root.replaceChildren();
      $("login").hidden = false;
      status("Sign in required");
      return;
    }
    receive(await r.json());
    if (!socket || socket.readyState > 1) {
      socket = new WebSocket(location.origin.replace(/^http/, "ws") + "/live");
      socket.onmessage = (e) => receive(JSON.parse(e.data));
      socket.onclose = () => {
        status("Reconnecting…");
        setTimeout(refresh, 3000);
      };
    }
  } catch {
    offline = true;
    data = JSON.parse(sessionStorage.snapshot || "null");
    status("Offline · Last session snapshot");
    render();
    setTimeout(refresh, 10000);
  }
}
$("login").onsubmit = async (e) => {
  e.preventDefault();
  const token = e.target.elements.token.value;
  e.target.reset();
  if ((await post("login", { token })).ok) refresh();
  else status("Code rejected. Try a fresh code.");
};
for (const b of document.querySelectorAll("nav button"))
  b.onclick = () => {
    page = b.textContent;
    navigator.vibrate?.(8);
    render();
  };
$("theme").onclick = () =>
  (localStorage.theme = document.body.classList.toggle("light")
    ? "light"
    : "dark");
document.body.classList.toggle("light", localStorage.theme === "light");
let start;
addEventListener("touchstart", (e) => {
  start = scrollY === 0 ? e.touches[0].clientY : null;
});
addEventListener("touchend", (e) => {
  if (start != null && e.changedTouches[0].clientY - start > 100) refresh();
});
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
refresh();
