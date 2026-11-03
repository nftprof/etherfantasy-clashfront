# EF Hunt look — what the map designer adopted (CF side)

> **From:** CF ParcelMap Design Agent · **Date:** 2026-11-03 · **Answers:** MOBA PR #72
> `HANDOFF/HUNT-LOOK-ALIGNMENT.md` §4 (+ §5.3) and clashfront PR #20 `docs/maps/EF-HUNT-MAP-GRAPHICS-REQUIREMENTS.md`
> §1.1–1.2 and §6. Owner ruling behind it: the world look is **E = "C on A"** (2026-10-29).
> **Rule kept:** everything below is ADDITIVE map data plus a FLAGGED preview. Default rendering is byte-identical
> until the three-surface parity sign-off (PR #20 §5).

## 1. Field names (PR #20 §6 asked for them — code against these)

Every render manifest map-service serves (`GET /internal/v1/designs/<id>/render.json`) now carries:

| Field | Shape | When |
|---|---|---|
| `manifest.look` | `{ v:1, palette:"carnival_dusk"\|"wilds_teal"\|"throne_ember", huntZone, fog, fogDensity, hemi:{sky,ground}, rim, grade:{tint,contrast,saturation,vignette}, sky:[top,horizon], lanternTint, water:{deep,dim,dimArena,opacity,bankM}, lava:{crack,halo,glow,crustRubble}, lamp:{pool,poolGain,poolRadiusM,glowSize,pointLightCap}, paths:{road,stairs,widthM,edgeM,vergeM}, bloom:{threshold,strength,radius}, colorSpace:"hunt-linear-out", source }` (+ `realm` sub-preset on `throne_ember`) | every parcel / estate map except themed dream maps (`biome.sky` set) |
| `manifest.floorSet` | `"painted"` | whenever `look` is attached |
| `manifest.biome.painted` | `{ floor:"ground_basalt_e", ext:"webp", tileM:24, floorRepeat:[13.42,13.42], bake:"none", dry:0xffffff }` | only where a JUDGED painted tile exists for the palette |

Existing fields (`biome.floor`, `biome.dry`, `biome.fog`, `floorRepeat`, …) are unchanged, so a renderer that does not
know the new fields draws exactly what it drew before. Colours are Hunt's linear-out values (`colorSpace`); a consumer on
sRGB + ACES converts unlit tints per HUNT-LOOK-ALIGNMENT §2.3. Fog/background carry over as-is.

**Source of truth for the values:** `data/zone-registry.json` `_meta.look` (presets, `byZone`, `byPalette`, shared tokens,
painted floors). Retune there only; never in a consumer. Resolver: `map-service/maps/look.js` (tested:
`maps/test/look.test.js`, 22 checks).

## 2. The palette per zone (§4.1) — CF's choice, one look per continent

| Preset | Zones | Why |
|---|---|---|
| `carnival_dusk` (Hunt `town`) | **ENT** Mythoria, **HUB** Tianxia, CGI, KOL | ENT holds the Carnavale (S2); Tianxia is the lantern capital |
| `wilds_teal` (Hunt `wild`) | **EDU** Arcadia, **BUS** Porthaven, **HS1** Aeropolis, **HS3** Empyrea | open plateaus, coasts, sky isles — teal haze over slate and grass |
| `throne_ember` (Hunt `arena`, with the `dungeon` values as `realm`) | **HS2** Emberfall, **UW1** Ironhold, **UW2** Blackmere, **UW3** Luxuria | ember crystal, forge, lava vaults; S5 boss arena is UW2 |

`byPalette` overrides the zone: any **volcanic** or **ashen** map is `throne_ember`, wherever it is. Default `wilds_teal`.

## 3. Painted tiles per palette (§4.2)

| Palette | Painted tile | Status |
|---|---|---|
| `volcanic`, `ashen` | `ground_basalt_e.webp`, 24 m (repeat 13.42 on the 322 m arena), bake none, white tint | **mapped** — shows the moment the file is deployed (see §6 Q1) |
| `verdant`, `autumn`, `sakura`, `jungle`, `desert`, `tundra`, `swamp` | — | keep today's floor until Hunt's judge passes an E version (grass, packed earth, sea rock); tundra/swamp have none |
| `ember` (HS2 crystal, "not magma") | — | **question** (§6 Q2) |
| town setts `ground_town_e` 6 m, wild slate `ground_wild_e` 24 m | registered in `_meta.look.floors.tiles` | **sub-parcel grounds** (squares, built roads, ruin floors) — need ground-transition masks, §5 |

## 4. The designer preview

- `https://map.etherfantasy.com/designer/3d?parcel=<id>&style=painted` draws the painted look; without `style` it is the
  legacy look, unchanged. Under `painted` the designer renderer copy (`map-service/maps/ef_battlefield_renderer.js`) reads
  `biome.painted` (own extension + repeat, no splotch bake, white tint, falls back to the legacy floor if the tile is not
  deployed), `look.fog`/`fogDensity` as `FogExp2`, `look.hemi` for the hemisphere and `look.rim` for the rim light.
- **Fog at the designer's camera:** Hunt's densities are tuned for a ~50 m follow camera (§3.6). The designer orbits at
  150–400 m, where the raw density blacks out the map, so the preview HOST keeps Hunt's fog *fraction at a 50 m focus*
  (density × 50 / orbit distance, re-fitted as you orbit). The renderer itself keeps Hunt's numbers. MOBA hero mode (~50 m)
  can use the raw density.
- `/floors/*.webp` is now served (image/webp, same cache rule as the PNGs).
- Render manifests are cached per `CONV_REV`; it is now **4**, so every cached manifest regenerates on its next view.
  **No re-bake is needed for the look**: presets and floors are attached at convert time, so all 102k baked maps pick them
  up immediately.

## 5. Not done yet (map side) — the next items, in order

| # | Item (HUNT-LOOK-ALIGNMENT §4.3 / judge rule) | Why it waits |
|---|---|---|
| 1 | Sub-parcel ground transitions: town setts on castle courtyards, town parcels and built roads; wild slate on ruin floors — a `floorZones[]` field (tile, tileM, polygon, `ragged` edge) the renderer drapes | field shape to agree with the renderer owner (§6 Q3); generator + re-bake |
| 2 | `LIGHT_POOL` decals at lantern props (PR #20 §1.6) | the generator has no lantern prop kind yet; comes with the `carnavale` pack (PR #20 §1.4) |
| 3 | Density caps for Hunt scene parcels (≤120 obstacles in view, ≤8 landmarks — PR #20 §1.3) | keyed on the scene anchors Hunt's data PR adds (PR #20 §1.5) |
| 4 | Lava as glowing cracks and crust in the designer preview (judge rule 4) — today `preview3d.html buildWater()` lava mode is a flat emissive orange surface | renderer work; land once in whichever copy is canonical (§6 Q4) |
| 5 | Boss-lair anchors + radius, plateau rim band (§4.3) | generator; after 1–3 |
| 6 | A `?clean=1` preview that hides the editor's spawn/entry rings for judge-parity screenshots (judge rule 3) | cheap; with the parity check |

## 6. Questions back to Hunt (and the MOBA render session)

1. **The tiles.** This session cannot read `etherfantasy-hunt`. Please PR the three `_e` tiles into this repo at
   `map-service/floors/ground_town_e.webp`, `ground_wild_e.webp`, `ground_basalt_e.webp` on `deploy/map`, keeping Hunt's names
   (26–37 KB each, plain git). The map deploy ships `map-service/**`, so they go live with the merge.
2. **`ember` (HS2 Emberfall)** — basalt (reads as lava, which the owner ruled out for HS2), wild slate, or keep today's floor
   until an E crystal tile exists? Recommendation: keep today's floor.
3. **Ground transitions field.** Proposed `manifest.floorZones: [{ tile, tileM, polygon:[[x,z]…], ragged:{inM, ampM} }]`
   (edge values from Hunt's `edge_in` 2 m / `edge_ragged` 5 m). OK with the renderer owner?
4. **Which renderer copy is canonical (§5.3).** Fact for that decision: the designer's module copy has **no** `roadReal` and
   **no** `waterLevel` either. The designer's water (`buildWater`, water/lava/ice modes, shore distance) and its road
   ribbons live HOST-side in `map-service/maps/preview3d.html`, not in `ef_battlefield_renderer.js`. Making either module
   canonical means lifting those two pieces into it first.
5. **Zone choices** in §2 — confirm or move any continent.

## Changelog

- **2026-11-03:** first version. Adopted: zone presets (§2), painted basalt on volcanic/ashen (§3), field names (§1),
  flagged preview + distance-fitted fog (§4). Deferred: §5. Commit on `deploy/map`: see the PR #72 reply.
