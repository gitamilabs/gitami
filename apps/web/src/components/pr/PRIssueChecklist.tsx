"use client";

import React, { useMemo, useState } from "react";
import {
  Bug,
  ShieldAlert,
  AlertTriangle,
  FileCode,
  Sparkles,
  CheckCircle2,
  ExternalLink,
  Code2,
  Layers,
  FlaskConical,
  Bot,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  Loader2,
  X,
} from "lucide-react";
import type { PRIssueItem } from "@/lib/types";
import {
  countIssuesBySeverity,
  filterPRIssues,
  getCategoryBadgeMeta,
  getSeverityBadge,
  groupIssuesByFile,
  type IssueFilterTab,
} from "./prHelpers";

export { getCategoryBadgeMeta, getSeverityBadge } from "./prHelpers";

interface PRIssueChecklistProps {
  issues: PRIssueItem[];
  onFixSelected: (selectedIds: string[]) => Promise<{ fixPrUrl?: string } | void>;
  isFixing?: boolean;
  onToggleFixed?: (issueId: string, isFixed: boolean) => Promise<void>;
}

const FILTER_TABS: Array<{ id: IssueFilterTab; label: string }> = [
  { id: "all", label: "All" },
  { id: "blocking", label: "Blocking" },
  { id: "warning", label: "Warning" },
  { id: "suggestion", label: "Suggestion" },
  { id: "resolved", label: "Resolved" },
];

