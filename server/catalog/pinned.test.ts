import { describe, expect, it } from "vitest";
import type { CatalogEndpoint } from "./schema";
import { pinnedEndpoint } from "./pinned";

const endpoint = (id: string, providerId: string, promptPico: number, status = "active") =>
  ({ id, providerId, status, pricing: { promptPico, completionPico: promptPico } }) as unknown as CatalogEndpoint;

describe("pinned endpoint price", () => {
  it("uses the pinned provider's endpoint, not the cheapest of all", () => {
    const endpoints = [endpoint("free:m", "free", 0), endpoint("groq:m", "groq", 170_000), endpoint("groq:m-old", "groq", 1, "deprecated")];
    expect(pinnedEndpoint(endpoints, "groq")?.id).toBe("groq:m");
    expect(pinnedEndpoint([endpoint("groq:m-old", "groq", 1, "deprecated")], "groq")?.id).toBe("groq:m-old");
    expect(pinnedEndpoint(endpoints, "other")).toBeNull();
  });
});
