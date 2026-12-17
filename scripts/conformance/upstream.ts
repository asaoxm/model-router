/**
 * Mock OpenAI-compatible upstream for the conformance suite. It records what
 * the gateway sends so the suite can assert pass-through (auth header, tools,
 * stream flag) without hitting a real provider.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface UpstreamRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown> | null;
}

export interface MockUpstream {
  url: string;
  requests: UpstreamRequest[];
  last(): UpstreamRequest | undefined;
  close(): Promise<void>;
}

const usage = { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 };

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function completion(request: Record<string, unknown>) {
  const hasTools = Array.isArray(request.tools) && request.tools.length > 0;
  return {
    id: "chatcmpl-conformance",
    object: "chat.completion",
    created: 1_700_000_000,
    model: typeof request.model === "string" ? request.model : "upstream-echo-1",
    choices: [
      hasTools
        ? {
            index: 0,
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                {
                  id: "call_conformance",
                  type: "function",
                  function: { name: "get_weather", arguments: '{"city":"Paris"}' },
                },
              ],
            },
            finish_reason: "tool_calls",
          }
        : {
            index: 0,
            message: { role: "assistant", content: "conformance says hi" },
            finish_reason: "stop",
          },
    ],
    usage,
  };
}

function stream(body: Record<string, unknown>, response: ServerResponse): void {
  response.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const created = 1_700_000_000;
  const base = {
    id: "chatcmpl-conformance",
    object: "chat.completion.chunk",
    created,
    model: typeof body.model === "string" ? body.model : "upstream-echo-1",
  };
  const send = (payload: unknown) => response.write(`data: ${JSON.stringify(payload)}\n\n`);
  send({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] });
  send({ ...base, choices: [{ index: 0, delta: { content: "conformance " }, finish_reason: null }] });
  send({ ...base, choices: [{ index: 0, delta: { content: "says hi" }, finish_reason: null }] });
  send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
  response.write("data: [DONE]\n\n");
  response.end();
}

export async function startMockUpstream(): Promise<MockUpstream> {
  const requests: UpstreamRequest[] = [];
  const server = createServer(async (request, response) => {
    const raw = await readBody(request);
    let body: Record<string, unknown> | null = null;
    try {
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    } catch {
      body = null;
    }
    const path = request.url ?? "/";
    requests.push({ method: request.method ?? "GET", path, headers: request.headers, body });

    if (request.method === "POST" && path.endsWith("/chat/completions")) {
      const payload = body ?? {};
      if (payload.stream === true) {
        stream(payload, response);
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(completion(payload)));
      return;
    }
    if (request.method === "GET" && path.endsWith("/models")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [{ id: "upstream-echo-1", object: "model" }] }));
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: `No mock route for ${path}` } }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    last: () => requests.at(-1),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
