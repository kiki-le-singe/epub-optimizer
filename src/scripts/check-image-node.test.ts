import { describe, expect, it } from "vitest";
import {
  describe as describeStatus,
  evaluateNode,
  type NodeRelease,
} from "../../scripts/check-image-node.js";

// Shape of https://nodejs.org/dist/index.json, newest first, mixed major lines.
const releases: NodeRelease[] = [
  { version: "v26.13.1", date: "2026-11-28", security: true },
  { version: "v24.23.0", date: "2026-11-30", security: false },
  { version: "v24.22.3", date: "2026-11-10", security: true },
  { version: "v24.22.2", date: "2026-10-27", security: false },
  { version: "v24.9.1", date: "2026-03-01", security: true },
  { version: "v22.24.1", date: "2026-11-10", security: true },
];

describe("Node.js runtime check", () => {
  it("reports security releases of the same line that the image predates", () => {
    const status = evaluateNode("v24.22.2", releases);

    expect(status).toEqual({
      state: "outdated",
      shipped: "v24.22.2",
      latest: "v24.23.0",
      security: [{ version: "v24.22.3", date: "2026-11-10", security: true }],
    });
    expect(describeStatus(status)).toContain("a rebuild alone keeps the same Node.js");
  });

  it("is current after the security release, even when newer non-security releases exist", () => {
    expect(evaluateNode("v24.22.3", releases)).toEqual({
      state: "current",
      shipped: "v24.22.3",
      latest: "v24.23.0",
    });
    expect(evaluateNode("24.23.0\n", releases)).toMatchObject({ state: "current" });
  });

  it("compares versions numerically and ignores other major lines", () => {
    // 24.9.1 is older than 24.22.2 despite its larger digit; v26 and v22 do not apply.
    expect(evaluateNode("v24.10.0", releases)).toMatchObject({
      state: "outdated",
      security: [{ version: "v24.22.3" }],
    });
    expect(evaluateNode("v22.24.1", releases)).toMatchObject({ state: "current" });
  });

  it("is unknown, never current, for unexpected versions or an unlisted line", () => {
    expect(evaluateNode("not a version", releases)).toMatchObject({ state: "unknown" });
    expect(evaluateNode("v18.20.0", releases)).toMatchObject({
      state: "unknown",
      reason: expect.stringContaining("No Node.js 18 release"),
    });
  });
});
