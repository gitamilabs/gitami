import { describe, expect, it } from "bun:test";
import { getRiskColor, isApproveVerdict } from "./PRReviewCard";
import { getCategoryBadgeMeta, getSeverityBadge } from "./PRIssueChecklist";

describe("PRReviewCard helpers", () => {
  it("uses 0-100 thresholds for risk score color", () => {
    expect(getRiskColor(0)).toContain("emerald");
    expect(getRiskColor(39)).toContain("emerald");
    expect(getRiskColor(40)).toContain("amber");
    expect(getRiskColor(74)).toContain("amber");
    expect(getRiskColor(75)).toContain("rose");
    expect(getRiskColor(100)).toContain("rose");
  });

  it("treats both ACCEPT and APPROVE as approving verdicts", () => {
    expect(isApproveVerdict("ACCEPT")).toBe(true);
    expect(isApproveVerdict("APPROVE")).toBe(true);
    expect(isApproveVerdict("SUGGEST")).toBe(false);
    expect(isApproveVerdict("REJECT")).toBe(false);
    expect(isApproveVerdict("REQUEST_CHANGES")).toBe(false);
  });
});

describe("PRIssueChecklist helpers", () => {
  it("renders blocking, error, and critical severities as rose/red", () => {
    expect(getSeverityBadge("blocking")).toContain("rose");
    expect(getSeverityBadge("error")).toContain("rose");
    expect(getSeverityBadge("critical")).toContain("rose");
    expect(getSeverityBadge("warning")).toContain("amber");
    expect(getSeverityBadge("suggestion")).toContain("blue");
    expect(getSeverityBadge("info")).toContain("blue");
  });

  it("maps test_gap, ai_code, convention, and logic categories with labels and colors", () => {
    const testGap = getCategoryBadgeMeta("test_gap");
    expect(testGap.label).toBe("Test Gap");
    expect(testGap.color).toContain("cyan");

    const aiCode = getCategoryBadgeMeta("ai_code");
    expect(aiCode.label).toBe("AI-Generated Code");
    expect(aiCode.color).toContain("indigo");

    const convention = getCategoryBadgeMeta("convention");
    expect(convention.label).toBe("Convention");
    expect(convention.color).toContain("zinc");

    const logic = getCategoryBadgeMeta("logic");
    expect(logic.label).toBe("Logic Issue");
    expect(logic.color).toContain("purple");
  });
});
