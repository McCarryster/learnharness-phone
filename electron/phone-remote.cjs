"use strict";
/**
 * Phone access: lets the LearnHarness Android app (or any browser on your
 * private Tailscale network) use THIS desktop app's server — same chats, same
 * graph, same keys, so the devices are always in sync.
 *
 *   phone --(Tailscale HTTPS)--> tailscale serve --> gateway (127.0.0.1:GATEWAY_PORT)
 *         --(adds the per-launch desktop secret)--> the app's private server
 *
 * The private server stays bound to loopback and keeps requiring its secret.
 * The gateway is the only door: it demands a password (HMAC session cookie,
 * SameSite=Strict, brute-force throttled), and is itself loopback-only, so the
 * only way in from outside is through Tailscale. State lives in
 * userData/phone-remote.json: { enabled, password }.
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFile } = require("node:child_process");

const GATEWAY_PORT = 3939;
const COOKIE = "lh_phone";
const SESSION_MS = 180 * 24 * 3600 * 1000;
const SECRET_HEADER = "x-learnharness-desktop";

function randomPassword() {
	const alphabet = "abcdefghjkmnpqrstuvwxyz23456789"; // no look-alikes
	return Array.from(crypto.randomBytes(12), (b) => alphabet[b % alphabet.length]).join("");
}

function loadConfig(file) {
	try {
		const c = JSON.parse(fs.readFileSync(file, "utf8"));
		if (typeof c.password === "string" && c.password.length >= 8) return { enabled: c.enabled !== false, password: c.password };
	} catch { /* first run or unreadable: make a fresh one */ }
	return saveConfig(file, { enabled: true, password: randomPassword() });
}

function saveConfig(file, config) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });
	return config;
}

function findTailscale() {
	const candidates = [
		process.env.LH_TAILSCALE,
		"C:\\Program Files\\Tailscale\\tailscale.exe",
		"C:\\Program Files (x86)\\Tailscale\\tailscale.exe",
		"/Applications/Tailscale.app/Contents/MacOS/Tailscale",
		"/usr/bin/tailscale",
		"/usr/local/bin/tailscale",
	].filter(Boolean);
	return candidates.find((p) => fs.existsSync(p)) ?? "tailscale"; // else rely on PATH
}

function run(file, args) {
	return new Promise((resolve) => {
		execFile(file, args, { timeout: 20000, windowsHide: true }, (error, stdout, stderr) => resolve({ error, stdout: String(stdout), stderr: String(stderr) }));
	});
}

