// Minimal service worker. LearnHarness state lives on the PC server, so the
// phone must never serve stale chats/graph from a cache: everything is network.
// The fetch handler exists so Chrome treats the app as installable, and gives a
// clear offline message instead of the browser's dinosaur page.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (event) => {
	if (event.request.mode !== "navigate") return;
	event.respondWith(
		fetch(event.request).catch(
			() =>
				new Response(
					'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font:16px system-ui;background:#111;color:#eee;display:grid;place-items:center;min-height:100dvh;text-align:center"><div><h2>PC not reachable</h2><p>Make sure your PC is on, LearnHarness is running, and Tailscale is connected.</p><button onclick="location.reload()" style="font:inherit;padding:10px 18px">Retry</button></div>',
					{ status: 503, headers: { "content-type": "text/html" } },
				),
		),
	);
});
