// server.js — the standalone CF map-service HTTP process (map.etherfantasy.com upstream).
//
// The map system was originally mounted INTO the MOBA lobby via `if (mapsApi(req,res)) return;`.
// On the CF side it runs as its OWN small Node process so nginx can `proxy_pass` map.etherfantasy.com
// straight at it — no lobby coupling, and it can be brought up / restarted without touching the
// live game (cf :8130) or the map-maker lobby (:8090). See DEPLOY.md for the pm2 + proxy_pass repoint.
//
// Layering (keeps maps/api.js a PRISTINE mirror of the MOBA repo — re-pull stays clean):
//   • maps/api.js  — the unchanged map API (designer, registry, prompt/regenerate/freeze).
//   • THIS file    — CF-only glue: the gallery landing page, a same-origin owners passthrough
//                    (so the gallery can filter "my land" without a cross-origin fetch to CF),
//                    /healthz, and the HTTP listener. No map logic lives here.
//
// Env: MAPS_PORT (default 8150; :8140 is cf-battle-api), MAPS_HOST (default 127.0.0.1 — nginx fronts TLS),
//      MAPS_OWNERS_URL (owner feed; default CF's /api/land-owners), plus everything maps/api.js
//      reads (MAPS_WORLD_URL, MAPS_DIR, PG_APP_KEY, MAPS_API_TOKEN, MAPS_LLM_*).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mapsApi } from "./maps/api.js";
import * as reg from "./maps/registry.js";
import { toBattlefieldA1 } from "./maps/command_converter.js";
import { dataRoot } from "./maps/worldfield.js";
import { GEN_VERSION } from "./maps/generate.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// NB: :8140 is taken by cf-battle-api on the shared box; the map service uses :8150.
const PORT = Number(process.env.MAPS_PORT || 8150);
const HOST = process.env.MAPS_HOST || "127.0.0.1";

// Owner feed URL — env, or ~/.ef_maps_owners_url (the file the box already uses), or CF's default.
const ownersUrl = () => {
  if (process.env.MAPS_OWNERS_URL) return process.env.MAPS_OWNERS_URL;
  try { const f = fs.readFileSync(`${process.env.HOME || ""}/.ef_maps_owners_url`, "utf8").trim(); if (f) return f; } catch { /* not set */ }
  return "https://cf.etherfantasy.com/api/land-owners";
};

// Same-origin owners passthrough for the gallery. Normalizes CF's `{owners:{parcelId:username}}`
// (or a `[{parcelId,owner}]` array) to a flat `{parcelId: username}` map. Cached 5 min; a dead
// feed relays `{}` (gallery degrades to "all maps" — never errors). The map service and CF run on
// the same box, so this is a localhost hop; the browser never touches CF's origin (no CORS dance).
let _owners = { at: 0, map: {} };
async function ownersMap() {
  if (Date.now() - _owners.at < 300_000) return _owners.map;
  try {
    const d = await fetch(ownersUrl(), { signal: AbortSignal.timeout(6000) }).then((r) => r.json());
    const src = d.owners || d, out = {};
    if (Array.isArray(src)) for (const o of src) out[String(o.parcelId)] = String(o.owner ?? o.username ?? "");
    else for (const [k, v] of Object.entries(src)) out[String(k)] = String(v);
    _owners = { at: Date.now(), map: out };
  } catch { _owners.at = Date.now() - 240_000; } // retry in ~1 min, don't hammer
  return _owners.map;
}

