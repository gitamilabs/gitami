"use client";

import React, { useState, useEffect, useCallback, useMemo, Suspense } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { PRReviewCard } from "@/components/pr/PRReviewCard";
import { PRIssueChecklist } from "@/components/pr/PRIssueChecklist";
import {
  filterPullRequests,
  getRiskColor,
  isPRReviewed,
  sortPullRequestsForTriage,
  type PRStatusFilter,
} from "@/components/pr/prHelpers";
import { PRData } from "@/lib/types";
import { prApi } from "@/lib/api";
import { PRSkeleton } from "@/components/ui/PageSkeletons";
import { useAuthStore } from "@/store/authStore";
import { useProjectStore } from "@/store/projectStore";
import {
  GitPullRequest,
  RefreshCw,
  AlertCircle,
  Search,
  X,
} from "lucide-react";

const STATUS_FILTERS: Array<{ id: PRStatusFilter; label: string }> = [
  { id: "all", label: "All" },
  { id: "reviewed", label: "Reviewed" },
  { id: "pending", label: "Pending" },
];

function PRReviewContent() {
  const params = useParams();
  const searchParams = useSearchParams();
  const projectSlug = (params?.projectSlug as string) || "";

  const token = useAuthStore((s) => s.token);
  const activeProject = useProjectStore(
    (s) => s.activeProject || s.projects[0] || null,
  );

  const [pullRequestsList, setPullRequestsList] = useState<PRData[]>([]);
  const [selectedPR, setSelectedPR] = useState<PRData | null>(null);
  const [selectedRepoFilter, setSelectedRepoFilter] = useState<string>(
    searchParams.get("repoFullName") || "all"
  );
  const [statusFilter, setStatusFilter] = useState<PRStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [isEvaluatingPR, setIsEvaluatingPR] = useState<boolean>(false);
  const [isFixingPR, setIsFixingPR] = useState<boolean>(false);
  const [isDeletingPR, setIsDeletingPR] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const projectRepos = activeProject?.repositories || [];

  const loadPRs = useCallback(async () => {
    if (!token || !activeProject?.id) return;
    setIsLoading(true);
    setActionError(null);
    setLoadError(null);
    try {
      const repoFilter = selectedRepoFilter === "all" ? undefined : selectedRepoFilter;
      const res = await prApi.listPullRequests(repoFilter, token, activeProject.id);
      const data = sortPullRequestsForTriage(res.pullRequests || []);
      setPullRequestsList(data);
      if (data.length > 0) {
        setSelectedPR((prev) =>
          prev ? data.find((p) => p.id === prev.id) ?? data[0] ?? null : data[0] ?? null
        );
      } else {
        setSelectedPR(null);
      }
    } catch (err: unknown) {
      console.warn("Could not load pull requests:", err);
      const message = err instanceof Error ? err.message : "Failed to load pull requests";
      setLoadError(message);
    } finally {
      setIsLoading(false);
    }
  }, [selectedRepoFilter, token, activeProject?.id]);

  const handleSyncPRs = async () => {
    setIsSyncing(true);
    setActionError(null);
    setLoadError(null);
    setNotice(null);
    try {
      const repoFilter = selectedRepoFilter === "all" ? undefined : selectedRepoFilter;
      await prApi.syncPullRequests(token || undefined, repoFilter);
      await loadPRs();
      setNotice("Synced pull requests from GitHub.");
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to sync pull requests from GitHub";
      setActionError(message);
      setLoadError(message);
    } finally {
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    loadPRs();
  }, [loadPRs]);

  const filteredPRs = useMemo(
    () =>
      sortPullRequestsForTriage(
        filterPullRequests(pullRequestsList, {
          query: searchQuery,
          status: statusFilter,
          repo: selectedRepoFilter,
        })
      ),
    [pullRequestsList, searchQuery, statusFilter, selectedRepoFilter]
  );

  const statusCounts = useMemo(() => {
    let reviewed = 0;
    for (const pr of pullRequestsList) {
      if (isPRReviewed(pr)) reviewed += 1;
    }
    return {
      all: pullRequestsList.length,
      reviewed,
      pending: pullRequestsList.length - reviewed,
    };
  }, [pullRequestsList]);

  useEffect(() => {
    if (filteredPRs.length === 0) return;
    if (!selectedPR || !filteredPRs.some((pr) => pr.id === selectedPR.id)) {
      setSelectedPR(filteredPRs[0] ?? null);
    }
  }, [filteredPRs, selectedPR]);

  const handleEvaluate = async (prId: string) => {
    setIsEvaluatingPR(true);
    setActionError(null);
    setNotice(null);
    try {
      const res = await prApi.reviewPullRequest(prId, token || undefined);
      if (res.status === "skipped_ai_fix") {
        setNotice(res.reason || "Review skipped for AI-generated fix PR.");
        return;
      }
      if (res.pullRequest && res.pullRequest.id) {
        const updatedPr = res.pullRequest;
        setSelectedPR(updatedPr);
        setPullRequestsList((prev) =>
          prev.map((pr) => (pr.id === prId ? updatedPr : pr))
        );
      } else if ((res.pullRequest as { status?: string } | undefined)?.status === "skipped_ai_fix") {
        setNotice(
          (res.pullRequest as { reason?: string } | undefined)?.reason ||
            "Review skipped for AI-generated fix PR."
        );
      }
    } catch (err: unknown) {
      setActionError(
        err instanceof Error ? err.message : "Failed to trigger automated review"
      );
    } finally {
      setIsEvaluatingPR(false);
    }
  };

  const handleFixSelected = async (prId: string, issueIds: string[]) => {
    setIsFixingPR(true);
    setActionError(null);
    try {
      const res = await prApi.fixSelectedIssues(prId, issueIds, token || undefined);
      await loadPRs();
      return { fixPrUrl: res.fixPrUrl };
    } catch (err: unknown) {
      console.error("Failed to execute auto-fix:", err);
      setActionError(err instanceof Error ? err.message : "Failed to execute auto-fix");
      throw err;
    } finally {
      setIsFixingPR(false);
    }
  };

  const handleDeletePR = async (prId: string) => {
    if (!token) return;
    if (!window.confirm("Are you sure you want to delete this PR and its review data?")) return;
    setIsDeletingPR(true);
    setActionError(null);
    try {
      await prApi.deletePullRequest(token, prId);
      setSelectedPR(null);
      await loadPRs();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : "Failed to delete PR");
    } finally {
      setIsDeletingPR(false);
    }
  };

  const handleToggleFixed = async (issueId: string, isFixed: boolean) => {
    if (!token) return;
    try {
      await prApi.updateIssue(token, issueId, { isFixed });
      const activeId = selectedPR?.id;
      setSelectedPR((prev) => {
        if (!prev) return null;
        return {
          ...prev,
          issues: prev.issues?.map((i) => (i.id === issueId ? { ...i, isFixed } : i)),
        };
      });
      setPullRequestsList((prev) =>
        prev.map((pr) =>
          pr.id === activeId
            ? {
                ...pr,
                issues: pr.issues?.map((i) => (i.id === issueId ? { ...i, isFixed } : i)),
              }
            : pr
        )
      );
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : "Failed to update issue status");
    }
  };

  if (isLoading && pullRequestsList.length === 0) {
    return (
      <div className="p-6 max-w-6xl w-full mx-auto">
        <PRSkeleton />
      </div>
    );
  }

  if (loadError && pullRequestsList.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 bg-[#0c0d12]">
        <div className="py-12 text-center space-y-4 max-w-md mx-auto">
          <div className="w-12 h-12 rounded-xl bg-rose-500/10 border border-rose-500/20 flex items-center justify-center mx-auto text-rose-400">
            <AlertCircle className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-white">Failed to load pull requests</h2>
            <p className="text-xs text-rose-300 font-mono mt-1">{loadError}</p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={loadPRs}
            leftIcon={<RefreshCw className="w-3 h-3 text-zinc-400" />}
            className="rounded-md text-xs font-mono"
          >
            Retry
          </Button>
        </div>
      </div>
    );
  }

  if (pullRequestsList.length === 0) {
    return (
      <div className="flex-1 flex flex-col bg-[#0c0d12] text-zinc-200">
        <div className="px-6 py-4 border-b border-white/[0.06] flex items-center justify-between gap-4">
          <div>
            <h1 className="text-base font-semibold text-white tracking-tight">PR Reviews</h1>
            <p className="text-xs text-zinc-400 mt-0.5">
              Automated risk &amp; blast radius evaluation for {activeProject?.name || projectSlug}.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {projectRepos.length > 1 && (
              <select
                value={selectedRepoFilter}
                onChange={(e) => {
                  setSelectedRepoFilter(e.target.value);
                  setSelectedPR(null);
                }}
                className="bg-[#090a0f] border border-white/[0.08] rounded-md px-2.5 py-1.5 text-xs text-zinc-300 font-mono focus:outline-none focus:border-white/20"
              >
                <option value="all">All Repositories</option>
                {projectRepos.map((r) => (
                  <option key={r.id} value={r.fullName} className="bg-[#0c0d12] text-zinc-200">
                    {r.name}
                  </option>
                ))}
              </select>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={loadPRs}
              isLoading={isLoading}
              leftIcon={<RefreshCw className="w-3 h-3 text-zinc-400" />}
              className="rounded-md text-xs font-mono"
            >
              Refresh
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleSyncPRs}
              isLoading={isSyncing}
              leftIcon={<GitPullRequest className="w-3 h-3" />}
              className="rounded-md text-xs font-mono"
            >
              Sync PRs
            </Button>
          </div>
        </div>

        <div className="flex-1 flex items-center justify-center p-8">
          <div className="text-center space-y-3 max-w-sm mx-auto">
            <div className="w-12 h-12 rounded-xl bg-[#090a0f] border border-white/[0.06] flex items-center justify-center mx-auto text-zinc-400">
              <GitPullRequest className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">No pull requests found</h2>
              <p className="text-xs text-zinc-400 mt-1">
                Sync pull requests from GitHub or select another repository filter.
              </p>
            </div>
            <Button
              variant="primary"
              size="sm"
              onClick={handleSyncPRs}
              isLoading={isSyncing}
              leftIcon={<RefreshCw className="w-3 h-3" />}
              className="rounded-md text-xs font-mono"
            >
              Sync from GitHub
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col lg:flex-row min-h-0 h-full bg-[#0c0d12] text-zinc-200 overflow-hidden">
      {/* Left Master Sidebar */}
      <aside className="w-full lg:w-80 xl:w-[340px] shrink-0 bg-[#090a0f] border-b lg:border-b-0 lg:border-r border-white/[0.06] flex flex-col max-h-[42vh] lg:max-h-none lg:h-full">
        {/* Sidebar Header */}
        <div className="p-3.5 border-b border-white/[0.06] space-y-3 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-sm font-semibold text-white tracking-tight truncate">
                PR Reviews
              </h1>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/[0.05] text-zinc-400 border border-white/[0.08]">
                {filteredPRs.length}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleSyncPRs}
                disabled={isSyncing || isLoading}
                className="px-2 py-1 rounded-md text-[11px] font-medium text-zinc-200 hover:text-white bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.08] transition-colors cursor-pointer disabled:opacity-50 inline-flex items-center gap-1"
                title="Sync pull requests from GitHub"
                aria-label="Sync pull requests from GitHub"
              >
                <GitPullRequest className={`w-3 h-3 ${isSyncing ? "animate-pulse" : ""}`} />
                <span>Sync</span>
              </button>
              <button
                type="button"
                onClick={loadPRs}
                disabled={isLoading || isSyncing}
                className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05] border border-white/[0.06] transition-colors cursor-pointer disabled:opacity-50"
                title="Refresh pull requests"
                aria-label="Refresh pull requests"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {/* Search */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search #number, title, branch..."
              className="w-full pl-8 pr-7 py-1.5 bg-[#0c0d12] border border-white/[0.08] rounded-md text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-white/20 transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Repo filter (if multiple repos) */}
          {projectRepos.length > 1 && (
            <select
              value={selectedRepoFilter}
              onChange={(e) => {
                setSelectedRepoFilter(e.target.value);
                setSelectedPR(null);
              }}
              className="w-full bg-[#0c0d12] border border-white/[0.08] rounded-md px-2.5 py-1.5 text-xs text-zinc-300 font-mono focus:outline-none focus:border-white/20 cursor-pointer"
            >
              <option value="all">All Repositories</option>
              {projectRepos.map((r) => (
                <option key={r.id} value={r.fullName} className="bg-[#0c0d12] text-zinc-200">
                  {r.name}
                </option>
              ))}
            </select>
          )}

          {/* Status Filter Pills */}
          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#0c0d12] border border-white/[0.06]">
            {STATUS_FILTERS.map((f) => {
              const isActive = statusFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`flex-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                    isActive
                      ? "bg-white/[0.08] text-white"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {f.label}
                  <span className="ml-1 text-[10px] font-mono text-zinc-500">
                    {statusCounts[f.id]}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* PR List */}
        <div className="flex-1 overflow-y-auto divide-y divide-white/[0.05]">
          {filteredPRs.length === 0 ? (
            <div className="p-6 text-center space-y-2">
              <p className="text-xs text-zinc-400">No PRs match your filters.</p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setStatusFilter("all");
                }}
                className="text-xs text-blue-400 hover:text-blue-300 underline underline-offset-4 cursor-pointer"
              >
                Clear filters
              </button>
            </div>
          ) : (
            filteredPRs.map((pr) => {
              const isSelected = selectedPR?.id === pr.id;
              const reviewed = isPRReviewed(pr);
              const riskScore = pr.review?.riskScore ?? null;
              const repoShort = pr.repoFullName.split("/").pop() || pr.repoFullName;

              return (
                <button
                  key={pr.id}
                  type="button"
                  onClick={() => setSelectedPR(pr)}
                  className={`w-full px-3.5 py-3 text-left transition-colors cursor-pointer relative ${
                    isSelected
                      ? "bg-white/[0.06] text-white"
                      : "hover:bg-white/[0.03] text-zinc-300"
                  }`}
                >
                  {isSelected && (
                    <span className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-blue-400" />
                  )}

                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          reviewed ? "bg-emerald-400" : "bg-amber-400"
                        }`}
                      />
                      <span className="text-[11px] font-mono text-zinc-400 shrink-0">
                        #{pr.prNumber}
                      </span>
                      <span className="text-xs font-medium text-zinc-100 truncate">
                        {pr.title}
                      </span>
                    </div>

                    {reviewed && typeof riskScore === "number" ? (
                      <span
                        className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border shrink-0 ${getRiskColor(
                          riskScore
                        )}`}
                      >
                        {Math.round(riskScore)}
                      </span>
                    ) : (
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-300 border border-amber-500/20 shrink-0">
                        Pending
                      </span>
                    )}
                  </div>

                  <div className="mt-1.5 pl-3 text-[11px] font-mono text-zinc-500 truncate">
                    {repoShort} • {pr.headBranch} → {pr.baseBranch}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Right Detail Review Workspace */}
      <div className="flex-1 overflow-y-auto bg-[#0c0d12]">
        <div className="p-5 sm:p-6 lg:p-8 max-w-4xl w-full mx-auto space-y-5">
          {notice && (
            <div className="p-3 rounded-lg bg-blue-500/10 border border-blue-500/25 text-blue-200 text-xs flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-blue-400" />
                <span>{notice}</span>
              </div>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-blue-400 hover:text-blue-200 cursor-pointer"
                aria-label="Dismiss notice"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {actionError && (
            <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200 text-xs flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                <span>{actionError}</span>
              </div>
              <button
                type="button"
                onClick={() => setActionError(null)}
                className="text-rose-400 hover:text-rose-200 cursor-pointer"
                aria-label="Dismiss error"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {selectedPR ? (
            <>
              <PRReviewCard
                review={selectedPR.review || null}
                issues={selectedPR.issues || []}
                prNumber={selectedPR.prNumber}
                title={selectedPR.title}
                author={selectedPR.authorLogin}
                headBranch={selectedPR.headBranch}
                baseBranch={selectedPR.baseBranch}
                htmlUrl={selectedPR.htmlUrl}
                onEvaluateNow={() => handleEvaluate(selectedPR.id)}
                isEvaluating={isEvaluatingPR}
                onDelete={() => handleDeletePR(selectedPR.id)}
                isDeleting={isDeletingPR}
              />

              {selectedPR.review && (
                <PRIssueChecklist
                  issues={selectedPR.issues || []}
                  onFixSelected={(ids) => handleFixSelected(selectedPR.id, ids)}
                  isFixing={isFixingPR}
                  onToggleFixed={handleToggleFixed}
                />
              )}
            </>
          ) : (
            <div className="py-20 text-center space-y-2">
              <GitPullRequest className="w-6 h-6 text-zinc-500 mx-auto" />
              <p className="text-xs text-zinc-400">Select a pull request to inspect its review.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function PRsPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6 max-w-6xl w-full mx-auto">
          <PRSkeleton />
        </div>
      }
    >
      <PRReviewContent />
    </Suspense>
  );
}
