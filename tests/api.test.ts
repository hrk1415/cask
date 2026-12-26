import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  DAY_MS,
  DRINKS,
  createPrimusServer,
  dailyDrink,
  findDrink,
  parseIngredients,
  type DrinkPayload,
} from "../server/api";
import { PrimusService } from "../server/primus";

const FIXED_NOW = 1_767_268_800_000;
let clock = FIXED_NOW;
const now = () => clock;
const HITS = { count: 0 };

let fixture: Server;
let fixtureUrl: string;
let primus: PrimusService;
let api: Server;
let apiUrl: string;

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function shutdown(server: Server): Promise<void> {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function get(pathname: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${apiUrl}${pathname}`, { headers: { accept: "application/json" } });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

beforeAll(async () => {
  fixture = createServer((req, res) => {
    HITS.count += 1;
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const name = (url.searchParams.get("s") ?? "").toLowerCase();
    const drink = DRINKS.find((item) => item.name.toLowerCase() === name);
    if (!drink || url.pathname !== "/search.php") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ drinks: null }));
      return;
    }
    const payload: Record<string, unknown> = {
      idDrink: String(10000 + drink.ingredients),
      strDrink: drink.name,
      strCategory: "Ordinary Drink",
      strAlcoholic: "Alcoholic",
      strGlass: "Highball glass",
      strInstructions: "Stir gently and serve over ice.",
      strDrinkThumb: "https://example.test/thumb.jpg",
    };
    for (let i = 1; i <= drink.ingredients; i += 1) {
      payload[`strIngredient${i}`] = `${drink.name} ingredient ${i}`;
      // The last measure is intentionally null to mirror real CocktailDB data.
      payload[`strMeasure${i}`] = i === drink.ingredients ? null : `${i} oz`;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ drinks: [payload] }));
  });
  fixtureUrl = await listen(fixture);
  primus = new PrimusService({ scope: "cask-test", now });
  api = createPrimusServer({
    primus,
    searchUrl: (drink) => `${fixtureUrl}/search.php?s=${encodeURIComponent(drink.name)}`,
    now,
  });
  apiUrl = await listen(api);
});

afterAll(async () => {
  await shutdown(api);
  await shutdown(fixture);
  await primus.close();
});

describe("cask helpers", () => {
  it("keeps a unique menu with ingredient counts", () => {
    expect(DRINKS).toHaveLength(12);
    expect(new Set(DRINKS.map((drink) => drink.slug)).size).toBe(12);
    expect(findDrink("old-fashioned")).toEqual({ slug: "old-fashioned", name: "Old Fashioned", ingredients: 4 });
    expect(findDrink("Mojito")?.name).toBe("Mojito");
    expect(findDrink("sangria")).toBeUndefined();
    for (const drink of DRINKS) {
      expect(drink.ingredients).toBeGreaterThanOrEqual(3);
      expect(drink.ingredients).toBeLessThanOrEqual(6);
    }
  });

  it("rotates the daily pour by UTC day", () => {
    expect(dailyDrink(0)).toMatchObject({ index: 0, drink: { slug: "mojito" } });
    expect(dailyDrink(DAY_MS - 1).index).toBe(0);
    expect(dailyDrink(DAY_MS).index).toBe(1);
    expect(dailyDrink(DAY_MS).drink.slug).toBe("margarita");
    expect(dailyDrink(-DAY_MS).index).toBe(DRINKS.length - 1);
    expect(dailyDrink(FIXED_NOW).drink).toEqual(DRINKS[Math.floor(FIXED_NOW / DAY_MS) % DRINKS.length]);
  });

  it("pairs ingredient and measure fields, skipping blanks and nulls", () => {
    expect(
      parseIngredients({
        ingredient1: "Light rum",
        measure1: "2-3 oz",
        ingredient2: "Lime",
        measure2: null,
        ingredient3: "",
        measure3: "1 oz",
        ingredient4: "  Mint  ",
        measure4: "  6 leaves ",
      }),
    ).toEqual([
      { name: "Light rum", measure: "2-3 oz" },
      { name: "Lime", measure: "" },
      { name: "Mint", measure: "6 leaves" },
    ]);
    expect(parseIngredients({})).toEqual([]);
  });
});

describe("GET /api/primus/drink", () => {
  it("attests the daily drink with every ingredient field", async () => {
    HITS.count = 0;
    const daily = dailyDrink(FIXED_NOW).drink;
    const res = await get("/api/primus/drink");
    expect(res.status).toBe(200);
    const body = res.body as DrinkPayload & {
      attestation: { data: string; signatures: string[]; request: { url: string; method: string } };
      verification: { valid: boolean; signer: string | null; signerKind: string };
    };
    expect(body.ok).toBe(true);
    expect(body.drink.slug).toBe(daily.slug);
    expect(body.isDaily).toBe(true);
    expect(body.date).toBe(new Date(FIXED_NOW).toISOString().slice(0, 10));
    expect(body.recipe.name).toBe(daily.name);
    expect(body.recipe.category).toBe("Ordinary Drink");
    expect(body.recipe.alcoholic).toBe("Alcoholic");
    expect(body.recipe.glass).toBe("Highball glass");
    expect(body.recipe.instructions).toBe("Stir gently and serve over ice.");
    expect(body.recipe.thumb).toBe("https://example.test/thumb.jpg");
    expect(body.recipe.ingredients).toHaveLength(daily.ingredients);
    expect(body.recipe.ingredients[0]).toEqual({ name: `${daily.name} ingredient 1`, measure: "1 oz" });
    expect(body.recipe.ingredients[daily.ingredients - 1]).toEqual({
      name: `${daily.name} ingredient ${daily.ingredients}`,
      measure: "",
    });
    expect(body.mode).toBe("local");
    expect(body.verification.valid).toBe(true);
    expect(body.verification.signerKind).toBe("local");
    expect(body.verification.signer).toBe(body.attestorAddress);
    expect(body.attestation.request.url).toBe(
      `${fixtureUrl}/search.php?s=${encodeURIComponent(daily.name)}`,
    );
    expect(body.attestation.signatures[0]).toMatch(/^0x[0-9a-f]{130}$/i);
    const signed = JSON.parse(body.attestation.data) as Record<string, unknown>;
    expect(Object.keys(signed)).toHaveLength(6 + daily.ingredients * 2);
    expect(signed.name).toBe(daily.name);
    expect(signed[`ingredient${daily.ingredients}`]).toBe(
      `${daily.name} ingredient ${daily.ingredients}`,
    );
    expect(signed[`measure${daily.ingredients}`]).toBeNull();
    expect(primus.verify(body.attestation as never).valid).toBe(true);
    expect(HITS.count).toBe(1);
  });

  it("serves menu drinks, caches them, and re-attests when fresh", async () => {
    HITS.count = 0;
    const negroni = (await get("/api/primus/drink?drink=negroni")).body as DrinkPayload;
    expect(negroni.drink.name).toBe("Negroni");
    expect(negroni.isDaily).toBe(false);
    expect(negroni.recipe.ingredients.map((item) => item.name)).toEqual([
      "Negroni ingredient 1",
      "Negroni ingredient 2",
      "Negroni ingredient 3",
    ]);
    expect((negroni.verification as { valid: boolean }).valid).toBe(true);
    expect(HITS.count).toBe(1);

    const cached = (await get("/api/primus/drink?drink=negroni")).body as DrinkPayload;
    expect(HITS.count).toBe(1);
    expect(JSON.stringify(cached.attestation)).toBe(JSON.stringify(negroni.attestation));

    clock += 1000;
    const fresh = (await get("/api/primus/drink?drink=negroni&fresh=1")).body as DrinkPayload;
    expect(HITS.count).toBe(2);
    expect(JSON.stringify(fresh.attestation)).not.toBe(JSON.stringify(negroni.attestation));
    expect((fresh.verification as { valid: boolean }).valid).toBe(true);
  });

  it("attests the largest recipe (Manhattan, six ingredients)", async () => {
    const body = (await get("/api/primus/drink?drink=manhattan")).body as DrinkPayload;
    expect(body.recipe.name).toBe("Manhattan");
    expect(body.recipe.ingredients).toHaveLength(6);
    expect(body.recipe.ingredients[5]).toEqual({ name: "Manhattan ingredient 6", measure: "" });
  });

  it("rejects unknown drinks without calling the upstream", async () => {
    HITS.count = 0;
    const res = await get("/api/primus/drink?drink=sangria");
    expect(res.status).toBe(404);
    expect((res.body as { error: { code: string } }).error.code).toBe("unknown_drink");
    expect(HITS.count).toBe(0);
  });

  it("rejects wrong methods and unknown endpoints", async () => {
    const post = await fetch(`${apiUrl}/api/primus/drink?drink=mojito`, { method: "POST" });
    expect(post.status).toBe(405);
    const unknown = await get("/api/nope");
    expect(unknown.status).toBe(404);
    expect((unknown.body as { error: { code: string } }).error.code).toBe("not_found");
  });
});
