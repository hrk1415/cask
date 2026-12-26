import { useCallback, useEffect, useRef, useState } from "react";
import { Check, GlassWater, Martini, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import {
  ApiError,
  DRINKS,
  fetchDrink,
  fetchPrimusStatus,
  type DrinkAttestation,
  type PrimusStatus,
} from "./lib/primus";

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

export default function App() {
  const [data, setData] = useState<DrinkAttestation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<PrimusStatus | null>(null);
  const [poured, setPoured] = useState<boolean[]>([]);
  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const [imageOk, setImageOk] = useState(true);
  const requestId = useRef(0);

  useEffect(() => {
    fetchPrimusStatus()
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);

  const load = useCallback(async (slug?: string, fresh = false) => {
    const ticket = ++requestId.current;
    setActiveSlug(slug ?? null);
    setLoading(true);
    setError(null);
    try {
      const next = await fetchDrink(slug, fresh);
      if (ticket === requestId.current) {
        setData(next);
        setPoured(new Array(next.recipe.ingredients.length).fill(false));
        setImageOk(true);
      }
    } catch (err) {
      if (ticket === requestId.current) {
        setError(err instanceof ApiError ? err.message : "Could not reach the attestor.");
      }
    } finally {
      if (ticket === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function togglePoured(index: number) {
    setPoured((prev) => prev.map((value, i) => (i === index ? !value : value)));
  }

  const attested = data?.verification?.valid === true;
  const pouredCount = poured.filter(Boolean).length;
  const total = data?.recipe.ingredients.length ?? 0;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <Martini size={19} />
          </span>
          <div>
            <h1>Cask</h1>
            <p>Attested cocktail recipes</p>
          </div>
        </div>
        <span className="primus-pill" title={status?.fallbackReason ?? "Primus zkTLS"}>
          <ShieldCheck size={14} aria-hidden="true" />
          {status?.networkConfigured && !status.fallbackReason
            ? "Primus Network"
            : "Primus zkTLS · demo attestor"}
        </span>
      </header>

      <main className="main">
        <section className="hero">
          <p className="eyebrow">Primus zkTLS · CocktailDB recipes</p>
          <h2>A recipe you can verify, sip by sip.</h2>
          <p className="lede">
            Cask&rsquo;s attestor pulls a recipe from TheCocktailDB and signs every ingredient,
            measure and instruction it read. Tick ingredients off as you pour — the proof stays
            attached to the card.
          </p>
        </section>

        <section className="menu-bar" role="group" aria-label="Cocktail menu">
          {DRINKS.map((drink) => (
            <button
              key={drink.slug}
              type="button"
              className={`drink-chip${data?.drink.slug === drink.slug ? " is-active" : ""}`}
              onClick={() => void load(drink.slug)}
              aria-pressed={data?.drink.slug === drink.slug}
            >
              {drink.name}
            </button>
          ))}
        </section>

        <section className="panel" aria-live="polite">
          {loading && !data && (
            <div className="state">
              <span className="spinner" aria-hidden="true" />
              <p>Attesting today&rsquo;s pour…</p>
            </div>
          )}

          {error && (
            <div className="state state-error" role="alert">
              <p className="state-title">Could not attest that recipe</p>
              <p className="state-detail">{error}</p>
              <button
                type="button"
                className="btn"
                onClick={() => void load(activeSlug ?? undefined, true)}
              >
                Try again
              </button>
            </div>
          )}

          {data && !error && (
            <>
              <div className="recipe-top">
                <div>
                  <div className="recipe-badges">
                    {data.isDaily && (
                      <span className="badge badge-daily">
                        <Sparkles size={12} aria-hidden="true" />
                        Daily pour
                      </span>
                    )}
                    <span className="badge">{data.recipe.category}</span>
                    <span className="badge">{data.recipe.alcoholic}</span>
                  </div>
                  <h3 className="recipe-name">{data.recipe.name}</h3>
                  <p className="recipe-glass">
                    <GlassWater size={15} aria-hidden="true" />
                    Served in a {data.recipe.glass.toLowerCase()}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn"
                  onClick={() => void load(data.drink.slug, true)}
                  disabled={loading}
                >
                  <RefreshCw size={14} className={loading ? "spin" : ""} aria-hidden="true" />
                  Fresh attestation
                </button>
              </div>

              <div className="recipe-grid">
                <div className="pour-visual">
                  {data.recipe.thumb && imageOk ? (
                    <img
                      className="pour-img"
                      src={data.recipe.thumb}
                      alt={`${data.recipe.name} served in a ${data.recipe.glass.toLowerCase()}`}
                      loading="lazy"
                      onError={() => setImageOk(false)}
                    />
                  ) : (
                    <span className="pour-fallback" aria-hidden="true">
                      <Martini size={56} />
                    </span>
                  )}
                  <span className="pour-caption">Attested recipe · {data.date}</span>
                </div>

                <div className="recipe-body">
                  <div className="ingredients-head">
                    <h4>Ingredients</h4>
                    <span className="pour-progress">
                      {pouredCount}/{total} poured
                    </span>
                  </div>
                  <div className="pour-track" role="presentation">
                    <span
                      className="pour-fill"
                      style={{ width: total ? `${(pouredCount / total) * 100}%` : "0%" }}
                    />
                  </div>

                  <ul className="ingredients">
                    {data.recipe.ingredients.map((ingredient, index) => {
                      const done = Boolean(poured[index]);
                      return (
                        <li key={`${ingredient.name}-${index}`}>
                          <button
                            type="button"
                            className={`ingredient${done ? " is-poured" : ""}`}
                            onClick={() => togglePoured(index)}
                            aria-pressed={done}
                          >
                            <span className="ingredient-check" aria-hidden="true">
                              {done && <Check size={13} />}
                            </span>
                            <span className="ingredient-name">{ingredient.name}</span>
                            <span className="ingredient-measure">
                              {ingredient.measure || "to taste"}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>

                  <div className="instructions">
                    <h4>Method</h4>
                    <p>{data.recipe.instructions}</p>
                  </div>
                </div>
              </div>

              <div className="proof">
                <div className="proof-head">
                  <span className={`seal${attested ? " is-valid" : ""}`}>
                    <ShieldCheck size={15} aria-hidden="true" />
                    {attested ? "Verified by Primus zkTLS" : "Verification failed"}
                  </span>
                  <span className="mode-tag" title={data.modeLabel}>
                    {data.mode === "primus-network" ? "Primus Network" : "Local demo attestor"}
                  </span>
                </div>
                <dl className="proof-grid">
                  <div>
                    <dt>Attestor</dt>
                    <dd title={data.attestorAddress}>{shortAddress(data.attestorAddress)}</dd>
                  </div>
                  <div>
                    <dt>Attested at</dt>
                    <dd>{new Date(data.attestation.timestamp).toLocaleTimeString()}</dd>
                  </div>
                  <div>
                    <dt>Source</dt>
                    <dd title={data.attestation.request.url}>thecocktaildb.com</dd>
                  </div>
                  <div>
                    <dt>Fields sealed</dt>
                    <dd>{Object.keys(JSON.parse(data.attestation.data)).length}</dd>
                  </div>
                </dl>
                <details className="proof-details">
                  <summary>Inspect the signed recipe</summary>
                  <pre>{JSON.stringify(JSON.parse(data.attestation.data), null, 2)}</pre>
                </details>
              </div>
            </>
          )}
        </section>

        <footer className="footnote">
          <span>Recipes from TheCocktailDB&rsquo;s public API, sealed server-side by the Primus zkTLS attestor.</span>
          <span>
            Developer: <strong>Hasinur</strong> · X:{" "}
            <a href="https://x.com/hasinur1995" target="_blank" rel="noreferrer noopener">
              @hasinur1995
            </a>{" "}
            · GitHub:{" "}
            <a href="https://github.com/hrk1415" target="_blank" rel="noreferrer noopener">
              github.com/hrk1415
            </a>
            {data ? ` · Cached ${new Date(data.cachedAt).toLocaleTimeString()}` : ""}
          </span>
        </footer>
      </main>
    </div>
  );
}
