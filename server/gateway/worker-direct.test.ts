import { describe, expect, it } from "vitest";
import { isDirectRequest, withSecurityHeaders } from "./worker-direct";

describe("Worker requests that skip Next", () => {
  it.each([["GET", "/health"], ["GET", "/ready"], ["POST", "/api/v1/chat/completions"], ["GET", "/api/v1"], ["PUT", "/admin/api/providers/groq/key"], ["DELETE", "/admin/api/keys/1"]])("answers %s %s directly", (method, path) => {
    expect(isDirectRequest(method, path)).toBe(true);
  });

  it.each([["GET", "/"], ["GET", "/admin"], ["GET", "/api/v10/models"], ["GET", "/health/"], ["POST", "/health"], ["GET", "/api/v1/models/"], ["GET", "/api/v1//models"], ["OPTIONS", "/api/v1/models"], ["HEAD", "/api/v1/models"], ["GET", "/admin/apikeys"]])("leaves %s %s to Next", (method, path) => {
    expect(isDirectRequest(method, path)).toBe(false);
  });

  it("adds the site's headers and keeps the status, cookies and an unread stream", async () => {
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({ pull(controller) { pulls += 1; if (pulls > 3) controller.close(); else controller.enqueue(new Uint8Array([64 + pulls])); } }, { highWaterMark: 0 });
    const source = new Response(body, { status: 201, headers: { "content-type": "text/event-stream" } });
    source.headers.append("set-cookie", "a=1"); source.headers.append("set-cookie", "b=2");
    const response = withSecurityHeaders(source, "noindex");
    expect(pulls).toBe(0);
    expect(response.status).toBe(201);
    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(await response.text()).toBe("ABC");
  });
});
