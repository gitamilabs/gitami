import type { PRData, PRIssueItem, PRRawReviewJson } from "@/lib/types";

export type SeverityBucket = "blocking" | "warning" | "suggestion";
export type IssueFilterTab = "all" | SeverityBucket | "resolved";
export type PRStatusFilter = "all" | "reviewed" | "pending";

export function isApproveVerdict(verdict: string): boolean {
  return verdict === "ACCEPT" || verdict === "APPROVE";
}

export function getRiskColor(score: number): string {
  if (score >= 75) return "text-rose-400 bg-rose-500/10 border-rose-500/30";
  if (score >= 40) return "text-amber-400 bg-amber-500/10 border-amber-500/30";
  return "text-emerald-400 bg-emerald-500/10 border-emerald-500/30";
}

export function getRiskTone(score: number): {
  stroke: string;
  bar: string;
  text: string;
  label: string;
} {
  if (score >= 75) {
    return {
      stroke: "#fb7185",
      bar: "bg-rose-500",
      text: "text-rose-400",
      label: "High Risk",
    };
  }
  if (score >= 40) {
    return {
      stroke: "#fbbf24",
      bar: "bg-amber-400",
      text: "text-amber-400",
      label: "Moderate Risk",
    };
  }
  return {
    stroke: "#34d399",
    bar: "bg-emerald-400",
    text: "text-emerald-400",
    label: "Low Risk",
  };
}

export function getVerdictMeta(verdict: string): {
  label: string;
  kind: "approve" | "comment" | "changes";
  badgeClass: string;
} {
  const normalized = verdict.toUpperCase();
  if (isApproveVerdict(normalized)) {
    return {
      label: normalized === "ACCEPT" ? "ACCEPT" : "APPROVE",
      kind: "approve",
      badgeClass: "bg-emerald-500/15 border-emerald-500/30 text-emerald-300",
    };
  }
  if (normalized === "REQUEST_CHANGES" || normalized === "REJECT") {
    return {
      label: normalized,
      kind: "changes",
      badgeClass: "bg-rose-500/15 border-rose-500/30 text-rose-300",
    };
  }
  return {
    label: normalized || "COMMENT",
    kind: "comment",
    badgeClass: "bg-amber-500/15 border-amber-500/30 text-amber-300",
  };
}

export function getCategoryBadgeMeta(cat: string): { label: string; color: string } {
  switch (cat.toLowerCase()) {
    case "security":
      return {
        label: "Security",
        color: "bg-rose-500/10 text-rose-400 border-rose-500/20",
      };
    case "reliability":
      return {
        label: "Reliability",
        color: "bg-amber-500/10 text-amber-400 border-amber-500/20",
      };
    case "bug":
      return {
        label: "Bug / Defect",
        color: "bg-amber-500/10 text-amber-400 border-amber-500/20",
      };
    case "logical_error":
      return {
        label: "Logical Error",
        color: "bg-purple-500/10 text-purple-400 border-purple-500/20",
      };
    case "logic":
      return {
        label: "Logic Issue",
        color: "bg-purple-500/10 text-purple-400 border-purple-500/20",
      };
    case "blast_radius":
      return {
        label: "Blast Radius Risk",
        color: "bg-red-500/10 text-red-400 border-red-500/20",
      };
    case "test_gap":
      return {
        label: "Test Gap",
        color: "bg-cyan-500/10 text-cyan-400 border-cyan-500/20",
      };
    case "ai_code":
      return {
        label: "AI-Generated Code",
        color: "bg-indigo-500/10 text-indigo-400 border-indigo-500/20",
      };
    case "convention":
      return {
        label: "Convention",
        color: "bg-zinc-500/10 text-zinc-300 border-zinc-500/20",
      };
    case "contract":
      return {
        label: "Contract Break",
        color: "bg-orange-500/10 text-orange-400 border-orange-500/20",
      };
    default:
      return {
        label: cat.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
        color: "bg-blue-500/10 text-blue-400 border-blue-500/20",
      };
  }
}

export function getSeverityBadge(sev: string): string {
  switch (sev.toLowerCase()) {
    case "blocking":
    case "error":
    case "critical":
      return "bg-rose-500/15 text-rose-300 font-semibold border-rose-500/30";
    case "warning":
      return "bg-amber-500/15 text-amber-300 font-semibold border-amber-500/30";
    case "suggestion":
    case "info":
    default:
      return "bg-blue-500/15 text-blue-300 font-medium border-blue-500/30";
  }
}

export function normalizeSeverityBucket(sev: string): SeverityBucket {
  switch (sev.toLowerCase()) {
    case "blocking":
    case "error":
    case "critical":
      return "blocking";
    case "warning":
      return "warning";
    case "suggestion":
    case "info":
    default:
      return "suggestion";
  }
}

export function countIssuesBySeverity(issues: readonly PRIssueItem[]): {
  all: number;
  open: number;
  resolved: number;
  blocking: number;
  warning: number;
  suggestion: number;
} {
  let resolved = 0;
  let blocking = 0;
  let warning = 0;
  let suggestion = 0;

  for (const item of issues) {
    if (item.isFixed) {
      resolved += 1;
      continue;
    }
    const bucket = normalizeSeverityBucket(item.severity);
    if (bucket === "blocking") blocking += 1;
    else if (bucket === "warning") warning += 1;
    else suggestion += 1;
  }

  return {
    all: issues.length,
    open: issues.length - resolved,
    resolved,
    blocking,
    warning,
    suggestion,
  };
}

