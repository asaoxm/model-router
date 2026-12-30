import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { SnackbarProvider } from "@/components/ui";
import type { CatalogWatchStatus } from "@/lib/api/schemas";
import { NewModels } from "./new-models";

const base: CatalogWatchStatus = {
  available: true, auto: true, checking: false, checkedAt: Date.now(), canGoBack: true, sources: [{ name: "Epoch AI", ok: false, message: "No answer in time." }], unlisted: [],
  held: [
    { id: "address|acme|new", kind: "address", subject: "Acme", before: "https://a.example", after: "https://b.example", usedFrom: null },
    { id: "price|x", kind: "price", subject: "shop:x", before: "$1", after: "$9", usedFrom: 5 },
  ],
  news: Array.from({ length: 7 }, (_, at) => ({
    modelId: `acme/m${at}`, name: `Model ${at}`, maker: "acme", released: "2026-12-28", seenAt: 1, suggestedFor: at ? [] : ["coding"],
    evidence: at ? "estimated" as const : "published" as const, pricePerMTok: at === 1 ? null : { input: 1, output: 2 },
  })),
};
let status: CatalogWatchStatus;
let sent: unknown[];
const server = setupServer(
  http.get("*/admin/api/catalog/watch", () => HttpResponse.json(status)),
  http.post("*/admin/api/catalog/refresh", () => HttpResponse.json({ error: { message: "The model list could not be read. Nothing was changed.", type: "api_error", code: "upstream_error" } }, { status: 502 })),
  http.post("*/admin/api/catalog/watch/decide", async ({ request }) => { sent.push(await request.json()); status = { ...status, held: [] }; return HttpResponse.json(status); }),
  http.post("*/admin/api/catalog/watch/auto", async ({ request }) => { sent.push(await request.json()); return HttpResponse.json({ ...status, auto: false }); }),
);
beforeAll(() => server.listen());
beforeEach(() => { status = base; sent = []; });
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SnackbarProvider><NewModels /></SnackbarProvider></QueryClientProvider>,
);

it("lists what is new in plain words, three at first", async () => {
  show();
  expect(await screen.findByRole("link", { name: "Model 0" })).toHaveAttribute("href", "/dashboard/models?model=acme%2Fm0");
  expect(screen.getByText("Now suggested for coding.")).toBeInTheDocument();
  expect(screen.getByText("Published score")).toBeInTheDocument();
  expect(screen.getByText(/no price listed/)).toBeInTheDocument();
  expect(screen.queryByText("Model 6")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Show all 7" }));
  expect(screen.getByText("Model 6")).toBeInTheDocument();
  expect(screen.getByText(/Epoch AI could not be read\. No answer in time\./)).toBeInTheDocument();
  expect(screen.getByText("1 large price change is used after two days, if the price stays.")).toBeInTheDocument();
});

it("asks about a new address, and sends the answer for exactly that change", async () => {
  show();
  expect(await screen.findByRole("heading", { name: "Acme has a new address" })).toBeInTheDocument();
  expect(screen.queryByText(/shop:x/)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Keep the old one" }));
  await waitFor(() => expect(screen.queryByText("Acme has a new address")).not.toBeInTheDocument());
  expect(sent).toEqual([{ id: "address|acme|new", use: false }]);
});

it("says when a check failed, and can stop the daily check", async () => {
  show();
  await userEvent.click(await screen.findByRole("button", { name: "Check now" }));
  expect(await screen.findByText(/could not be read\. Nothing was changed\./)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("switch", { name: /Check every day/ }));
  expect(await screen.findByText(/The daily check is off\./)).toBeInTheDocument();
  expect(sent).toEqual([{ on: false }]);
});

it("stays away where there is nothing to check", async () => {
  status = { ...base, available: false };
  const { container } = show();
  await waitFor(() => expect(container.querySelector("h2")).toBeNull());
});
