import { describe, expect, it } from "vitest";
import { errorMessage } from "../../../api/client";

describe("errorMessage", () => {
  it("turns anything thrown into a message", () => {
    expect(errorMessage(new Error("Nope"))).toBe("Nope");
    expect(errorMessage("odd")).toBe("Something went wrong. Please try again.");
  });
});