export function filterPRIssues(
  issues: readonly PRIssueItem[],
  filter: IssueFilterTab
): PRIssueItem[] {
  if (filter === "all") return [...issues];
  if (filter === "resolved") return issues.filter((i) => Boolean(i.isFixed));
  return issues.filter(
    (i) => !i.isFixed && normalizeSeverityBucket(i.severity) === filter
  );
}

export function groupIssuesByFile(
  issues: readonly PRIssueItem[]
): Array<{ filePath: string; items: PRIssueItem[] }> {
  const groups = new Map<string, PRIssueItem[]>();
  const severityOrder: Record<SeverityBucket, number> = {
    blocking: 0,
    warning: 1,
    suggestion: 2,
  };

  for (const item of issues) {
    const key = item.filePath || "General";
    const list = groups.get(key) || [];
    list.push(item);
    groups.set(key, list);
  }

  return Array.from(groups.entries()).map(([filePath, items]) => ({
    filePath,
    items: [...items].sort((a, b) => {
      if (Boolean(a.isFixed) !== Boolean(b.isFixed)) {
        return a.isFixed ? 1 : -1;
      }
      const sevDiff =
        severityOrder[normalizeSeverityBucket(a.severity)] -
        severityOrder[normalizeSeverityBucket(b.severity)];
      if (sevDiff !== 0) return sevDiff;
      return (a.line || 0) - (b.line || 0);
    }),
  }));
}

export function isPRReviewed(pr: PRData): boolean {
  return pr.status === "reviewed" || Boolean(pr.review);
}

export function sortPullRequestsForTriage(prs: readonly PRData[]): PRData[] {
  return [...prs].sort((a, b) => {
    const aOpen = a.state === "open" ? 0 : 1;
    const bOpen = b.state === "open" ? 0 : 1;
    if (aOpen !== bOpen) return aOpen - bOpen;

    const aReviewed = isPRReviewed(a) ? 0 : 1;
    const bReviewed = isPRReviewed(b) ? 0 : 1;
    if (aReviewed !== bReviewed) return aReviewed - bReviewed;

    const riskDiff = (b.review?.riskScore ?? -1) - (a.review?.riskScore ?? -1);
    if (riskDiff !== 0) return riskDiff;

    return (b.prNumber || 0) - (a.prNumber || 0);
  });
}

export function filterPullRequests(
  prs: readonly PRData[],
  options: {
    query?: string;
    status?: PRStatusFilter;
    repo?: string;
  }
): PRData[] {
  const q = (options.query || "").trim().toLowerCase();
  const status = options.status || "all";
  const repo = options.repo || "all";

  return prs.filter((pr) => {
    if (repo !== "all" && pr.repoFullName !== repo) return false;

    const reviewed = isPRReviewed(pr);
    if (status === "reviewed" && !reviewed) return false;
    if (status === "pending" && reviewed) return false;

    if (q) {
      const hay = [
        `#${pr.prNumber}`,
        String(pr.prNumber),
        pr.title,
        pr.repoFullName,
        pr.headBranch,
        pr.baseBranch,
        pr.authorLogin || "",
      ]
        .join(" ")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }

    return true;
  });
}

export interface BlastRadiusSummary {
  riskLevel: string | null;
  changedFiles: string[];
  changedSymbols: string[];
  impactedCount: number;
  checksDegraded: string[];
  claudeCodeExport: string | null;
  hasBlastRadius: boolean;
}

export function extractBlastRadiusSummary(
  raw?: PRRawReviewJson | null
): BlastRadiusSummary {
  if (!raw || typeof raw !== "object") {
    return {
      riskLevel: null,
      changedFiles: [],
      changedSymbols: [],
      impactedCount: 0,
      checksDegraded: [],
      claudeCodeExport: null,
      hasBlastRadius: false,
    };
  }

  const br = raw.blast_radius;
  const changedFiles = Array.isArray(raw.changed_files)
    ? raw.changed_files.filter((f): f is string => typeof f === "string" && f.length > 0)
    : [];
  const changedSymbols = Array.isArray(raw.changed_symbols)
    ? raw.changed_symbols.filter((s): s is string => typeof s === "string" && s.length > 0)
    : Array.isArray(br?.changed_symbols)
    ? br.changed_symbols.filter((s): s is string => typeof s === "string" && s.length > 0)
    : [];

  const impactedCount =
    typeof br?.total_affected === "number"
      ? br.total_affected
      : Array.isArray(br?.affected_symbols)
      ? br.affected_symbols.length
      : 0;

  const riskLevel =
    typeof br?.risk_level === "string" && br.risk_level.trim().length > 0
      ? br.risk_level.toUpperCase()
      : null;

  const checksDegraded = Array.isArray(raw.checks_degraded)
    ? raw.checks_degraded.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
    : [];

  const claudeCodeExport =
    typeof raw.claude_code_export === "string" && raw.claude_code_export.trim().length > 0
      ? raw.claude_code_export
      : null;

  const hasBlastRadius =
    riskLevel !== null ||
    changedFiles.length > 0 ||
    changedSymbols.length > 0 ||
    impactedCount > 0;

  return {
    riskLevel,
    changedFiles,
    changedSymbols,
    impactedCount,
    checksDegraded,
    claudeCodeExport,
    hasBlastRadius,
  };
}
