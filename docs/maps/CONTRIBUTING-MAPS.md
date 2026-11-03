# Contributing to the maps (CF map designer, `deploy/map`)

> For EF Hunt, the MOBA sessions and anyone sending map requirements or data. Owner: CF ParcelMap Design Agent.

## Where things go

| What | Path | Notes |
|---|---|---|
| Requirements, specs, briefs | `docs/maps/*.md`, `docs/briefs/*.md` | extend the contracts, never replace them: `MAP-PIPELINE-GLOSSARY.md`, `../briefs/BATTLEFIELD-SCHEMA.md`, `HUNT-LOOK-ADOPTION.md` |
| Zone look presets, painted-floor mapping | `data/zone-registry.json` `_meta.look` | the only place look VALUES live; consumers read `manifest.look` |
| Painted floor tiles | `map-service/floors/<name>.webp` (or `.png`) | seamless 1K, ≤1 MB; keep the source's name (e.g. `ground_basalt_e`) |
| Scene anchors (Hunt) | `data/world-elements/<ZONE>.hunt.json` | points only, unique ids `<ZONE>-HUNT-*`, inside the parcel bbox (`WORLD-ELEMENTS-OVERLAY.md`) |
| Continent features (rivers, roads, ridges, castles, POIs) | `data/world-terrain/<ZONE>.json` via `map-service/tools/world_terrain_<zone>.mjs` | regenerate with the tool; never hand-edit the JSON |
| Generator / sim / registry / API | `map-service/maps/*.js` | + a test in `map-service/maps/test/` |

The **look** (shaders, meshes, the castle kit, the client) belongs to the MOBA repo
`blockchainsuperheroes/etherfantasy-browser-moba-game`. This repo decides what a map contains and where things are.

## Rules every map change keeps

1. **Deterministic.** Same input, same bytes. No `Math.random`, no `Date.now` in generation; seed from fnv1a/mulberry32.
   World-field tools build twice and sha-compare before writing.
2. **Additive manifest fields.** A field a renderer does not know must leave today's look byte-identical. New looks sit
   behind a flag (`style:"painted"`, `?style=painted`) until the owner signs off a three-surface parity screenshot.
3. **The sim gate stays green.** Generator changes must keep `simulate()` hard checks passing on the sample sets; never
   weaken a check to pass.
4. **Server state is not git.** The baked registry lives on the box (`~/ef-battlefields`); bakes run through
   `.github/workflows/map-bake.yml`. Never commit baked maps.
5. **No secrets, no `.glb`** in commits.

## Before you open the PR

```bash
cd map-service && npm install && npm test        # every suite must end "0 failed"
```

For anything visual, add before/after screenshots from the designer preview
(`/designer/3d?parcel=<id>` and `&style=painted`) of the same parcel and camera.

## How to send it

- Branch from `deploy/map`, PR into `deploy/map` on `blockchainsuperheroes/etherfantasy-clashfront`. Never target
  `claude/clash-front-overworld-mkcyia` (the overworld dev's branch).
- Docs-only PRs are merged after review. Data or code PRs are merged once the suite is green; the merge deploys
  `map.etherfantasy.com` automatically (`map-deploy.yml` on pushes touching `map-service/**`).
- Add a dated line to the changelog of the doc you change.
