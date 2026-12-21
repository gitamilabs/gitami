import { describe, expect, it } from "bun:test";
import type { PRData, PRIssueItem } from "@/lib/types";
import { getRiskColor, isApproveVerdict } from "./PRReviewCard";
import { getCategoryBadgeMeta, getSeverityBadge } from "./PRIssueChecklist";
import {
  countIssuesBySeverity,
  extractBlastRadiusSummary,
  filterPRIssues,
  filterPullRequests,
  getVerdictMeta,
  groupIssuesByFile,
  normalizeSeverityBucket,
} from "./prHelpers";

const makeIssue = (overrides: Partial<PRIssueItem> = {}): PRIssueItem => ({
  id: "i1",
  title: "Issue",
  description: "Desc",
  category: "bug",
  severity: "warning",
  filePath: "src/a.ts",
  line: 10,
  isFixed: false,
  ...overrides,
});

const makePR = (overrides: Partial<PRData> = {}): PRData => ({
  id: "pr1",
  repoFullName: "org/api",
  prNumber: 42,
  title: "Add auth guard",
  state: "open",
  status: "reviewed",
  baseBranch: "main",
  headBranch: "feat/auth",
  authorLogin: "alice",
  review: {
    verdict: "APPROVE",
    riskScore: 18,
    summary: "Looks good",
  },
  ...overrides,
});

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

  it("maps verdict badges to emerald, amber, and rose tones", () => {
    expect(getVerdictMeta("APPROVE").kind).toBe("approve");
    expect(getVerdictMeta("APPROVE").badgeClass).toContain("emerald");
    expect(getVerdictMeta("COMMENT").kind).toBe("comment");
    expect(getVerdictMeta("COMMENT").badgeClass).toContain("amber");
    expect(getVerdictMeta("REQUEST_CHANGES").kind).toBe("changes");
    expect(getVerdictMeta("REQUEST_CHANGES").badgeClass).toContain("rose");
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

describe("prHelpers filtering, grouping, and blast radius", () => {
  const issues: PRIssueItem[] = [
    makeIssue({ id: "1", severity: "blocking", filePath: "src/auth.ts", line: 20 }),
    makeIssue({ id: "2", severity: "warning", filePath: "src/auth.ts", line: 8 }),
    makeIssue({ id: "3", severity: "info", filePath: "src/db.ts", line: 12 }),
    makeIssue({ id: "4", severity: "critical", filePath: "src/db.ts", line: 5, isFixed: true }),
  ];

  it("normalizes severities and counts buckets excluding resolved from open counts", () => {
    expect(normalizeSeverityBucket("critical")).toBe("blocking");
    expect(normalizeSeverityBucket("warning")).toBe("warning");
    expect(normalizeSeverityBucket("info")).toBe("suggestion");

    expect(countIssuesBySeverity(issues)).toEqual({
      all: 4,
      open: 3,
      resolved: 1,
      blocking: 1,
      warning: 1,
      suggestion: 1,
    });
  });

  it("filters issues by tab", () => {
    expect(filterPRIssues(issues, "all")).toHaveLength(4);
    expect(filterPRIssues(issues, "blocking").map((i) => i.id)).toEqual(["1"]);
    expect(filterPRIssues(issues, "warning").map((i) => i.id)).toEqual(["2"]);
    expect(filterPRIssues(issues, "suggestion").map((i) => i.id)).toEqual(["3"]);
    expect(filterPRIssues(issues, "resolved").map((i) => i.id)).toEqual(["4"]);
  });

  it("groups issues by file path and sorts open blocking items first", () => {
    const groups = groupIssuesByFile(issues);
    expect(groups.map((g) => g.filePath)).toEqual(["src/auth.ts", "src/db.ts"]);
    expect(groups[0]?.items.map((i) => i.id)).toEqual(["1", "2"]);
    expect(groups[1]?.items.map((i) => i.id)).toEqual(["3", "4"]);
  });

  it("filters pull requests by query, status, and repo", () => {
    const prs: PRData[] = [
      makePR({ id: "1", prNumber: 12, title: "Add caching", repoFullName: "org/web", status: "reviewed" }),
      makePR({
        id: "2",
        prNumber: 19,
        title: "Fix SQL bug",
        repoFullName: "org/api",
        status: "pending",
        review: null,
        headBranch: "fix/sql",
      }),
    ];

    expect(filterPullRequests(prs, { status: "pending" }).map((p) => p.id)).toEqual(["2"]);
    expect(filterPullRequests(prs, { status: "reviewed" }).map((p) => p.id)).toEqual(["1"]);
    expect(filterPullRequests(prs, { repo: "org/api" }).map((p) => p.id)).toEqual(["2"]);
    expect(filterPullRequests(prs, { query: "#12" }).map((p) => p.id)).toEqual(["1"]);
    expect(filterPullRequests(prs, { query: "fix/sql" }).map((p) => p.id)).toEqual(["2"]);
  });

  it("extracts blast radius summary, degraded checks, and AI export safely", () => {
    expect(extractBlastRadiusSummary(null)).toEqual({
      riskLevel: null,
      changedFiles: [],
      changedSymbols: [],
      impactedCount: 0,
      checksDegraded: [],
      claudeCodeExport: null,
      hasBlastRadius: false,
    });

    const summary = extractBlastRadiusSummary({
      blast_radius: {
        risk_level: "high",
        total_affected: 7,
      },
      changed_files: ["src/auth.ts", "src/api.ts"],
      changed_symbols: ["verifyToken"],
      checks_degraded: ["llm_deep_review"],
      claude_code_export: "# Task\nFix issue",
    });

    expect(summary.hasBlastRadius).toBe(true);
    expect(summary.riskLevel).toBe("HIGH");
    expect(summary.impactedCount).toBe(7);
    expect(summary.changedFiles).toEqual(["src/auth.ts", "src/api.ts"]);
    expect(summary.changedSymbols).toEqual(["verifyToken"]);
    expect(summary.checksDegraded).toEqual(["llm_deep_review"]);
    expect(summary.claudeCodeExport).toBe("# Task\nFix issue");
  });
});
