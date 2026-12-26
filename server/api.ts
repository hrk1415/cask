/** Pure Node.js HTTP handler for Cask's Primus zkTLS API. Mounted on `/api`.
 *
 * Endpoints:
 *   GET /api/primus/status                      -> attestor mode & configuration
 *   GET /api/primus/drink?drink=<slug>&fresh=1  -> attested cocktail recipe
 */
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  AttestorError,
  createPrimusServiceFromEnv,
  PrimusService,
  type AttestOutcome,
} from "./primus";

export interface Drink {
  slug: string;
  name: string;
  /** How many ingredient/measure slots the recipe is guaranteed to fill. */
  ingredients: number;
}

export const DRINKS: Drink[] = [
  { slug: "mojito", name: "Mojito", ingredients: 5 },
  { slug: "margarita", name: "Margarita", ingredients: 4 },
  { slug: "martini", name: "Martini", ingredients: 3 },
  { slug: "negroni", name: "Negroni", ingredients: 3 },
  { slug: "daiquiri", name: "Daiquiri", ingredients: 3 },
  { slug: "old-fashioned", name: "Old Fashioned", ingredients: 4 },
  { slug: "manhattan", name: "Manhattan", ingredients: 6 },
  { slug: "moscow-mule", name: "Moscow Mule", ingredients: 3 },
  { slug: "cosmopolitan", name: "Cosmopolitan", ingredients: 4 },
  { slug: "whiskey-sour", name: "Whiskey Sour", ingredients: 5 },
  { slug: "mai-tai", name: "Mai Tai", ingredients: 5 },
  { slug: "espresso-martini", name: "Espresso Martini", ingredients: 3 },
];

export const DAY_MS = 86_400_000;
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export function findDrink(slug: string): Drink | undefined {
  const normalized = slug.trim().toLowerCase();
  return DRINKS.find((drink) => drink.slug === normalized);
}

/** The daily pour rotates through the curated menu by UTC day. */
export function dailyDrink(nowMs: number): { index: number; drink: Drink } {
  const day = Math.floor(nowMs / DAY_MS);
  const index = ((day % DRINKS.length) + DRINKS.length) % DRINKS.length;
  return { index, drink: DRINKS[index] };
}

export function searchUrlFor(drink: Drink): string {
  return `https://www.thecocktaildb.com/api/json/v1/1/search.php?s=${encodeURIComponent(drink.name)}`;
}

export interface Ingredient {
  name: string;
  measure: string;
}

/** Pair `ingredientN` / `measureN` fields from the attested data. */
export function parseIngredients(data: Record<string, unknown>): Ingredient[] {
  const pairs: Ingredient[] = [];
  for (let i = 1; i <= 15; i += 1) {
    const rawName = data[`ingredient${i}`];
    const name = typeof rawName === "string" ? rawName.trim() : "";
    if (!name) continue;
    const rawMeasure = data[`measure${i}`];
    const measure = typeof rawMeasure === "string" ? rawMeasure.trim() : "";
    pairs.push({ name, measure });
  }
  return pairs;
}

export interface Recipe {
  name: string;
  category: string;
  alcoholic: string;
  glass: string;
  instructions: string;
  thumb: string;
  ingredients: Ingredient[];
}

export interface DrinkPayload {
  ok: true;
  date: string;
  drink: Drink;
  isDaily: boolean;
  recipe: Recipe;
  attestation: unknown;
  verification: unknown;
  mode: "primus-network" | "local";
  modeLabel: string;
  attestorAddress: string;
  fallbackReason: string | null;
  cachedAt: string;
}

export interface PrimusApiHandlerOptions {
  primus?: PrimusService;
  /** Override the per-drink upstream URL (tests point this at a loopback fixture). */
  searchUrl?: (drink: Drink) => string;
  now?: () => number;
  ttlMs?: number;
}

export interface PrimusApiHandler {
  (req: IncomingMessage, res: ServerResponse): Promise<void>;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(payload, "utf8")),
    "cache-control": "no-store",
  });
  res.end(payload);
}

