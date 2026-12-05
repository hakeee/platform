// The demo's service worker: only push. A real app bundles @hakeee/module-push/sw:
//   import { handlePush } from "@hakeee/module-push/sw"; handlePush(self);
// This copy keeps the demo free of a service worker build step.
self.addEventListener("push", (event) => {
  let data = { title: "", body: "" };
  try {
    data = event.data.json();
  } catch {
    data.body = event.data ? event.data.text() : "";
  }
  const url = new URL(data.url || "/", self.location.origin);
  event.waitUntil(
    self.registration.showNotification(data.title, { body: data.body, tag: data.tag, data: { url: url.origin === self.location.origin ? url.href : "/" } }),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(event.notification.data.url));
});
