"use client";

import React, { useState } from "react";
import {
  ShieldAlert,
  ShieldCheck,
  AlertTriangle,
  Cpu,
  GitPullRequest,
  ArrowUpRight,
  Trash2,
  Loader2,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  FileCode,
  Layers,
  GitBranch,
  User,
} from "lucide-react";
import type { PRIssueItem, PRReviewData } from "@/lib/types";
import {
  countIssuesBySeverity,
  extractBlastRadiusSummary,
  getRiskColor,
  getRiskTone,
  getVerdictMeta,
  isApproveVerdict,
} from "./prHelpers";

export { getRiskColor, isApproveVerdict } from "./prHelpers";

interface PRReviewCardProps {
  review: PRReviewData | null;
  issues?: PRIssueItem[];
  prNumber: number;
  title: string;
  author?: string;
  headBranch: string;
  baseBranch: string;
  htmlUrl?: string;
  onEvaluateNow?: () => void;
  isEvaluating?: boolean;
  onDelete?: () => void;
  isDeleting?: boolean;
}

const RiskGauge: React.FC<{ score: number }> = ({ score }) => {
  const clamped = Math.max(0, Math.min(100, Math.round(score || 0)));
  const tone = getRiskTone(clamped);
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;

  return (
    <div className="flex items-center gap-3.5 shrink-0">
      <div className="relative w-16 h-16 flex items-center justify-center">
        <svg className="w-16 h-16 -rotate-90" viewBox="0 0 64 64" aria-hidden="true">
          <circle
            cx="32"
            cy="32"
            r={radius}
            fill="none"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="5"
          />
          <circle
            cx="32"
            cy="32"
            r={radius}
            fill="none"
            stroke={tone.stroke}
            strokeWidth="5"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            className="transition-all duration-500"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={`text-sm font-bold font-mono leading-none ${tone.text}`}>
            {clamped}
          </span>
          <span className="text-[9px] font-mono text-zinc-500 leading-none mt-0.5">/100</span>
        </div>
      </div>

      <div className="min-w-[96px] space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
            Risk score
          </span>
        </div>
        <div className="text-xs font-semibold text-zinc-100">{tone.label}</div>
        <div className="h-1.5 w-full rounded-full bg-white/[0.06] overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-500 ${tone.bar}`}
            style={{ width: `${clamped}%` }}
          />
        </div>
      </div>
    </div>
  );
};

