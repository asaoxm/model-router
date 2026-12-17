import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { GatewayError, errorResponseBody } from "../core/errors";
import type { BenchStore } from "../bench/core/storage";
import type { ProfileIndex } from "../research/index";
import { CATEGORIES, type Category } from "../research/types";

/**
 * "Do the claims hold?" API. The research artifact labels each category affinity
 * with an evidence level (A measured, B third-party, C inherited prior, D none).
 * This route exposes those claims next to any locally measured benchmark scores,
 * so the console can say what is actually supported.
 */

const EVIDENCE: Record<0 | 1 | 2 | 3, "A" | "B" | "C" | "D"> = { 0: "D", 1: "C", 2: "B", 3: "A" };

export interface ClaimsDeps {
  /** Read lazily: the runtime assigns the index after the app is created. */
  research: () => ProfileIndex | null;
  store: BenchStore;
}

interface RunSummaryLike {
  candidates?: Array<{ label: string; score: number | null }>;
}

function isCategory(value: string): value is Category {
  return (CATEGORIES as readonly string[]).includes(value);
}

export function createClaimsApi(deps: ClaimsDeps): Hono {
  const app = new Hono();

  app.get("/claims", async (c) => {
    const requested = c.req.query("category") ?? "code";
    if (!isCategory(requested)) {
      throw GatewayError.badRequest(`Unknown category "${requested}".`);
    }
    const index = deps.research();
    if (!index) {
      throw new GatewayError(
        "not_configured",
        "The research index is not loaded, so there are no claims to check on this runtime.",
        503,
      );
    }

    const limitRaw = Number(c.req.query("limit") ?? 100);
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 500) : 100;

    // Local results, keyed by the candidate label the summary stores (model id).
    const measured = new Map<string, { runs: number; total: number; count: number }>();
    for (const run of await deps.store.listRuns()) {
      if (run.status !== "completed" || !run.summary) continue;
      const summary = run.summary as RunSummaryLike;
      for (const candidate of summary.candidates ?? []) {
        if (typeof candidate.score !== "number") continue;
        const entry = measured.get(candidate.label) ?? { runs: 0, total: 0, count: 0 };
        entry.runs += 1;
        entry.total += candidate.score;
        entry.count += 1;
        measured.set(candidate.label, entry);
      }
    }

    const evidenceCounts: Record<"A" | "B" | "C" | "D" | "none", number> = { A: 0, B: 0, C: 0, D: 0, none: 0 };
    const models = index.list().map((entry) => {
      const claim = entry.categories[requested];
      const evidence = claim ? EVIDENCE[claim[1]] : null;
      evidenceCounts[evidence ?? "none"] += 1;
      const local = measured.get(entry.id);
      return {
        id: entry.id,
        tier: entry.tier,
        affinity: claim?.[0] ?? null,
        evidence,
        measured: local ? { runs: local.runs, score: local.total / local.count } : null,
      };
    });

    // Strongest claims first, then the ones backed by local measurements.
    models.sort((a, b) => {
      if (b.affinity !== a.affinity) return (b.affinity ?? -1) - (a.affinity ?? -1);
      return a.id.localeCompare(b.id);
    });

    const measuredLocally = models.filter((model) => model.measured).length;
    const supported = evidenceCounts.A + evidenceCounts.B;

    return c.json({
      category: requested,
      version: index.version,
      generatedAt: index.generatedAt,
      total: models.length,
      shown: Math.min(limit, models.length),
      evidence: evidenceCounts,
      measuredLocally,
      supported,
      note:
        supported === 0
          ? "No claim in this category rests on measured evidence; every score is a labelled prior."
          : `${supported} of ${models.length} claims rest on measured evidence. A/B are measured, C/D are priors.`,
      models: models.slice(0, limit),
    });
  });

  // The router is usable on its own (and in tests), so it formats its own errors.
  app.onError((error, c) => {
    const { status, body } = errorResponseBody(error);
    return c.json(body, status as ContentfulStatusCode);
  });

  return app;
}
