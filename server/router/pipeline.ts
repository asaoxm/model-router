import { z } from "zod";
import { quantizationSchema } from "../catalog/schema";

/**
 * Compatibility surface for the router.
 *
 * The stages live in `stages.ts` and the composition in `plan.ts`; this module
 * keeps the long-standing import path (`providerPreferencesSchema`, `planRoute`)
 * working for the gateway, the console API and the existing tests.
 */

export const providerSortSchema = z.enum(["price", "throughput", "latency"]);

/**
 * OpenRouter also allows percentile objects here. We only store EWMAs, so we
 * reject the object form rather than accepting and silently ignoring it.
 */
const performancePreferenceSchema = z
  .union([z.number().positive(), z.record(z.string(), z.number())])
  .transform((value, ctx) => {
    if (typeof value === "number") return value;
    ctx.addIssue({
      code: "custom",
      message: "Percentile objects are not supported; pass a single number.",
    });
    return z.NEVER;
  });

export const providerPreferencesSchema = z
  .object({
  order: z.array(z.string()).optional(),
  only: z.array(z.string()).optional(),
  ignore: z.array(z.string()).optional(),
  allow_fallbacks: z.boolean().optional(),
  require_parameters: z.boolean().optional(),
  data_collection: z.enum(["allow", "deny"]).optional(),
  zdr: z.boolean().optional(),
  quantizations: z.array(quantizationSchema).optional(),
  max_price: z
    .object({ prompt: z.number().min(0).optional(), completion: z.number().min(0).optional() })
    .optional(),
  sort: z
    .union([
      providerSortSchema,
      z.object({ by: providerSortSchema, partition: z.enum(["model", "none"]).optional() }).strict(),
    ])
    .optional(),
  /** Soft hints: endpoints that miss the threshold move to the end, never out. */
  preferred_min_throughput: performancePreferenceSchema.optional(),
  preferred_max_latency: performancePreferenceSchema.optional(),
  enforce_distillable_text: z.unknown().optional(),
})
  .superRefine((preferences, ctx) => {
    if (preferences.enforce_distillable_text !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["enforce_distillable_text"],
        message: "enforce_distillable_text is not implemented; the catalog has no distillation field.",
      });
    }
  });
export type { ProviderPreferences } from "./stages";

export * from "./plan";
export * from "./stages";
