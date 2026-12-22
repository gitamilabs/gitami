"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useShallow } from "zustand/react/shallow";
import {
  FolderGit2,
  ArrowRight,
  Plus,
  GitBranch,
  GitPullRequest,
  Play,
  ShieldAlert,
  Share2,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  Pencil,
  Trash2,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { useProjectStore } from "@/store/projectStore";
import { useBuildStore } from "@/store/buildStore";
import { useAuthStore } from "@/store/authStore";
import { prApi } from "@/lib/api";
import { PRData } from "@/lib/types";
import {
  countIssuesBySeverity,
  getRiskColor,
  isPRReviewed,
  sortPullRequestsForTriage,
} from "@/components/pr/prHelpers";
import { ConnectRepositoryModal } from "@/components/repositories/ConnectRepositoryModal";
import { EditProjectModal } from "@/components/projects/EditProjectModal";
import { DeleteProjectModal } from "@/components/projects/DeleteProjectModal";

function formatRelativeTime(dateString?: string | null): string {
  if (!dateString) return "—";
  const diff = Date.now() - new Date(dateString).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export default function ProjectOverviewPage() {
  const params = useParams();
  const router = useRouter();
  const teamSlug = (params?.teamSlug as string) || "";
  const projectSlug = (params?.projectSlug as string) || "";

  const token = useAuthStore((s) => s.token);
  const { projects, activeProject: storeActiveProject, fetchProjectDetails } = useProjectStore(
    useShallow((s) => ({
      projects: s.projects,
      activeProject: s.activeProject,
      fetchProjectDetails: s.fetchProjectDetails,
    }))
  );
  const { startBuild, builds } = useBuildStore(
    useShallow((s) => ({
      startBuild: s.startBuild,
      builds: s.builds,
    }))
  );

  const [isConnectModalOpen, setIsConnectModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [isSyncingRepoId, setIsSyncingRepoId] = useState<string | null>(null);
  const [prs, setPrs] = useState<PRData[]>([]);
  const [isLoadingPrs, setIsLoadingPrs] = useState(false);

  const activeProject =
    storeActiveProject?.slug === projectSlug || storeActiveProject?.id === projectSlug
      ? storeActiveProject
      : projects.find((p) => p.slug === projectSlug || p.id === projectSlug) || null;

  const repos = activeProject?.repositories || [];
  const activeBuilds = builds.filter((b) => b.status === "RUNNING" || b.status === "QUEUED");
  const latestBuild = activeBuilds[0] || activeProject?.latestBuild;
  const projectBase = `/${teamSlug}/${projectSlug}`;

  useEffect(() => {
    if (!token || !activeProject?.id) return;
    const controller = new AbortController();
    setIsLoadingPrs(true);
    prApi
      .listPullRequests(undefined, token, activeProject.id, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setPrs(sortPullRequestsForTriage(res.pullRequests || []));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setPrs([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setIsLoadingPrs(false);
      });
    return () => controller.abort();
  }, [token, activeProject?.id]);

  const metrics = useMemo(() => {
    let openCount = 0;
    let highRiskCount = 0;
    let blockingFindings = 0;
    let pendingReviews = 0;

    for (const pr of prs) {
      if (pr.state === "open") openCount += 1;
      if (!isPRReviewed(pr)) {
        pendingReviews += 1;
      } else if ((pr.review?.riskScore ?? 0) >= 75) {
        highRiskCount += 1;
      }
      if (Array.isArray(pr.issues)) {
        blockingFindings += countIssuesBySeverity(pr.issues).blocking;
      }
    }

    return {
      openCount,
      highRiskCount,
      blockingFindings,
      pendingReviews,
      totalPrs: prs.length,
    };
  }, [prs]);

  const attentionPRs = useMemo(() => {
    const prioritized = prs.filter(
      (pr) => pr.state === "open" || (pr.review?.riskScore ?? 0) >= 40
    );
    return (prioritized.length > 0 ? prioritized : prs).slice(0, 5);
  }, [prs]);

  const handleSyncRepo = async (repoId: string, branch = "main") => {
    if (!token || !activeProject) return;
    setIsSyncingRepoId(repoId);
    try {
      await startBuild(token, activeProject.id, repoId, branch);
      await fetchProjectDetails(token, projectSlug, true);
    } catch (err) {
      console.error("Failed to start sync:", err);
    } finally {
      setIsSyncingRepoId(null);
    }
  };

  if (repos.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 bg-[#0c0d12]">
        <div className="max-w-md w-full text-center space-y-5 py-12">
          <div className="w-11 h-11 rounded-lg bg-white/[0.04] border border-white/[0.08] flex items-center justify-center mx-auto text-zinc-300">
            <FolderGit2 className="w-5 h-5" />
          </div>

          <div className="space-y-1.5">
            <h1 className="text-base font-semibold text-white tracking-tight">
              Connect a repository to start
            </h1>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Link a GitHub repository to track open PRs, run risk reviews, and map dependencies.
            </p>
          </div>

          <div className="flex items-center justify-center gap-2.5">
            <button
              onClick={() => setIsConnectModalOpen(true)}
              className="inline-flex items-center justify-center gap-1.5 py-2 px-4 rounded-md bg-white hover:bg-zinc-200 text-black text-xs font-semibold transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Connect Repository</span>
            </button>
            {activeProject && (
              <button
                onClick={() => setIsDeleteModalOpen(true)}
                className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-md bg-white/[0.04] hover:bg-rose-500/15 border border-white/[0.08] hover:border-rose-500/30 text-zinc-300 hover:text-rose-300 text-xs font-medium transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Delete</span>
              </button>
            )}
          </div>

          {activeProject && (
            <>
              <ConnectRepositoryModal
                isOpen={isConnectModalOpen}
                onClose={() => setIsConnectModalOpen(false)}
                teamSlug={teamSlug}
                projectSlug={projectSlug}
                projectId={activeProject.id}
                onSuccess={() => {
                  if (token) fetchProjectDetails(token, projectSlug, true);
                }}
              />
              <DeleteProjectModal
                isOpen={isDeleteModalOpen}
                onClose={() => setIsDeleteModalOpen(false)}
                project={activeProject}
                onSuccess={() => router.push(`/${teamSlug}`)}
              />
            </>
          )}
        </div>
      </div>
    );
  }

  const indexReady = latestBuild?.status === "COMPLETED";
  const indexRunning = latestBuild?.status === "RUNNING" || latestBuild?.status === "QUEUED";
  const stats = latestBuild?.stats;

  return (
    <div className="p-6 md:p-8 max-w-6xl w-full mx-auto space-y-6 text-zinc-200">
      {/* Header Strip */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-white/[0.06]">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-lg font-semibold text-white tracking-tight font-mono truncate">
              {activeProject?.name || projectSlug}
            </h1>
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                indexRunning
                  ? "bg-blue-500/10 text-blue-300 border-blue-500/20"
                  : indexReady
                  ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/20"
                  : "bg-zinc-500/10 text-zinc-400 border-white/[0.08]"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  indexRunning
                    ? "bg-blue-400 animate-pulse"
                    : indexReady
                    ? "bg-emerald-400"
                    : "bg-zinc-500"
                }`}
              />
              {indexRunning
                ? "Syncing"
                : indexReady
                ? `Synced ${formatRelativeTime(latestBuild?.completedAt || latestBuild?.createdAt)}`
                : "Not synced"}
            </span>
          </div>
          {activeProject?.description && (
            <p className="text-xs text-zinc-400 mt-1 truncate">{activeProject.description}</p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Link
            href={`${projectBase}/prs`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white hover:bg-zinc-200 text-black text-xs font-semibold transition-colors"
          >
            <GitPullRequest className="w-3.5 h-3.5" />
            <span>Review PRs</span>
          </Link>
          <button
            onClick={() => setIsConnectModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.08] text-zinc-200 text-xs font-medium transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Repo</span>
          </button>
          <button
            onClick={() => setIsEditModalOpen(true)}
            className="p-1.5 rounded-md bg-white/[0.03] hover:bg-white/[0.08] border border-white/[0.08] text-zinc-400 hover:text-white transition-colors cursor-pointer"
            title="Project settings"
            aria-label="Project settings"
          >
            <Pencil className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => setIsDeleteModalOpen(true)}
            className="p-1.5 rounded-md bg-white/[0.03] hover:bg-rose-500/15 border border-white/[0.08] hover:border-rose-500/30 text-zinc-400 hover:text-rose-300 transition-colors cursor-pointer"
            title="Delete project"
            aria-label="Delete project"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 4 High-Signal Maintainer KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Link
          href={`${projectBase}/prs`}
          className="p-4 rounded-xl border border-white/[0.06] bg-[#0f1117] hover:border-white/[0.14] transition-colors group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500">
            <span>Open PRs</span>
            <GitPullRequest className="w-3.5 h-3.5 text-zinc-500 group-hover:text-zinc-300" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-white tabular-nums">
              {isLoadingPrs ? "—" : metrics.openCount}
            </span>
            <span className="text-[11px] text-zinc-500 font-mono">
              {metrics.highRiskCount > 0
                ? `${metrics.highRiskCount} high risk`
                : `${metrics.totalPrs} tracked`}
            </span>
          </div>
        </Link>

        <Link
          href={`${projectBase}/prs`}
          className="p-4 rounded-xl border border-white/[0.06] bg-[#0f1117] hover:border-white/[0.14] transition-colors group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500">
            <span>Blocking Findings</span>
            <ShieldAlert
              className={`w-3.5 h-3.5 ${
                metrics.blockingFindings > 0 ? "text-rose-400" : "text-zinc-500"
              }`}
            />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span
              className={`text-2xl font-semibold tabular-nums ${
                metrics.blockingFindings > 0 ? "text-rose-300" : "text-white"
              }`}
            >
              {isLoadingPrs ? "—" : metrics.blockingFindings}
            </span>
            <span className="text-[11px] text-zinc-500 font-mono">
              {metrics.blockingFindings > 0 ? "needs fix" : "all clear"}
            </span>
          </div>
        </Link>

        <Link
          href={`${projectBase}/builds`}
          className="p-4 rounded-xl border border-white/[0.06] bg-[#0f1117] hover:border-white/[0.14] transition-colors group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500">
            <span>Index Freshness</span>
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                indexRunning ? "text-blue-400 animate-spin" : "text-zinc-500"
              }`}
            />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-white">
              {indexRunning ? "Syncing" : indexReady ? "Ready" : "Idle"}
            </span>
            <span className="text-[11px] text-zinc-500 font-mono">
              {latestBuild?.stats?.duration_seconds
                ? `${Math.round(latestBuild.stats.duration_seconds)}s`
                : latestBuild?.branch || "main"}
            </span>
          </div>
        </Link>

        <Link
          href={`${projectBase}/graph`}
          className="p-4 rounded-xl border border-white/[0.06] bg-[#0f1117] hover:border-white/[0.14] transition-colors group"
        >
          <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500">
            <span>Code Coverage</span>
            <Share2 className="w-3.5 h-3.5 text-zinc-500 group-hover:text-zinc-300" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-white tabular-nums">
              {stats?.files_parsed ?? 0}
            </span>
            <span className="text-[11px] text-zinc-500 font-mono">
              files · {stats?.symbols_parsed ?? 0} symbols
            </span>
          </div>
        </Link>
      </div>

      {/* Needs Attention: PR Triage Queue */}
      <section className="rounded-xl border border-white/[0.06] bg-[#0f1117] overflow-hidden">
        <div className="px-4 py-3 border-b border-white/[0.06] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h2 className="text-xs font-semibold text-white tracking-tight">
              Needs Attention
            </h2>
            {metrics.highRiskCount > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-300 border border-rose-500/20 text-[10px] font-mono">
                {metrics.highRiskCount} high risk
              </span>
            )}
          </div>
          <Link
            href={`${projectBase}/prs`}
            className="text-[11px] text-zinc-400 hover:text-white inline-flex items-center gap-1 transition-colors"
          >
            <span>All PRs ({metrics.totalPrs})</span>
            <ArrowRight className="w-3 h-3" />
          </Link>
        </div>

        {isLoadingPrs ? (
          <div className="p-8 text-center text-xs text-zinc-500 flex items-center justify-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Loading pull requests...</span>
          </div>
        ) : attentionPRs.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 mx-auto" />
            <p className="text-xs text-zinc-300 font-medium">No pull requests synced yet</p>
            <Link
              href={`${projectBase}/prs`}
              className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white underline underline-offset-4"
            >
              <span>Sync PRs from GitHub</span>
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-white/[0.05]">
            {attentionPRs.map((pr) => {
              const reviewed = isPRReviewed(pr);
              const score = pr.review?.riskScore ?? 0;
              const issueCounts = countIssuesBySeverity(pr.issues || []);
              return (
                <Link
                  key={pr.id}
                  href={`${projectBase}/prs`}
                  className="px-4 py-3 flex items-center justify-between gap-4 hover:bg-white/[0.02] transition-colors group"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-mono text-zinc-500 shrink-0">
                        #{pr.prNumber}
                      </span>
                      <span className="text-xs font-medium text-white truncate group-hover:text-zinc-100">
                        {pr.title}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 mt-1 text-[11px] font-mono text-zinc-500 truncate">
                      <span>{pr.repoFullName.split("/").pop()}</span>
                      <span>·</span>
                      <span>
                        {pr.headBranch} → {pr.baseBranch}
                      </span>
                      {reviewed && issueCounts.blocking > 0 && (
                        <>
                          <span>·</span>
                          <span className="text-rose-400 inline-flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" />
                            {issueCounts.blocking} blocking
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    {reviewed ? (
                      <span
                        className={`px-2 py-0.5 rounded border text-[11px] font-mono font-semibold tabular-nums ${getRiskColor(
                          score
                        )}`}
                      >
                        {score}/100
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded border border-white/[0.08] bg-white/[0.03] text-[10px] font-mono text-zinc-400">
                        Pending
                      </span>
                    )}
                    <ArrowRight className="w-3.5 h-3.5 text-zinc-600 group-hover:text-white transition-colors" />
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>

      {/* Connected Repositories (Compact Maintainer Table) */}
      <section className="rounded-xl border border-white/[0.06] bg-[#0f1117] overflow-hidden">
        <div className="px-4 py-3 border-b border-white/[0.06] flex items-center justify-between">
          <h2 className="text-xs font-semibold text-white tracking-tight">
            Repositories ({repos.length})
          </h2>
          <Link
            href={`${projectBase}/repositories`}
            className="text-[11px] text-zinc-400 hover:text-white inline-flex items-center gap-1 transition-colors"
          >
            <span>Manage</span>
            <ArrowRight className="w-3 h-3" />
          </Link>
        </div>

        <div className="divide-y divide-white/[0.05]">
          {repos.map((repo) => {
            const isSyncing = isSyncingRepoId === repo.id;
            return (
              <div
                key={repo.id}
                className="px-4 py-3 flex items-center justify-between gap-4 hover:bg-white/[0.02] transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-mono font-medium text-white truncate">
                      {repo.fullName}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[10px] font-mono text-zinc-500">
                      <GitBranch className="w-3 h-3" />
                      {repo.defaultBranch || "main"}
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-500 font-mono mt-0.5">
                    Updated {formatRelativeTime(repo.updatedAt)}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <Link
                    href={`${projectBase}/graph?repo=${encodeURIComponent(repo.fullName)}`}
                    className="px-2.5 py-1 rounded-md bg-white/[0.03] hover:bg-white/[0.08] border border-white/[0.08] text-zinc-300 hover:text-white text-[11px] font-medium transition-colors inline-flex items-center gap-1"
                  >
                    <Share2 className="w-3 h-3" />
                    <span>Map</span>
                  </Link>
                  <button
                    onClick={() => handleSyncRepo(repo.id, repo.defaultBranch || "main")}
                    disabled={isSyncing}
                    className="px-2.5 py-1 rounded-md bg-white/[0.03] hover:bg-white/[0.08] border border-white/[0.08] text-zinc-300 hover:text-white text-[11px] font-medium transition-colors inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    {isSyncing ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Play className="w-3 h-3 text-emerald-400" />
                    )}
                    <span>Sync</span>
                  </button>
                  {repo.htmlUrl && (
                    <a
                      href={repo.htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.05] transition-colors"
                      title="Open on GitHub"
                      aria-label="Open on GitHub"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {activeProject && (
        <>
          <ConnectRepositoryModal
            isOpen={isConnectModalOpen}
            onClose={() => setIsConnectModalOpen(false)}
            teamSlug={teamSlug}
            projectSlug={projectSlug}
            projectId={activeProject.id}
            onSuccess={() => {
              if (token) fetchProjectDetails(token, projectSlug, true);
            }}
          />
          <EditProjectModal
            isOpen={isEditModalOpen}
            onClose={() => setIsEditModalOpen(false)}
            project={activeProject}
            onSuccess={() => {
              if (token) fetchProjectDetails(token, projectSlug, true);
            }}
          />
          <DeleteProjectModal
            isOpen={isDeleteModalOpen}
            onClose={() => setIsDeleteModalOpen(false)}
            project={activeProject}
            onSuccess={() => router.push(`/${teamSlug}`)}
          />
        </>
      )}
    </div>
  );
}
