const cache = "homebase-shell-1",
  shell = ["/", "/app.js", "/icon.svg", "/app.webmanifest"];
self.addEventListener("install", (e) =>
  e.waitUntil(caches.open(cache).then((c) => c.addAll(shell))),
);
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (
    u.origin === self.location.origin &&
    shell.includes(u.pathname) &&
    e.request.method === "GET"
  )
    e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
self.addEventListener("push", (e) =>
  e.waitUntil(
    self.registration.showNotification("Homebase", {
      body: e.data.json().message,
      icon: "/icon.svg",
    }),
  ),
);