export function createPrimusApiHandler(options: PrimusApiHandlerOptions = {}): PrimusApiHandler {
  const primus = options.primus ?? createPrimusServiceFromEnv("cask");
  const searchUrl = options.searchUrl ?? searchUrlFor;
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? CACHE_TTL_MS;
  const cache = new Map<string, { expiresAt: number; payload: DrinkPayload }>();

  async function buildDrink(drink: Drink, dayMs: number, fresh: boolean): Promise<DrinkPayload> {
    const date = new Date(dayMs).toISOString().slice(0, 10);
    const cached = cache.get(drink.slug);
    if (!fresh && cached && cached.expiresAt > now() && cached.payload.date === date) {
      return cached.payload;
    }

    const resolves = [
      { keyName: "name", parseType: "json", parsePath: "$.drinks[0].strDrink" },
      { keyName: "category", parseType: "json", parsePath: "$.drinks[0].strCategory" },
      { keyName: "alcoholic", parseType: "json", parsePath: "$.drinks[0].strAlcoholic" },
      { keyName: "glass", parseType: "json", parsePath: "$.drinks[0].strGlass" },
      { keyName: "instructions", parseType: "json", parsePath: "$.drinks[0].strInstructions" },
      { keyName: "thumb", parseType: "json", parsePath: "$.drinks[0].strDrinkThumb" },
    ];
    for (let i = 1; i <= drink.ingredients; i += 1) {
      resolves.push(
        { keyName: `ingredient${i}`, parseType: "json", parsePath: `$.drinks[0].strIngredient${i}` },
        { keyName: `measure${i}`, parseType: "json", parsePath: `$.drinks[0].strMeasure${i}` },
      );
    }

    const outcome: AttestOutcome = await primus.attest({
      request: { url: searchUrl(drink), method: "GET", headers: { accept: "application/json" } },
      resolves,
      conditions: [[{ field: "name", op: "!=", value: "" }]],
      recipient: "0x00000000000000000000000000000000000000aa",
      additionParams: { app: "cask", purpose: "cocktail-recipe", drink: drink.slug },
    });

    const parsed = (() => {
      try {
        return JSON.parse(String(outcome.attestation.data ?? "{}")) as Record<string, unknown>;
      } catch {
        return {} as Record<string, unknown>;
      }
    })();

    const recipe: Recipe = {
      name: String(parsed.name ?? drink.name),
      category: String(parsed.category ?? ""),
      alcoholic: String(parsed.alcoholic ?? ""),
      glass: String(parsed.glass ?? ""),
      instructions: String(parsed.instructions ?? ""),
      thumb: String(parsed.thumb ?? ""),
      ingredients: parseIngredients(parsed),
    };

    const payload: DrinkPayload = {
      ok: true,
      date,
      drink,
      isDaily: dailyDrink(dayMs).drink.slug === drink.slug,
      recipe,
      attestation: outcome.attestation,
      verification: outcome.verification,
      mode: outcome.mode,
      modeLabel: outcome.modeLabel,
      attestorAddress: outcome.attestorAddress,
      fallbackReason: outcome.fallbackReason,
      cachedAt: new Date(now()).toISOString(),
    };
    cache.set(drink.slug, { expiresAt: now() + ttlMs, payload });
    return payload;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;

    if (pathname === "/api/primus/status") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: { code: "method_not_allowed", message: "Use GET." } });
        return;
      }
      sendJson(res, 200, primus.status());
      return;
    }

    if (pathname === "/api/primus/drink") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: { code: "method_not_allowed", message: "Use GET." } });
        return;
      }
      const dayMs = now();
      const requested = url.searchParams.get("drink");
      const drink =
        !requested || requested === "daily" ? dailyDrink(dayMs).drink : findDrink(requested);
      if (!drink) {
        sendJson(res, 404, {
          error: { code: "unknown_drink", message: "That cocktail is not on Cask's menu." },
        });
        return;
      }
      try {
        const fresh = url.searchParams.get("fresh") === "1";
        sendJson(res, 200, await buildDrink(drink, dayMs, fresh));
      } catch (error) {
        if (error instanceof AttestorError && error.code === "upstream_not_found") {
          sendJson(res, 404, {
            error: { code: "recipe_not_found", message: "The recipe database has no entry for that drink." },
          });
          return;
        }
        sendJson(res, 502, {
          error: {
            code: error instanceof AttestorError ? error.code : "attestation_failed",
            message:
              error instanceof Error ? error.message : "The recipe could not be attested.",
          },
        });
      }
      return;
    }

    if (pathname === "/api/primus/recipe-bundle") {
      if (req.method !== "GET") {
        sendJson(res, 405, { error: { code: "method_not_allowed", message: "Use GET." } });
        return;
      }
      const dayMs = now();
      const requested = url.searchParams.get("drink");
      const drink = !requested || requested === "daily" ? dailyDrink(dayMs).drink : findDrink(requested);
      if (!drink) {
        sendJson(res, 404, {
          error: { code: "unknown_drink", message: "That cocktail is not on Cask's menu." },
        });
        return;
      }
      try {
        const fresh = url.searchParams.get("fresh") === "1";
        const payload = await buildDrink(drink, dayMs, fresh);
        const recipeHash = createHash("sha256")
          .update(JSON.stringify(payload.recipe))
          .digest("hex");
        sendJson(res, 200, {
          ok: true,
          attMode: primus.attMode,
          sealedIngredientCount: payload.recipe.ingredients.length,
          recipeHash: `0x${recipeHash}`,
          drink: payload.drink,
          recipe: payload.recipe,
          attestation: payload.attestation,
          verification: payload.verification,
        });
      } catch (error) {
        sendJson(res, 502, {
          error: {
            code: error instanceof AttestorError ? error.code : "attestation_failed",
            message: error instanceof Error ? error.message : "Could not bundle recipe proof.",
          },
        });
      }
      return;
    }

    sendJson(res, 404, { error: { code: "not_found", message: "Unknown Primus API endpoint." } });
  }

  return Object.assign(handle, {
    close: async () => {
      await primus.close();
    },
  });
}

export function createPrimusServer(options: PrimusApiHandlerOptions = {}): ReturnType<typeof createServer> {
  const handle = createPrimusApiHandler(options);
  return createServer((req, res) => {
    void handle(req, res).catch(() => {
      if (!res.writableEnded) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "internal_error", message: "Internal server error." } }));
      }
    });
  });
}
