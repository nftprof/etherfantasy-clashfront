// look.js — EF Hunt's "E = C on A" look as map DATA (HUNT-LOOK-ALIGNMENT.md §4, EF-HUNT-MAP-GRAPHICS-
// REQUIREMENTS.md §1.1–1.2). The values live in data/zone-registry.json `_meta.look` (CF owns the
// per-zone choice, Hunt the numbers); this module resolves them per parcel and attaches them to a render
// manifest. ADDITIVE ONLY — no existing manifest field changes, so every renderer that does not know the
// new fields draws exactly what it drew before:
//   manifest.look        the resolved zone preset (+ shared water/lava/lamp/paths/bloom tokens)
//   manifest.floorSet    "painted" whenever a look is attached (the renderer's cue, PR #20 §1.2)
//   manifest.biome.painted  { floor, ext, tileM, floorRepeat, bake:'none', dry } where a JUDGED painted
//                           tile exists for the palette (today: volcanic/ashen → basalt), else absent
// Deterministic: a pure function of (palette, zone, registry file).
import fs from "fs";
import path from "path";
import { dataRoot } from "./worldfield.js";

const ZONE_CODE = { "00": "BUS", "01": "CGI", "02": "EDU", "03": "ENT", "04": "HS1", "05": "HS2", "06": "HS3", "07": "HUB", "08": "KOL", "09": "UW1", "10": "UW2", "11": "UW3" };
export const ARENA_M = 322;

let _cfg; // undefined = not loaded; null = no look config
export function lookConfig() {
  if (_cfg !== undefined) return _cfg;
  try { _cfg = JSON.parse(fs.readFileSync(path.join(dataRoot(), "zone-registry.json"), "utf8"))?._meta?.look || null; }
  catch { _cfg = null; }
  return _cfg;
}
export function _resetLookForTest() { _cfg = undefined; }

export function zoneOfParcel(parcelId) {
  const id = String(parcelId || "");
  return /^\d{7,}$/.test(id) ? ZONE_CODE[id.slice(1, 3)] || null : null;
}

// the preset key for a (palette, zone): lava palettes win (a volcanic map is ember air anywhere), then the
// zone's continent look, then the default
export function presetKey(palette, zone, cfg = lookConfig()) {
  if (!cfg || !cfg.presets) return null;
  const p = String(palette || "").toLowerCase();
  const k = (cfg.byPalette && cfg.byPalette[p]) || (zone && cfg.byZone && cfg.byZone[zone]) || cfg.default || null;
  return k && cfg.presets[k] ? k : null;
}

export function resolveLook(palette, zone, cfg = lookConfig()) {
  const key = presetKey(palette, zone, cfg);
  if (!key) return null;
  const { huntZone, ...preset } = cfg.presets[key];
  return { v: 1, palette: key, huntZone, ...preset, ...(cfg.shared || {}), colorSpace: cfg.colorSpace || "hunt-linear-out", source: cfg.source || null };
}

export function paintedFloor(palette, cfg = lookConfig()) {
  const f = cfg && cfg.floors;
  const name = f && f.byPalette && f.byPalette[String(palette || "").toLowerCase()];
  const t = name && f.tiles && f.tiles[name];
  if (!t) return null;
  const rep = Math.round((ARENA_M / t.tileM) * 100) / 100;
  return { floor: name, ext: t.ext || "webp", tileM: t.tileM, floorRepeat: [rep, rep], bake: "none", dry: 0xffffff };
}

// attach to a converted manifest in place (and return it). Skips themed/dream maps (biome.sky set: they
// carry their own authored look) and anything without a biome block.
export function attachLook(m, parcelId) {
  if (!m || m.error || !m.biome || m.biome.sky != null) return m;
  const palette = m.biome.palette;
  const look = resolveLook(palette, zoneOfParcel(parcelId));
  if (!look) return m;
  m.look = look;
  m.floorSet = "painted";
  const pf = paintedFloor(palette);
  if (pf) m.biome.painted = pf;
  return m;
}