// A1 command-map producer: current (or ?v=N) raster artifact → toBattlefieldA1, cached per
// parcelId+designVersion (immutable). Lazily generates v0 (square fallback) so a first hit works,
// mirroring render.json. Never throws to the socket — errors → JSON 4xx/5xx.
const _cmdCache = new Map(); // `${parcelId}:${v}` → A1 object
function commandJson(req, res, parcelId) {
  try {
    const u = new URL(req.url, "http://x");
    const vq = u.searchParams.get("v");
    let row = reg.getRow(parcelId);
    if (!row && vq == null) { try { reg.ensureDesign({ parcelId: String(parcelId) }); row = reg.getRow(parcelId); } catch { /* fall through */ } }
    const v = vq != null ? Number(vq) : row?.designVersion;
    if (v == null) { res.writeHead(404, { "content-type": "application/json", "access-control-allow-origin": "*" }); return res.end('{"ok":false,"error":"no_design"}'); }
    const key = `${parcelId}:${v}`;
    let a1 = _cmdCache.get(key);
    if (!a1) {
      const art = reg.readArtifact(parcelId, v);
      if (!art) { res.writeHead(404, { "content-type": "application/json", "access-control-allow-origin": "*" }); return res.end('{"ok":false,"error":"no_design"}'); }
      a1 = toBattlefieldA1(art);
      if (_cmdCache.size > 2000) _cmdCache.clear();
      _cmdCache.set(key, a1);
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "public,max-age=31536000,immutable", "access-control-allow-origin": "*" });
    res.end(JSON.stringify(a1));
  } catch (e) {
    res.writeHead(500, { "content-type": "application/json", "access-control-allow-origin": "*" });
    res.end(JSON.stringify({ ok: false, error: String(e && e.message || e) }));
  }
}

// (Example maps retired — owner 2026-07-18: "we no longer need example maps". Every parcel now
//  seeds a real design lazily; the picker lists actual land, not bundled samples.)
const jsonRes = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*" }); res.end(JSON.stringify(obj)); };

const sendFile = (res, file, type) => {
  fs.readFile(path.join(__dirname, file), (e, buf) => {
    if (e) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "content-type": type, "cache-control": "no-cache" });
    res.end(buf);
  });
};

