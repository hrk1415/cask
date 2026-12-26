/** Client-side access to Cask's Primus zkTLS API. */

export interface Drink {
  slug: string;
  name: string;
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

export interface Ingredient {
  name: string;
  measure: string;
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

export interface PrimusStatus {
  scope: string;
  networkConfigured: boolean;
  strict: boolean;
  algoMode: "auto" | "native" | "wasm";
  localAttestorAddress: string;
  padoAddress: string;
  padoTestAddress: string;
  fallbackReason: string | null;
}

export interface DrinkAttestation {
  ok: true;
  date: string;
  drink: Drink;
  isDaily: boolean;
  recipe: Recipe;
  attestation: {
    data: string;
    timestamp: number;
    signatures: string[];
    request: { url: string; method: string };
    additionParams: string;
  };
  verification: { valid: boolean; signer?: string | null };
  mode: "primus-network" | "local";
  modeLabel: string;
  attestorAddress: string;
  fallbackReason: string | null;
  cachedAt: string;
}

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(pathname: string): Promise<T> {
  const response = await fetch(pathname, { headers: { Accept: "application/json" } });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // handled below
  }
  if (!response.ok) {
    const record = (body && typeof body === "object" ? body : {}) as {
      error?: { code?: string; message?: string };
    };
    throw new ApiError(
      response.status,
      record.error?.code ?? "request_failed",
      record.error?.message ?? `Request failed with HTTP ${response.status}`,
    );
  }
  return body as T;
}

export function fetchPrimusStatus(): Promise<PrimusStatus> {
  return requestJson<PrimusStatus>("/api/primus/status");
}

export function fetchDrink(drink?: string, fresh = false): Promise<DrinkAttestation> {
  const query = new URLSearchParams();
  if (drink) query.set("drink", drink);
  if (fresh) query.set("fresh", "1");
  const suffix = query.toString();
  return requestJson<DrinkAttestation>(`/api/primus/drink${suffix ? `?${suffix}` : ""}`);
}
