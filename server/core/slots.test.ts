import { describe, expect, it } from "vitest";
import { createLine } from "./slots";

describe("line", () => {
  it("serves people in order, one at a time", async () => {
    const line = createLine(2);
    const order: string[] = [];
    const first = (await line.take())!;
    const second = line.take().then((leave) => { order.push("second"); return leave!; });
    const third = line.take().then((leave) => { order.push("third"); return leave!; });
    expect(await line.take()).toBeNull();
    first();
    first();
    (await second)();
    expect(order).toEqual(["second"]);
    (await third)();
    expect(await line.take()).not.toBeNull();
  });

  it("skips someone who left while waiting", async () => {
    const line = createLine(2);
    const first = (await line.take())!;
    const gone = new AbortController();
    const second = line.take(gone.signal);
    const third = line.take();
    gone.abort();
    expect(await second).toBeNull();
    first();
    expect(await third).not.toBeNull();
    expect(await line.take(AbortSignal.abort())).toBeNull();
  });
});