function createPhoneRemote({ configFile, upstreamUrl, desktopSecret, log }) {
	const upstream = new URL(upstreamUrl);
	let config = loadConfig(configFile);
	let server = null;
	let key = null;
	let servedByTailscale = false;
	const misses = new Map();

	const deriveKey = () => { key = crypto.createHash("sha256").update(`learnharness-phone-gateway\0${config.password}`).digest(); };
	const sign = (s) => crypto.createHmac("sha256", key).update(s).digest("base64url");
	const sha = (s) => crypto.createHash("sha256").update(String(s)).digest();
	const safeEq = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
	const mint = () => { const exp = String(Date.now() + SESSION_MS); return `${exp}.${sign(exp)}`; };
	const valid = (token) => {
		if (!token) return false;
		const [exp, sig] = token.split(".");
		return Boolean(exp && sig) && safeEq(sig, sign(exp)) && Number(exp) > Date.now();
	};
	const cookieOf = (req) => {
		for (const part of (req.headers.cookie ?? "").split(";")) {
			const i = part.indexOf("=");
			if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
		}
	};
	const recent = (ip) => (misses.get(ip) ?? []).filter((t) => t > Date.now() - 900_000);
	const limited = (ip) => recent(ip).length >= 5;
	const miss = (ip) => misses.set(ip, [...recent(ip), Date.now()]);

	const loginPage = (error = "", next = "/") => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#111111"><title>LearnHarness</title>
<style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#111;color:#eee;font:16px system-ui,sans-serif}
form{width:min(320px,86vw);display:grid;gap:12px}h1{font-size:20px;margin:0 0 4px}
input,button{font:inherit;padding:12px;border-radius:10px;border:1px solid #444;background:#1c1c1c;color:#eee}
button{background:#eee;color:#111;border:0;font-weight:600}p{color:#f87171;margin:0;font-size:14px}</style></head>
<body><form method="post" action="/__login"><h1>LearnHarness</h1>
<input type="hidden" name="next" value="${next.replace(/[^\w\-./?=&%]/g, "")}">
<input type="password" name="password" placeholder="Phone password" autocomplete="current-password" required>
${error ? `<p>${error}</p>` : ""}<button>Unlock</button></form></body></html>`;

	const upstreamHeaders = (req) => {
		const h = { ...req.headers, host: upstream.host };
		delete h[SECRET_HEADER]; // never trust a client-supplied capability
		if (h.cookie) {
			h.cookie = h.cookie.split(";").filter((c) => c.trim().split("=")[0] !== COOKIE).join(";");
			if (!h.cookie) delete h.cookie;
		}
		if (h.origin) h.origin = upstream.origin; // already authenticated; present as same-origin
		delete h["sec-fetch-site"];
		delete h["x-forwarded-host"];
		h[SECRET_HEADER] = desktopSecret;
		return h;
	};

	const handler = async (req, res) => {
		const ip = req.socket.remoteAddress ?? "?";
		const url = new URL(req.url ?? "/", "http://gateway");
		if (url.pathname === "/__login") {
			if (req.method === "POST") {
				let body = "";
				for await (const chunk of req) {
					body += chunk;
					if (body.length > 4096) return res.writeHead(413).end();
				}
				const form = new URLSearchParams(body);
				const next = form.get("next") || "/";
				if (limited(ip)) return res.writeHead(429, { "content-type": "text/html" }).end(loginPage("Too many attempts. Try again later."));
				if (!safeEq(form.get("password") ?? "", config.password)) {
					miss(ip);
					return res.writeHead(401, { "content-type": "text/html" }).end(loginPage("Wrong password.", next));
				}
				const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
				return res.writeHead(303, {
					"set-cookie": `${COOKIE}=${mint()}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure}`,
					location: next.startsWith("/") && !next.startsWith("//") ? next : "/",
				}).end();
			}
			return res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(loginPage());
		}
		if (url.pathname === "/__ping") return res.writeHead(200, { "content-type": "application/json" }).end('{"learnharness":true}');
		if (!valid(cookieOf(req))) {
			if (req.method === "GET" && !url.pathname.startsWith("/api/") && (req.headers.accept ?? "").includes("text/html")) {
				return res.writeHead(303, { location: `/__login?next=${encodeURIComponent(url.pathname + url.search)}` }).end();
			}
			return res.writeHead(401, { "content-type": "application/json" }).end('{"error":"unauthorized"}');
		}
		const up = http.request({ host: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers: upstreamHeaders(req) }, (r) => {
			res.writeHead(r.statusCode ?? 502, r.headers);
			r.pipe(res); // streamed: SSE passes through unbuffered
		});
		up.on("error", () => {
			if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
			res.end("LearnHarness server is not reachable.");
		});
		res.on("close", () => up.destroy());
		req.pipe(up);
	};

	function listen() {
		return new Promise((resolve) => {
			deriveKey();
			server = http.createServer((req, res) => { handler(req, res).catch(() => res.destroy()); });
			server.on("upgrade", (req, socket, head) => {
				if (!valid(cookieOf(req))) return socket.destroy();
				const up = http.request({ host: upstream.hostname, port: upstream.port, method: req.method, path: req.url, headers: upstreamHeaders(req) });
				up.on("upgrade", (r, s, h) => {
					socket.write(`HTTP/1.1 101 Switching Protocols\r\n${Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`);
					if (h.length) socket.write(h);
					s.pipe(socket).pipe(s);
				});
				up.on("error", () => socket.destroy());
				up.end(head);
			});
			server.on("error", (e) => { log(`phone access: gateway failed (${e.code ?? e.message})`); server = null; resolve(false); });
			server.listen(GATEWAY_PORT, "127.0.0.1", () => { log(`phone access: gateway on 127.0.0.1:${GATEWAY_PORT}`); resolve(true); });
		});
	}

	async function tailscaleAddress() {
		const ts = findTailscale();
		const status = await run(ts, ["status", "--json"]);
		if (status.error) return { state: "not-installed" };
		try {
			const s = JSON.parse(status.stdout);
			if (s.BackendState !== "Running") return { state: "logged-out" };
			return { state: "ok", host: String(s.Self?.DNSName ?? "").replace(/\.$/, "") };
		} catch { return { state: "not-installed" }; }
	}

	async function exposeViaTailscale() {
		const info = await tailscaleAddress();
		if (info.state !== "ok" || !info.host) return info;
		const r = await run(findTailscale(), ["serve", "--bg", String(GATEWAY_PORT)]);
		if (r.error) {
			log(`phone access: tailscale serve failed: ${(r.stderr || r.error.message).slice(0, 300)}`);
			return { state: "serve-failed", detail: (r.stderr || r.stdout || r.error.message).trim() };
		}
		servedByTailscale = true;
		return { state: "ok", host: info.host, url: `https://${info.host}` };
	}

	return {
		/** Never throws: phone access failing must not stop the desktop app. */
		async start() {
			if (!config.enabled) return;
			try {
				if (await listen()) {
					const t = await exposeViaTailscale();
					log(`phone access: tailscale ${t.state}${t.url ? ` ${t.url}` : ""}`);
				}
			} catch (e) { log(`phone access: start failed: ${e?.message ?? e}`); }
		},
		async stop() {
			try { server?.close(); } catch { /* gone */ }
			server = null;
			if (servedByTailscale) {
				servedByTailscale = false;
				await run(findTailscale(), ["serve", "--https=443", "off"]);
			}
		},
		/** Snapshot for the "Phone Access…" dialog. */
		async info() {
			const t = server ? await exposeViaTailscale() : { state: "off" };
			return { enabled: config.enabled, running: Boolean(server), password: config.password, tailscale: t };
		},
		async setEnabled(on) {
			config = saveConfig(configFile, { ...config, enabled: on });
			if (on && !server) await this.start();
			if (!on) await this.stop();
		},
		async resetPassword() {
			config = saveConfig(configFile, { ...config, password: randomPassword() });
			deriveKey(); // old sessions stop validating immediately
		},
	};
}

module.exports = { createPhoneRemote, GATEWAY_PORT };
