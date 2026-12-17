/**
 * Runtime-specific: local code execution for the `code-exec` scorer.
 *
 * This is NOT a security boundary. A child process with a timeout and a heap
 * cap is a guardrail against runaway generated code, not a sandbox. Only run
 * task sets you trust, and only with the explicit code-exec setting enabled.
 * Cloudflare Workers cannot run this; the route reports it as unavailable.
 */
import { spawn } from "node:child_process";

export interface CodeExecOptions {
  timeoutMs?: number;
  memoryMb?: number;
}

export interface CodeExecResult {
  passed: boolean;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  message: string;
}

const MAX_CAPTURE = 8_192;

export async function runCode(
  code: string,
  tests: string,
  options: CodeExecOptions = {},
): Promise<CodeExecResult> {
  const timeoutMs = options.timeoutMs ?? 3_000;
  const memoryMb = options.memoryMb ?? 256;

  // The child evaluates the candidate code, then the tests, in one function
  // scope. Both are embedded as JSON so quotes cannot break out of the wrapper.
  const script = `
const code = ${JSON.stringify(code)};
const tests = ${JSON.stringify(tests)};
try {
  const run = new Function(code + "\\n" + tests);
  run();
  process.stdout.write("__BENCH_PASS__");
} catch (error) {
  process.stdout.write("__BENCH_FAIL__" + String(error && error.message ? error.message : error));
}
`;

  return new Promise((resolve) => {
    const child = spawn(process.execPath, [`--max-old-space-size=${memoryMb}`, "--input-type=module", "-e", script], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs,
      killSignal: "SIGKILL",
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_CAPTURE) stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_CAPTURE) stderr += chunk.toString();
    });
    child.on("close", (code_, signal) => {
      timedOut = signal === "SIGKILL" || code_ === null;
      const passed = stdout.includes("__BENCH_PASS__");
      const failure = stdout.match(/__BENCH_FAIL__([\s\S]*)$/)?.[1] ?? "";
      resolve({
        passed,
        timedOut: timedOut && !passed,
        stdout,
        stderr,
        message: timedOut ? `Timed out after ${timeoutMs} ms.` : passed ? "Tests passed." : failure || "Tests failed.",
      });
    });
    child.on("error", (error) => {
      resolve({ passed: false, timedOut: false, stdout, stderr, message: error.message });
    });
  });
}

/** Guard so a Worker build can detect the feature without importing it. */
export const codeExecAvailable = true;
