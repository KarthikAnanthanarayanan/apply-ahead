import { describe, expect, it } from "vitest";
import { ApiError, errorMessage } from "../../../api/client";

describe("errorMessage", () => {
  it("turns anything thrown into a message", () => {
    expect(errorMessage(new ApiError("Nope", 400))).toBe("Nope");
    expect(errorMessage("odd")).toBe("Something went wrong. Please try again.");
  });
});