export const PRIssueChecklist: React.FC<PRIssueChecklistProps> = ({
  issues,
  onFixSelected,
  isFixing = false,
  onToggleFixed,
}) => {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeFilter, setActiveFilter] = useState<IssueFilterTab>("all");
  const [expandedFixes, setExpandedFixes] = useState<Record<string, boolean>>({});
  const [copiedFixId, setCopiedFixId] = useState<string | null>(null);
  const [fixResultUrl, setFixResultUrl] = useState<string | null>(null);
  const [fixError, setFixError] = useState<string | null>(null);

  const counts = useMemo(() => countIssuesBySeverity(issues), [issues]);
  const filteredIssues = useMemo(
    () => filterPRIssues(issues, activeFilter),
    [issues, activeFilter]
  );
  const groupedIssues = useMemo(
    () => groupIssuesByFile(filteredIssues),
    [filteredIssues]
  );

  const selectableVisibleIds = useMemo(
    () => filteredIssues.filter((i) => !i.isFixed).map((i) => i.id),
    [filteredIssues]
  );
  const allVisibleSelected =
    selectableVisibleIds.length > 0 &&
    selectableVisibleIds.every((id) => selectedIds.includes(id));

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSelectAllVisible = () => {
    if (allVisibleSelected) {
      setSelectedIds((prev) => prev.filter((id) => !selectableVisibleIds.includes(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...selectableVisibleIds])));
    }
  };

  const toggleExpandFix = (id: string) => {
    setExpandedFixes((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCopyFix = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFixId(id);
      setTimeout(() => {
        setCopiedFixId((cur) => (cur === id ? null : cur));
      }, 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleFixSubmit = async () => {
    if (selectedIds.length === 0 || isFixing) return;
    setFixError(null);
    setFixResultUrl(null);
    try {
      const res = await onFixSelected(selectedIds);
      if (res && res.fixPrUrl) {
        setFixResultUrl(res.fixPrUrl);
      }
      setSelectedIds([]);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to generate AI Fix PR";
      setFixError(msg);
    }
  };

  const getCategoryBadge = (cat: string) => {
    const meta = getCategoryBadgeMeta(cat);
    switch (cat.toLowerCase()) {
      case "security":
        return { icon: <ShieldAlert className="w-3 h-3" />, ...meta };
      case "bug":
        return { icon: <Bug className="w-3 h-3" />, ...meta };
      case "logical_error":
      case "logic":
        return { icon: <Code2 className="w-3 h-3" />, ...meta };
      case "blast_radius":
        return { icon: <Layers className="w-3 h-3" />, ...meta };
      case "test_gap":
        return { icon: <FlaskConical className="w-3 h-3" />, ...meta };
      case "ai_code":
        return { icon: <Bot className="w-3 h-3" />, ...meta };
      case "convention":
        return { icon: <BookOpen className="w-3 h-3" />, ...meta };
      default:
        return { icon: <FileCode className="w-3 h-3" />, ...meta };
    }
  };

  if (issues.length === 0) {
    return (
      <section className="bg-[#0c0d12] border border-white/[0.06] rounded-xl px-6 py-12 text-center space-y-2.5">
        <div className="w-11 h-11 rounded-full bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto">
          <CheckCircle2 className="w-5 h-5 text-emerald-400" />
        </div>
        <h3 className="text-sm font-semibold text-white">All clear — 0 issues found</h3>
        <p className="text-xs text-zinc-400 max-w-sm mx-auto leading-relaxed">
          No security risks, bugs, test gaps, or convention violations were detected in this review.
        </p>
      </section>
    );
  }

  return (
    <section className="bg-[#0c0d12] border border-white/[0.06] rounded-xl overflow-visible relative">
      {/* Header & Filter Bar */}
      <div className="p-4 sm:p-5 border-b border-white/[0.06] space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h3 className="text-sm font-semibold text-white tracking-tight">Findings</h3>
            <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-white/[0.05] text-zinc-300 border border-white/[0.08]">
              {counts.open} open
            </span>
            {counts.resolved > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                {counts.resolved} resolved
              </span>
            )}
          </div>

          {selectableVisibleIds.length > 0 && (
            <button
              type="button"
              onClick={handleSelectAllVisible}
              className="text-xs font-mono text-zinc-400 hover:text-zinc-100 px-2.5 py-1 rounded-md border border-white/[0.08] hover:border-white/[0.16] bg-white/[0.02] transition-colors cursor-pointer self-start sm:self-center"
            >
              {allVisibleSelected ? "Deselect all" : `Select all (${selectableVisibleIds.length})`}
            </button>
          )}
        </div>

        {/* Filter Tabs */}
        <div className="flex items-center gap-1 flex-wrap">
          {FILTER_TABS.map((tab) => {
            const count = counts[tab.id];
            const isActive = activeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveFilter(tab.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer border ${
                  isActive
                    ? "bg-white/[0.08] text-white border-white/[0.14]"
                    : "bg-transparent text-zinc-400 hover:text-zinc-200 hover:bg-white/[0.03] border-transparent"
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`text-[10px] font-mono px-1 rounded ${
                    isActive ? "text-zinc-200 bg-white/[0.08]" : "text-zinc-500"
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Inline Success Banner */}
      {fixResultUrl && (
        <div className="mx-4 sm:mx-5 mt-4 p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <div>
              <p className="font-semibold text-emerald-100">AI Fix PR created</p>
              <p className="text-[11px] text-emerald-300/80">
                Selected findings were pushed to a new branch on GitHub.
              </p>
            </div>
          </div>
          <a
            href={fixResultUrl}
            target="_blank"
            rel="noreferrer"
            className="px-3 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-black font-semibold rounded-md inline-flex items-center gap-1.5 shrink-0 self-start sm:self-center"
          >
            <span>View Fix PR</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      )}

      {/* Inline Error Banner */}
      {fixError && (
        <div className="mx-4 sm:mx-5 mt-4 p-3.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{fixError}</span>
          </div>
          <button
            type="button"
            onClick={() => setFixError(null)}
            className="text-rose-400 hover:text-rose-200 p-0.5 cursor-pointer shrink-0"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Grouped Issue Cards */}
      <div className="p-4 sm:p-5 space-y-5">
        {groupedIssues.length === 0 ? (
          <div className="py-10 text-center space-y-2">
            <p className="text-xs text-zinc-400">
              No findings match the <span className="font-mono text-zinc-200">{activeFilter}</span> filter.
            </p>
            <button
              type="button"
              onClick={() => setActiveFilter("all")}
              className="text-xs text-blue-400 hover:text-blue-300 underline underline-offset-4 cursor-pointer"
            >
              Show all findings
            </button>
          </div>
        ) : (
          groupedIssues.map((group) => (
            <div key={group.filePath} className="space-y-2">
              <div className="flex items-center justify-between gap-2 px-1">
                <div className="flex items-center gap-1.5 min-w-0 text-xs font-mono text-zinc-300">
                  <FileCode className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
                  <span className="truncate font-medium">{group.filePath}</span>
                </div>
                <span className="text-[10px] font-mono text-zinc-500 shrink-0">
                  {group.items.length} finding{group.items.length === 1 ? "" : "s"}
                </span>
              </div>

              <div className="space-y-2">
                {group.items.map((item) => {
                  const isSelected = selectedIds.includes(item.id);
                  const cat = getCategoryBadge(item.category);
                  const isFixExpanded = Boolean(expandedFixes[item.id]);

                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        if (!item.isFixed) toggleSelect(item.id);
                      }}
                      className={`rounded-lg border p-3.5 transition-colors ${
                        item.isFixed
                          ? "bg-[#090a0f]/60 border-white/[0.04] opacity-65"
                          : isSelected
                          ? "bg-blue-950/25 border-blue-500/50 cursor-pointer"
                          : "bg-[#090a0f] border-white/[0.06] hover:border-white/[0.12] cursor-pointer"
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        {item.isFixed ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 mt-0.5 shrink-0" />
                        ) : (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelect(item.id)}
                            onClick={(e) => e.stopPropagation()}
                            className="mt-0.5 w-4 h-4 rounded border-white/20 bg-[#0c0d12] text-blue-500 focus:ring-blue-500/40 cursor-pointer shrink-0 accent-blue-500"
                            aria-label={`Select finding ${item.title}`}
                          />
                        )}

                        <div className="flex-1 min-w-0 space-y-2">
                          {/* Top badges row */}
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-mono border ${getSeverityBadge(
                                item.severity
                              )}`}
                            >
                              {item.severity}
                            </span>

                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-medium border inline-flex items-center gap-1 ${cat.color}`}
                            >
                              {cat.icon}
                              {cat.label}
                            </span>

                            <span className="text-[11px] font-mono text-zinc-500 truncate max-w-full">
                              {item.filePath}:{item.line}
                            </span>

                            {onToggleFixed ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleFixed(item.id, !item.isFixed);
                                }}
                                className={`ml-auto text-[10px] font-mono px-2 py-0.5 rounded border transition-colors cursor-pointer shrink-0 ${
                                  item.isFixed
                                    ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/20"
                                    : "bg-white/[0.03] text-zinc-400 border-white/[0.08] hover:text-white hover:bg-white/[0.08]"
                                }`}
                              >
                                {item.isFixed ? "Resolved" : "Mark resolved"}
                              </button>
                            ) : item.isFixed ? (
                              <span className="ml-auto text-[10px] font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded shrink-0">
                                Fixed
                              </span>
                            ) : null}
                          </div>

                          {/* Title & Description */}
                          <div className="space-y-1">
                            <h4 className="text-sm font-medium text-zinc-100 leading-snug">
                              {item.title}
                            </h4>
                            <p className="text-xs text-zinc-400 leading-relaxed">
                              {item.description}
                            </p>
                          </div>

                          {/* Expandable Suggested Fix */}
                          {item.suggestedFix && (
                            <div
                              onClick={(e) => e.stopPropagation()}
                              className="rounded-md border border-white/[0.06] bg-[#0c0d12] overflow-hidden"
                            >
                              <div className="flex items-center justify-between px-3 py-1.5 hover:bg-white/[0.02] transition-colors">
                                <button
                                  type="button"
                                  onClick={() => toggleExpandFix(item.id)}
                                  className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-300 hover:text-white cursor-pointer flex-1 text-left"
                                >
                                  {isFixExpanded ? (
                                    <ChevronDown className="w-3.5 h-3.5 text-zinc-500" />
                                  ) : (
                                    <ChevronRight className="w-3.5 h-3.5 text-zinc-500" />
                                  )}
                                  <span>Suggested fix</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleCopyFix(item.id, item.suggestedFix || "")}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] transition-colors cursor-pointer"
                                  title="Copy suggested fix"
                                >
                                  {copiedFixId === item.id ? (
                                    <>
                                      <Check className="w-3 h-3 text-emerald-400" />
                                      <span className="text-emerald-300">Copied</span>
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="w-3 h-3" />
                                      <span>Copy</span>
                                    </>
                                  )}
                                </button>
                              </div>

                              {isFixExpanded && (
                                <pre className="px-3 py-2.5 border-t border-white/[0.06] text-[11px] font-mono text-emerald-200/90 whitespace-pre-wrap leading-relaxed overflow-x-auto bg-black/30">
                                  {item.suggestedFix}
                                </pre>
                              )}
                            </div>
                          )}

                          {item.fixPrUrl && (
                            <a
                              href={item.fixPrUrl}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-[11px] font-mono text-emerald-400 hover:text-emerald-300 hover:underline"
                            >
                              <span>View AI Fix PR on GitHub</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Sticky Action Bar when >= 1 issue selected */}
      {selectedIds.length > 0 && (
        <div className="sticky bottom-3 mx-4 sm:mx-5 mb-4 z-20 rounded-xl border border-white/[0.12] bg-[#090a0f]/95 backdrop-blur-md shadow-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs">
            <span className="px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-300 border border-blue-500/30 font-mono font-semibold">
              {selectedIds.length} selected
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-zinc-400 hover:text-zinc-200 transition-colors cursor-pointer"
            >
              Clear
            </button>
          </div>

          <button
            type="button"
            onClick={handleFixSubmit}
            disabled={isFixing}
            className="px-4 py-1.5 bg-white hover:bg-zinc-200 disabled:opacity-50 text-black rounded-lg font-semibold text-xs inline-flex items-center gap-2 transition-colors cursor-pointer"
          >
            {isFixing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Launching AI Fix Agent...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5" />
                <span>Fix Selected using AI</span>
              </>
            )}
          </button>
        </div>
      )}
    </section>
  );
};