export const PRReviewCard: React.FC<PRReviewCardProps> = ({
  review,
  issues = [],
  prNumber,
  title,
  author,
  headBranch,
  baseBranch,
  htmlUrl,
  onEvaluateNow,
  isEvaluating = false,
  onDelete,
  isDeleting = false,
}) => {
  const [isEvidenceOpen, setIsEvidenceOpen] = useState(false);
  const [copiedExport, setCopiedExport] = useState(false);

  const blast = extractBlastRadiusSummary(review?.rawReviewJson);
  const counts = countIssuesBySeverity(issues);

  const handleCopyExport = async () => {
    if (!blast.claudeCodeExport) return;
    try {
      await navigator.clipboard.writeText(blast.claudeCodeExport);
      setCopiedExport(true);
      setTimeout(() => setCopiedExport(false), 2000);
    } catch {
      // ignore clipboard failures in restricted environments
    }
  };

  const renderHeaderActions = (isReviewed: boolean) => (
    <div className="flex items-center gap-2 shrink-0">
      {onEvaluateNow && (
        <button
          type="button"
          onClick={onEvaluateNow}
          disabled={isEvaluating}
          className={`px-3 py-1.5 rounded-lg font-medium text-xs flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 shrink-0 ${
            isReviewed
              ? "bg-white/[0.05] hover:bg-white/[0.1] text-zinc-100 border border-white/[0.1]"
              : "bg-white hover:bg-zinc-200 text-black font-semibold"
          }`}
        >
          {isEvaluating ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>Analyzing...</span>
            </>
          ) : isReviewed ? (
            <>
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Re-review</span>
            </>
          ) : (
            <>
              <Cpu className="w-3.5 h-3.5" />
              <span>Run Review</span>
            </>
          )}
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          disabled={isDeleting || isEvaluating}
          className="p-1.5 bg-white/[0.03] hover:bg-rose-500/15 text-zinc-400 hover:text-rose-400 border border-white/[0.08] hover:border-rose-500/30 rounded-lg transition-colors cursor-pointer disabled:opacity-50 shrink-0"
          title="Delete PR"
          aria-label="Delete PR"
        >
          {isDeleting ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Trash2 className="w-3.5 h-3.5" />
          )}
        </button>
      )}
    </div>
  );

  const renderHeaderMeta = () => (
    <div className="min-w-0 space-y-1.5">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[11px] font-mono font-semibold px-2 py-0.5 bg-white/[0.05] text-zinc-300 rounded border border-white/[0.08] shrink-0">
          #{prNumber}
        </span>
        <h2 className="text-base sm:text-lg font-semibold text-white tracking-tight leading-snug">
          {title}
        </h2>
      </div>
      <div className="flex items-center gap-3 flex-wrap text-[11px] text-zinc-400 font-mono">
        <span className="inline-flex items-center gap-1 min-w-0">
          <GitBranch className="w-3 h-3 text-zinc-500 shrink-0" />
          <span className="text-zinc-200 truncate max-w-[200px]">{headBranch}</span>
          <span className="text-zinc-600">→</span>
          <span className="text-zinc-400 truncate max-w-[160px]">{baseBranch}</span>
        </span>
        <span className="text-zinc-700">•</span>
        <span className="inline-flex items-center gap-1">
          <User className="w-3 h-3 text-zinc-500" />
          <span>{author || "contributor"}</span>
        </span>
        {htmlUrl && (
          <>
            <span className="text-zinc-700">•</span>
            <a
              href={htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="text-blue-400 hover:text-blue-300 inline-flex items-center gap-0.5 hover:underline"
            >
              <span>GitHub</span>
              <ArrowUpRight className="w-3 h-3" />
            </a>
          </>
        )}
      </div>
    </div>
  );

  // Pending / unreviewed state
  if (!review) {
    return (
      <section className="bg-[#0c0d12] border border-white/[0.06] rounded-xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="p-2.5 rounded-lg bg-amber-500/10 text-amber-400 border border-amber-500/20 shrink-0">
              <GitPullRequest className="w-4 h-4" />
            </div>
            {renderHeaderMeta()}
          </div>
          {renderHeaderActions(false)}
        </div>

        <div className="rounded-lg bg-[#090a0f] border border-white/[0.06] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="text-xs font-medium text-zinc-200">
                This pull request hasn&apos;t been reviewed yet
              </p>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                Run an automated review to compute blast radius, risk score, and actionable code findings.
              </p>
            </div>
          </div>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/25 shrink-0 self-start sm:self-center">
            Pending review
          </span>
        </div>
      </section>
    );
  }

  const isSkipped = review.status === "skipped_ai_fix" || headBranch.startsWith("ai-fix/");
  const isAccept = isApproveVerdict(review.verdict);
  const verdictMeta = getVerdictMeta(review.verdict);
  const riskScore = review.riskScore || 0;
  const riskLevelClass =
    blast.riskLevel === "HIGH"
      ? "bg-rose-500/10 text-rose-300 border-rose-500/25"
      : blast.riskLevel === "MEDIUM"
      ? "bg-amber-500/10 text-amber-300 border-amber-500/25"
      : "bg-emerald-500/10 text-emerald-300 border-emerald-500/25";
  const hasEvidencePanel = blast.hasBlastRadius || Boolean(review.agentRationale);

  return (
    <section className="bg-[#0c0d12] border border-white/[0.06] rounded-xl overflow-hidden">
      {/* Header */}
      <div className="p-5 sm:p-6 border-b border-white/[0.06] flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`p-2.5 rounded-lg border shrink-0 ${
              isSkipped
                ? "bg-blue-500/10 text-blue-400 border-blue-500/20"
                : isAccept
                ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
                : verdictMeta.kind === "changes"
                ? "bg-rose-500/10 text-rose-400 border-rose-500/20"
                : "bg-amber-500/10 text-amber-400 border-amber-500/20"
            }`}
          >
            <GitPullRequest className="w-4 h-4" />
          </div>
          {renderHeaderMeta()}
        </div>
        {renderHeaderActions(true)}
      </div>

      {/* Verdict & Risk Hero Band */}
      <div className="p-5 sm:p-6 space-y-4">
        {blast.checksDegraded.length > 0 && (
          <div className="rounded-lg bg-amber-500/10 border border-amber-500/25 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <span className="font-medium">Some automated checks were degraded: </span>
              <span className="font-mono text-[11px] text-amber-300">
                {blast.checksDegraded.join(", ")}
              </span>
              <span className="text-amber-200/80"> — manual review recommended.</span>
            </div>
          </div>
        )}

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-[#090a0f] border border-white/[0.06] rounded-xl p-4">
          {isSkipped ? (
            <div className="flex items-center gap-3">
              <span className="px-2.5 py-1 rounded-md text-xs font-medium bg-blue-500/15 border border-blue-500/30 text-blue-300 inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5" />
                AI Fix PR (Review Skipped)
              </span>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-6">
              <RiskGauge score={riskScore} />

              <div className="hidden sm:block w-px h-10 bg-white/[0.06]" />

              <div className="space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold font-mono border inline-flex items-center gap-1.5 ${verdictMeta.badgeClass}`}
                  >
                    {verdictMeta.kind === "approve" ? (
                      <ShieldCheck className="w-3.5 h-3.5" />
                    ) : (
                      <ShieldAlert className="w-3.5 h-3.5" />
                    )}
                    {verdictMeta.label}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-[11px] font-mono border ${getRiskColor(riskScore)}`}
                  >
                    {Math.round(riskScore)} / 100
                  </span>
                </div>

                {/* Severity Count Pills */}
                <div className="flex items-center gap-2 flex-wrap text-[11px]">
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-300 border border-rose-500/20 font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-400" />
                    {counts.blocking} Blocking
                  </span>
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/20 font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                    {counts.warning} Warning
                  </span>
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-blue-500/10 text-blue-300 border border-blue-500/20 font-medium">
                    <span className="w-1.5 h-1.5 rounded-full bg-blue-400" />
                    {counts.suggestion} Suggestion
                  </span>
                </div>
              </div>
            </div>
          )}

          {blast.claudeCodeExport && (
            <button
              type="button"
              onClick={handleCopyExport}
              className="px-3 py-1.5 rounded-lg bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-xs text-zinc-200 font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 self-start md:self-center"
            >
              {copiedExport ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  <span className="text-emerald-300">Copied export</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-zinc-400" />
                  <span>Copy AI Export</span>
                </>
              )}
            </button>
          )}
        </div>

        {/* Clean Summary */}
        <div className="space-y-1.5 px-0.5">
          <h3 className="text-xs font-medium text-zinc-400">Summary</h3>
          <p className="text-sm text-zinc-200 leading-relaxed">{review.summary}</p>
        </div>

        {/* Collapsible Blast Radius & Evidence Panel */}
        {hasEvidencePanel && (
          <div className="rounded-lg border border-white/[0.06] bg-[#090a0f] overflow-hidden">
            <button
              type="button"
              onClick={() => setIsEvidenceOpen((prev) => !prev)}
              className="w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-white/[0.02] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                {isEvidenceOpen ? (
                  <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                )}
                <Layers className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span className="text-xs font-medium text-zinc-200">
                  Blast radius &amp; evidence
                </span>
                {blast.riskLevel && (
                  <span
                    className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${riskLevelClass}`}
                  >
                    {blast.riskLevel}
                  </span>
                )}
                {blast.changedFiles.length > 0 && (
                  <span className="text-[11px] font-mono text-zinc-500">
                    {blast.changedFiles.length} file{blast.changedFiles.length === 1 ? "" : "s"}
                  </span>
                )}
                {blast.impactedCount > 0 && (
                  <span className="text-[11px] font-mono text-zinc-500">
                    • {blast.impactedCount} impacted
                  </span>
                )}
              </div>
              <span className="text-[11px] text-zinc-500 shrink-0">
                {isEvidenceOpen ? "Hide" : "Show"}
              </span>
            </button>

            {isEvidenceOpen && (
              <div className="px-4 pb-4 pt-2 border-t border-white/[0.06] space-y-4">
                {blast.hasBlastRadius && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div className="rounded-lg bg-[#0c0d12] border border-white/[0.06] p-3">
                      <div className="text-[10px] font-mono text-zinc-500 uppercase tracking-wider">
                        Blast risk level
                      </div>
                      <div className="mt-1">
                        {blast.riskLevel ? (
                          <span
                            className={`text-xs font-mono font-semibold px-2 py-0.5 rounded border inline-block ${riskLevelClass}`}
                          >
                            {blast.riskLevel}
                          </span>
                        ) : (
                          <span className="text-xs text-zinc-400 font-mono">Not reported</span>
                        )}
                      </div>
                    </div>

                    <div className="rounded-lg bg-[#0c0d12] border border-white/[0.06] p-3">
                      <div className="text-[10px] font-mono text-zinc-500 uppercase tracking-wider">
                        Changed files
                      </div>
                      <div className="text-base font-semibold font-mono text-zinc-100 mt-0.5">
                        {blast.changedFiles.length}
                      </div>
                    </div>

                    <div className="rounded-lg bg-[#0c0d12] border border-white/[0.06] p-3">
                      <div className="text-[10px] font-mono text-zinc-500 uppercase tracking-wider">
                        Impacted downstream
                      </div>
                      <div className="text-base font-semibold font-mono text-zinc-100 mt-0.5">
                        {blast.impactedCount}
                      </div>
                    </div>
                  </div>
                )}

                {blast.changedFiles.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-zinc-400">Changed files</div>
                    <div className="flex flex-wrap gap-1.5">
                      {blast.changedFiles.map((file) => (
                        <span
                          key={file}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/[0.03] border border-white/[0.06] text-[11px] font-mono text-zinc-300"
                        >
                          <FileCode className="w-3 h-3 text-zinc-500 shrink-0" />
                          {file}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {blast.changedSymbols.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-zinc-400">
                      Changed symbols ({blast.changedSymbols.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {blast.changedSymbols.slice(0, 12).map((sym) => (
                        <span
                          key={sym}
                          className="px-2 py-0.5 rounded bg-white/[0.03] border border-white/[0.06] text-[11px] font-mono text-zinc-400"
                        >
                          {sym}
                        </span>
                      ))}
                      {blast.changedSymbols.length > 12 && (
                        <span className="px-2 py-0.5 text-[11px] font-mono text-zinc-500">
                          +{blast.changedSymbols.length - 12} more
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {review.agentRationale && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-zinc-400 flex items-center gap-1.5">
                      <Cpu className="w-3.5 h-3.5 text-zinc-500" />
                      Review rationale
                    </div>
                    <div className="rounded-lg bg-[#0c0d12] border border-white/[0.06] p-3 text-xs text-zinc-300 font-mono whitespace-pre-wrap leading-relaxed max-h-56 overflow-y-auto">
                      {review.agentRationale}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
