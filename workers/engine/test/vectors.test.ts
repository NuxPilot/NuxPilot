import { describe, expect, it } from "vitest";
import { fuseRanks, quantize } from "../src/vectors";

describe("vectors", () => {
  it("stores unit vectors in 8 bits", () => {
    const q = new Int8Array(quantize([3, 4]).buffer);
    expect([...q]).toEqual([76, 102]); // 0.6 and 0.8 of 127
    expect([...new Int8Array(quantize([0, 0]).buffer)]).toEqual([0, 0]);
  });

  it("ranks items found by both lists first, then by best place in either", () => {
    // c is in both; a is first in one; b and d tie (second in one list each).
    const r = fuseRanks([["a", "b", "c"], ["c", "d"]]);
    expect(r.slice(0, 2)).toEqual(["c", "a"]);
    expect(r.slice(2).sort()).toEqual(["b", "d"]);
    expect(fuseRanks([[], ["x"]])).toEqual(["x"]);
  });
});
