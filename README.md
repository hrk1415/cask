# Cask

Attested cocktail recipes with a pour checklist. Pick a drink from the curated menu (or let Cask pick the daily pour) and its server-side **Primus zkTLS** attestor pulls the recipe from TheCocktailDB, signing the name, category, alcoholic flag, glass, instructions, thumbnail and every ingredient/measure pair it read. Tick ingredients off as you pour — the proof stays attached to the card.

Local demo attestor works out of the box (no keys). Real Primus Network mode activates when `PRIMUS_APP_ID` + `PRIMUS_APP_SECRET` are configured.

## Run it

```bash
npm install
npm run dev        # http://localhost:5189 (Vite + /api mounted)
```

```bash
npm test           # 8 unit tests (menu/daily/ingredient parsing helpers + API handler)
npm run build      # tsc --noEmit && vite build -> dist/
npm start          # tsx server/serve.ts: built dist + API on :5189 (override with PORT)
npm run preview    # Vite preview of dist on :5189
```

## How it works

- **Curated menu** of 12 drinks, each with its expected ingredient count so the attestation asks for the right number of fields:

  | Slug | Drink | Ingredient slots |
  | --- | --- | --- |
  | `mojito` | Mojito | 5 |
  | `margarita` | Margarita | 4 |
  | `martini` | Martini | 3 |
  | `negroni` | Negroni | 3 |
  | `daiquiri` | Daiquiri | 3 |
  | `old-fashioned` | Old Fashioned | 4 |
  | `manhattan` | Manhattan | 6 |
  | `moscow-mule` | Moscow Mule | 3 |
  | `cosmopolitan` | Cosmopolitan | 4 |
  | `whiskey-sour` | Whiskey Sour | 5 |
  | `mai-tai` | Mai Tai | 5 |
  | `espresso-martini` | Espresso Martini | 3 |

- **Daily pour**: without `?drink=`, the API picks the drink for the current UTC day (`floor(now / 86,400,000) % 12`) and marks it `isDaily: true`. `?drink=daily` behaves the same; a specific slug gives `isDaily: true` only if it is today's pour. Unknown slugs return `404 unknown_drink` without contacting the upstream.
- **Upstream request**: `GET https://www.thecocktaildb.com/api/json/v1/1/search.php?s=<encoded name>` (JSON); the first drink in `drinks` is used.
- **Attested fields**: `name` ← `$.drinks[0].strDrink`, `category` ← `strCategory`, `alcoholic` ← `strAlcoholic`, `glass` ← `strGlass`, `instructions` ← `strInstructions`, `thumb` ← `strDrinkThumb`, then `ingredientN` ← `$.drinks[0].strIngredientN` and `measureN` ← `$.drinks[0].strMeasureN` for `N = 1..drink.ingredients`. Condition: `name != ""`.
- **Ingredient parsing** (`parseIngredients`): iterates `ingredient1..15`, skips blank/missing names, trims both strings, and turns null/non-string measures (TheCocktailDB often has `strMeasureN: null` on the last ingredient) into `""`; the UI renders an empty measure as “to taste”.
- **UI**: menu chips, daily/category/alcoholic badges, drink name, glass line, **Fresh attestation**, thumbnail image with a martini-glass fallback on load error, pour progress bar and checklist (each ingredient toggles a “poured” state with a line-through), method text, and the proof panel (attestor, attested-at, source, count of sealed fields, decoded signed JSON). Ingredient tick state is in-memory per loaded recipe.
- **Cache**: one attested recipe per drink slug for 24 hours (also keyed with the UTC date); `fresh=1` bypasses the cache and re-attests.
- **Errors**: `404 unknown_drink`, `404 recipe_not_found` (missing recipe surfaced as `upstream_not_found`), `502` with the attestor error code for other failures, `405` for non-GET, `404 not_found` for unknown endpoints.

## Primus zkTLS

| Endpoint | Purpose |
| --- | --- |
| `GET /api/primus/status` | Attestor scope, configured mode, strict flag, PADO addresses, fallback reason. |
| `GET /api/primus/drink?drink=<slug>&fresh=1` | Attested cocktail recipe (omit `drink` or use `daily` for today's pour). |

**Response shape**: `{ ok, date, drink: { slug, name, ingredients }, isDaily, recipe: { name, category, alcoholic, glass, instructions, thumb, ingredients: [{ name, measure }] }, attestation, verification, mode, modeLabel, attestorAddress, fallbackReason, cachedAt }`.

### Attestor modes

| Mode | When | Signer |
| --- | --- | --- |
| `local` | Default — no Primus credentials | Deterministic demo key derived from `keccak256("primus-local-demo-attestor:v1:cask")`; performs the real HTTPS fetch, JSONPath extraction and verification. |
| `primus-network` | `PRIMUS_APP_ID` + `PRIMUS_APP_SECRET` set | Real `@primuslabs/zktls-core-sdk`; signed by the PADO attestor address. |

Environment variables read by `createPrimusServiceFromEnv("cask")`:

| Variable | Meaning |
| --- | --- |
| `PRIMUS_APP_ID`, `PRIMUS_APP_SECRET` | Primus Network credentials; both required for network mode. |
| `PRIMUS_STRICT=1` | Disable fallback to the local attestor (network errors become HTTP 502). |
| `PRIMUS_ALGO_MODE` | `wasm` (default), `native` or `auto` for the SDK prover. |
| `PRIMUS_TIMEOUT_MS` | Attestation timeout in milliseconds (SDK default otherwise). |
| `PRIMUS_LOCAL_PRIVATE_KEY` | Optional EVM key for the local demo attestor (hex, with or without `0x`). |

Both modes use the same verification path (`verification.valid`, `signer`, `signerKind`); the top pill and proof panel label the signer as **Local demo attestor** or **Primus Network**.

## Project layout

```
server/
  primus.ts      Primus-format core: local + network attestors, ECDSA signing, verification
  api.ts         /api/primus/* handler (CocktailDB attestation, menu, ingredient parsing, cache)
  serve.ts       production server: dist/ + API on PORT (default 5189)
src/
  lib/primus.ts  typed client + DRINKS list for the UI
  App.tsx        menu bar, recipe card, pour checklist, proof panel
  styles.css     warm mahogany / amber-coral bar aesthetic
tests/
  api.test.ts    menu/daily/ingredient helper tests + handler tests against a loopback CocktailDB fixture
```

Recipe source: [TheCocktailDB](https://www.thecocktaildb.com/) public API (test key `1` in the URL path, no account required). No client-side persistence.
