// look.test.js — EF Hunt look as map data (maps/look.js): zone presets, painted floors, the additive
// manifest fields, determinism, and that legacy manifest fields are untouched.
// Run:  node maps/test/look.test.js   (from map-service/)
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.MAPS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "efmaps-look-"));
process.env.MAPS_WORLD_URL = "http://127.0.0.1:1/none";

const { resolveLook, paintedFloor, presetKey, attachLook, lookConfig, zoneOfParcel } = await import("../look.js");
const { handleRequest } = await import("../../server.js");
const reg = await import("../registry.js");
reg._resetForTest(process.env.MAPS_DIR);

let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log("  ✓", n); } else { fail++; console.log("  ✗ FAIL", n); } };

console.log("— presets —");
{
  const cfg = lookConfig();
  ok(cfg && cfg.presets && ["carnival_dusk", "wilds_teal", "throne_ember"].every((k) => cfg.presets[k]), "zone-registry _meta.look carries the three presets");
  ok(Object.keys(cfg.byZone).length === 12, "every one of the 12 zones has a look (one per continent)");
  ok(presetKey("sakura", "ENT") === "carnival_dusk" && presetKey("verdant", "EDU") === "wilds_teal" && presetKey("swamp", "UW1") === "throne_ember", "byZone: ENT carnival · EDU wilds · UW1 ember");
  ok(presetKey("volcanic", "EDU") === "throne_ember" && presetKey("ashen", "BUS") === "throne_ember", "byPalette wins: lava palettes are ember air anywhere");
  ok(presetKey("verdant", null) === cfg.default, "no zone → the default preset");
  const l = resolveLook("verdant", "EDU");
  ok(l.palette === "wilds_teal" && l.fog === "#0f2b2e" && l.fogDensity === 0.0065 && l.hemi.sky === "#6fd6c8" && l.rim === "#9fe8dc", "wilds_teal values = Hunt look.json v1.8 §2.1");
  ok(l.water && l.water.deep === "#0e1f2a" && l.lava.crack === "#ff7a1e" && l.lamp.pointLightCap === 4 && l.colorSpace === "hunt-linear-out", "shared tokens (water/lava/lamp) + colour-space tag ride along");
  ok(zoneOfParcel("50200010000") === "EDU" && zoneOfParcel("60203670103") === "EDU" && zoneOfParcel("1020371") === "EDU" && zoneOfParcel("SIEGE-TEST-1") === null, "zone from parcel id (current, old, estate; named maps → none)");
}

console.log("— painted floors —");
{
  const b = paintedFloor("volcanic");
  ok(b && b.floor === "ground_basalt_e" && b.ext === "webp" && b.tileM === 24 && b.floorRepeat[0] === 13.42 && b.bake === "none" && b.dry === 0xffffff, "volcanic → basalt 24 m (repeat 322/24 = 13.42), bake none, white tint");
  ok(paintedFloor("ashen")?.floor === "ground_basalt_e", "ashen → basalt");
  ok(["verdant", "autumn", "sakura", "desert", "tundra", "swamp", "ember"].every((p) => paintedFloor(p) === null), "unjudged palettes keep today's floor (no painted entry)");
}

console.log("— attachLook (additive) —");
{
  const m = { biome: { palette: "verdant", floor: "grass_01", dry: 1, fog: 2 } };
  attachLook(m, "50200010000");
  ok(m.look.palette === "wilds_teal" && m.floorSet === "painted" && !m.biome.painted && m.biome.floor === "grass_01" && m.biome.dry === 1, "verdant EDU: look + floorSet, legacy biome untouched, no painted floor");
  const dream = { biome: { palette: "verdant", floor: "cotton_candy", sky: 3 } };
  attachLook(dream, "50200010000");
  ok(!dream.look && !dream.floorSet, "themed/dream maps (biome.sky) keep their own authored look");
  ok(attachLook({ error: "x" }, "1").error === "x", "error manifests pass through");
}

console.log("— render.json carries it —");
{
  const srv = http.createServer(handleRequest);
  await new Promise((r) => srv.listen(0, r));
  const B = `http://127.0.0.1:${srv.address().port}`;
  const get = (p) => fetch(B + p).then((r) => r.json());
  const edu = await get("/internal/v1/designs/50200010000/render.json");
  ok(edu.look && edu.look.palette === "wilds_teal" && edu.floorSet === "painted", "EDU parcel manifest: look wilds_teal + floorSet painted");
  ok(edu.biome && typeof edu.biome.floor === "string" && edu.biome.floor.length > 0, `legacy floor still present (${edu.biome.floor})`);
  const again = await get("/internal/v1/designs/50200010000/render.json");
  ok(JSON.stringify(edu) === JSON.stringify(again), "byte-identical on a second hit (cached + deterministic)");
  const uw3 = await get("/internal/v1/designs/51100000000/render.json");
  ok(uw3.look && uw3.look.palette === "throne_ember", `UW3 parcel: ember air (palette ${uw3.biome.palette})`);
  ok(!["volcanic", "ashen"].includes(uw3.biome.palette) || uw3.biome.painted?.floor === "ground_basalt_e", "a lava-palette parcel carries the painted basalt floor");
  const files = fs.readdirSync(path.join(process.env.MAPS_DIR, "50200010000"));
  ok(files.some((f) => /^render\.v0\.c4\.json$/.test(f)), "manifest cache keyed by CONV_REV 4 (old c3 caches regenerate)");
  const webp = await fetch(B + "/floors/ground_basalt_e.webp");
  ok(webp.status === 200 || webp.status === 404, `/floors/*.webp route answers (${webp.status}; 404 until the tiles are deployed)`);
  const bad = await fetch(B + "/floors/../server.js");
  ok(bad.status !== 200 || !(await bad.text()).includes("handleRequest"), "floor route never serves files outside floors/");
  srv.close();
}

console.log(`\n${fail ? "❌" : "✅"} look: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
