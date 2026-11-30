import type { DashboardData } from "../models";
import type { SearchResult } from "./types";

export const searchDashboard = (data: DashboardData, query: string): SearchResult[] => {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];

  const projectMatches = data.projects
    .filter((project) => project.title.toLowerCase().includes(normalized))
    .map((project) => ({
      projectId: project.id,
      projectName: project.title,
      entityType: "project" as const,
      entityId: project.id,
      text: project.title,
    }));

  const ideaMatches = data.ideas
    .filter((idea) => idea.text.toLowerCase().includes(normalized) || idea.description.toLowerCase().includes(normalized))
    .map((idea) => {
      const projectName = data.projects.find((project) => project.id === idea.projectId)?.title ?? "Unknown project";
      return {
        projectId: idea.projectId,
        projectName,
        entityType: "idea" as const,
        entityId: idea.id,
        text: idea.text,
        meta: idea.description,
      };
    });

  const taskMatches = data.tasks
    .filter((task) => task.title.toLowerCase().includes(normalized) || task.details.toLowerCase().includes(normalized))
    .map((task) => {
      const projectName = data.projects.find((project) => project.id === task.projectId)?.title ?? "Unknown project";
      return {
        projectId: task.projectId,
        projectName,
        entityType: "task" as const,
        entityId: task.id,
        text: task.title,
        meta: task.details,
      };
    });

  const noteMatches = data.notes
    .filter((note) => note.title.toLowerCase().includes(normalized) || note.markdown.toLowerCase().includes(normalized))
    .map((note) => {
      const projectName = data.projects.find((project) => project.id === note.projectId)?.title ?? "Unknown project";
      return {
        projectId: note.projectId,
        projectName,
        entityType: "note" as const,
        entityId: note.id,
        text: note.title,
        meta: note.section,
      };
    });

  const decisionMatches = data.architectureDecisions
    .filter((item) => item.title.toLowerCase().includes(normalized) || item.decision.toLowerCase().includes(normalized))
    .map((decision) => {
      const projectName = data.projects.find((project) => decision.projectId === project.id)?.title ?? "Unknown project";
      return {
        projectId: decision.projectId,
        projectName,
        entityType: "architecture_decision" as const,
        entityId: decision.id,
        text: decision.title,
        meta: decision.decision,
      };
    });

  const promptMatches = data.codexPrompts
    .filter((prompt) => prompt.title.toLowerCase().includes(normalized) || prompt.prompt.toLowerCase().includes(normalized))
    .map((prompt) => {
      const projectName = data.projects.find((project) => prompt.projectId === project.id)?.title ?? "Unknown project";
      return {
        projectId: prompt.projectId,
        projectName,
        entityType: "codex_prompt" as const,
        entityId: prompt.id,
        text: prompt.title,
        meta: prompt.purpose,
      };
    });

  const brainDumpMatches = data.brainDumps
    .filter((entry) => entry.text.toLowerCase().includes(normalized))
    .map((entry) => {
      const projectName = data.projects.find((project) => entry.projectId === project.id)?.title ?? "Unknown project";
      return {
        projectId: entry.projectId,
        projectName,
        entityType: "brain_dump" as const,
        entityId: entry.id,
        text: entry.text,
      };
    });

  const sessionMatches = data.developmentSessions
    .filter((session) => session.objective.toLowerCase().includes(normalized) || session.summary.toLowerCase().includes(normalized))
    .map((session) => {
      const projectName = data.projects.find((project) => session.projectId === project.id)?.title ?? "Unknown project";
      return {
        projectId: session.projectId,
        projectName,
        entityType: "session" as const,
        entityId: session.id,
        text: session.objective,
        meta: session.summary,
      };
    });

  const linkMatches = data.importantLinks
    .filter((link) => link.title.toLowerCase().includes(normalized) || link.url.toLowerCase().includes(normalized))
    .map((link) => {
      const projectName = data.projects.find((project) => link.projectId === project.id)?.title ?? "Unknown project";
      return {
        projectId: link.projectId,
        projectName,
        entityType: "link" as const,
        entityId: link.id,
        text: link.title,
        meta: link.url,
      };
    });

  return [
    ...projectMatches,
    ...ideaMatches,
    ...taskMatches,
    ...noteMatches,
    ...decisionMatches,
    ...promptMatches,
    ...brainDumpMatches,
    ...sessionMatches,
    ...linkMatches,
  ];
};