// static assets with validators + byte ranges (overhaul E5): ETag/304 for /ui and /media, and HTTP
// Range → 206 so Safari/iOS can play the landing videos (it refuses video without range support).
function serveStatic(req, res, abs, type, cache) {
  fs.stat(abs, (e, st) => {
    if (e || !st.isFile()) { res.writeHead(404); return res.end("not found"); }
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const base = { "content-type": type, "cache-control": cache, etag, "accept-ranges": "bytes" };
    if (req.headers["if-none-match"] === etag) { res.writeHead(304, base); return res.end(); }
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    if (m && (m[1] || m[2])) {
      let a = m[1] ? +m[1] : Math.max(0, st.size - +m[2]), b = m[1] && m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
      if (a > b || a >= st.size) { res.writeHead(416, { "content-range": `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...base, "content-range": `bytes ${a}-${b}/${st.size}`, "content-length": b - a + 1 });
      if (req.method === "HEAD") return res.end();
      return fs.createReadStream(abs, { start: a, end: b }).pipe(res);
    }
    res.writeHead(200, { ...base, "content-length": st.size });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(abs).pipe(res);
  });
}

export function handleRequest(req, res) {
  res._gz = /\bgzip\b/.test(req.headers["accept-encoding"] || "");
  const [p] = req.url.split("?");

  if (p === "/healthz" || p === "/health") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("ok"); }

  // build stamp — which code+data this box actually runs (deploy writes BUILD; repo checkouts say dev).
  // The 3D preview shows it in the HUD so "is the fix live?" is answerable at a glance.
  if (p === "/internal/v1/version") {
    let build = "dev"; try { build = fs.readFileSync(path.join(__dirname, "BUILD"), "utf8").trim(); } catch {}
    let dataOk = false; try { dataOk = fs.existsSync(path.join(dataRoot(), "hexagon-city-source/l3")); } catch {}
    return jsonRes(res, 200, { ok: true, build, genVersion: GEN_VERSION, dataRoot: dataOk ? "present" : "MISSING" });
  }

  // the designer IS the entry now (owner 2026-07-18 — gallery/example maps retired). Redirect legacy paths.
  // public front door (overhaul A3): the landing page explains what this is, why own land, how to get it.
  if (p === "/" || p === "/welcome") return sendFile(res, "maps/landing.html", "text/html; charset=utf-8");
  if (p === "/gallery" || p === "/gallery/") { res.writeHead(302, { location: "/" }); return res.end(); }

  // Nine-layer render assets (pristine mirrors of the MOBA repo — the UNIFIED shared renderer
  // shared/ef_battlefield_renderer.js + floors/*.png). The 3D preview loads the module and the
  // module fetches its biome floor texture from /floors/. Floors = content-stable art → long cache.
  // /ef_battlefield.js = the pre-unification module (served from the .bak) — ?legacyRenderer=1
  // rollback path per the switchover protocol; remove after soak.
  if (p === "/ef_battlefield_renderer.js") return sendFile(res, "maps/ef_battlefield_renderer.js", "application/javascript");
  // vendored three.js (r128) — the designer no longer depends on a CDN (blocked in sandboxes,
  // a single point of failure in prod). Same files jsdelivr served; version-locked.
  {
    const vd = /^\/vendor\/([a-zA-Z0-9._-]+\.js)$/.exec(p);
    if (vd) return sendFile(res, "vendor/" + vd[1], "application/javascript");
  }
  if (p === "/ef_battlefield.js") return sendFile(res, "maps/ef_battlefield.js.bak", "application/javascript");
  {
    // shared design system (overhaul A2): /ui/theme.css + /ui/shell.js — every page's chrome
    const ui = /^\/ui\/([a-zA-Z0-9._-]+\.(css|js|svg))$/.exec(p);
    if (ui) return serveStatic(req, res, path.join(__dirname, "ui", ui[1]), { css: "text/css; charset=utf-8", js: "application/javascript; charset=utf-8", svg: "image/svg+xml" }[ui[2]], "public,max-age=300");
    // landing media (overhaul B2): showcase video + posters. Content-stable → long cache.
    const md = /^\/media\/((?:continents\/|mosaics\/)?[a-zA-Z0-9._-]+\.(webm|mp4|jpg|jpeg|png|webp))$/.exec(p);
    if (md) {
      const type = { webm: "video/webm", mp4: "video/mp4", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" }[md[2]];
      return serveStatic(req, res, path.join(__dirname, "media", md[1]), type, "public,max-age=86400");
    }
  }
  {
    // 🕹→📱 Clash Lands AR terrains — the shared EF drop the AR pet game fetches (glb / json /
    // height.png / manifest.json). CORS-open, cached. Built by tools/build_ar_terrains.mjs +
    // tools/export_ar_glb.mjs, shipped from data/cf-maps/ar-terrains/.
    const ar = /^\/clash-lands\/terrains\/([a-zA-Z0-9._-]+\.(glb|json|png))$/.exec(p);
    if (ar) {
      const type = ar[1].endsWith(".glb") ? "model/gltf-binary" : ar[1].endsWith(".png") ? "image/png" : "application/json";
      return fs.readFile(path.join(dataRoot(), "cf-maps/ar-terrains", ar[1]), (e, buf) => {
        if (e) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { "content-type": type, "cache-control": "public,max-age=3600", "access-control-allow-origin": "*" });
        res.end(buf);
      });
    }
  }
  {
    const fl = /^\/floors\/([a-z0-9_]+\.(png|webp))$/.exec(p);   // .webp = EF Hunt painted tiles (2026-11-03)
    if (fl) {
      return fs.readFile(path.join(__dirname, "floors", fl[1]), (e, buf) => {
        if (e) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { "content-type": fl[2] === "webp" ? "image/webp" : "image/png", "cache-control": "public,max-age=604800", "access-control-allow-origin": "*" });
        res.end(buf);
      });
    }
  }

  // A1 command-view battlefield for a parcel (raster registry artifact → §3 converter). This is the
  // vector map CF's command view + the MOBA loader consume (docs/briefs/BATTLEFIELD-SCHEMA.md). The
  // bridge/match server (or CF's per-parcel loader) pulls it per battle; public + cached per version.
  // GET /internal/v1/designs/<parcelId>/command.json[?v=N]
  {
    const m = /^\/internal\/v1\/designs\/([^/]+)\/command\.json$/.exec(p);
    if (m) { commandJson(req, res, decodeURIComponent(m[1])); return; }
  }

  // everything else → the map API (designer, registry, prompt/regenerate/freeze, thumbs, render.json)
  if (mapsApi(req, res)) return;

  // browsers get a styled page (polish R1); API clients and assets keep the plain 404
  if (req.method === "GET" && /text\/html/.test(req.headers.accept || "") && !p.startsWith("/internal/"))
    return fs.readFile(path.join(__dirname, "maps", "404.html"), (e, buf) => {
      res.writeHead(404, { "content-type": e ? "text/plain" : "text/html; charset=utf-8", "cache-control": "no-cache" }); res.end(e ? "not found" : buf); });
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
}

export const createMapServer = () => http.createServer(handleRequest);

// Listen only when run as the entrypoint (tests import handleRequest without binding a port).
// Under pm2 FORK mode the entry is pm2's ProcessContainerFork wrapper, not this file — pm2 exposes
// the real script path in `pm_exec_path`. Fall back to argv[1] for a direct `node server.js`.
const entry = process.env["pm_exec_path"] || process.argv[1] || "";
const isMain = import.meta.url === `file://${entry}`;
if (isMain) {
  // Seed the committed SIEGE-TEST-1 siege map into the registry at boot (owner review + the MOBA
  // siege-mechanics test — docs/briefs/SIEGE-MECHANICS-SPEC.md). Idempotent; adopt = OWNER_FROZEN
  // so the self-heal reseeder never replaces the hand-authored arena. Candidates cover the box
  // layout (map-service/data, shipped by the map-service rsync) and the repo layout.
  try {
    // adoptArtifact is version-idempotent (same/older version = no-op, newer = replace), so we
    // always offer the committed artifact — a rebuilt siege map supersedes the box copy at boot.
    // adoptArtifact is genVersion-aware (a newer generator ALWAYS wins). Adopt EVERY candidate — do
    // NOT break on the first — so a stale committed copy can never shadow the fresh one: whichever
    // has the highest genVersion becomes current. (Bug 2026-08-25: a v12 map-service/data copy was
    // checked first + broke the loop → the designer seeded the old castle despite v26 in moba-maps.)
    // moba-maps/ is the make_siege_test SOURCE OF TRUTH, so it's listed first.
    for (const p of [
      path.join(dataRoot(), "moba-maps/siege-test.artifact.json"),
      path.join(__dirname, "data/moba-maps/siege-test.artifact.json"),
      path.join(dataRoot(), "siege-test.artifact.json"),
      path.join(__dirname, "data/siege-test.artifact.json"),
    ]) {
      try {
        const art = JSON.parse(fs.readFileSync(p, "utf8"));
        const row = reg.adoptArtifact("SIEGE-TEST-1", art);
        console.log(`[map-service] siege-test seed: candidate gen${art?.meta?.genVersion ?? "?"} v${art?.meta?.designVersion ?? 0} from ${p} → current gen${row.genVersion ?? "?"} v${row.designVersion}`);
      } catch { /* next candidate */ }
    }
  } catch (e) { console.warn("[map-service] siege-test seed skipped:", e && e.message); }
  const srv = createMapServer();
  srv.on("error", (e) => {
    // fail LOUDLY on a port clash so a misconfigured port never silently 404s behind nginx
    // eslint-disable-next-line no-console
    console.error(`[map-service] FATAL: cannot bind ${HOST}:${PORT} — ${e && e.code === "EADDRINUSE" ? "port already in use (pick a free MAPS_PORT; :8140 is cf-battle-api)" : (e && e.message)}`);
    process.exit(1);
  });
  srv.listen(PORT, HOST, () => {
    // eslint-disable-next-line no-console
    console.log(`[map-service] listening on http://${HOST}:${PORT}  (gallery / · designer /designer · api /internal/v1/*)`);
  });
}
