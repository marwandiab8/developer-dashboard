"use client";

// The dashboard's data lives in Firebase (Firestore, users/{uid}/…) and nowhere else.
// This provider shows what Firebase has, applies each change to the screen at once and
// writes it to Firebase; Firebase's answer then replaces the screen's copy. Nothing is
// kept in the browser between visits (see ../firebase/client.ts and ./oldBrowserCopy.ts).

import {
  ActivityType,
  type ActivityEvent,
  type ArchitectureDecision,
  type BrainDump,
  type CodexPrompt,
  type DashboardData,
  type DevelopmentSession,
  type Idea,
  type ImportantLink,
  type Note,
  type Project,
  type Scratchpad,
  type Task,
  type CaptureClassification,
} from "../models";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  activityEventSchema,
  architectureDecisionSchema,
  brainDumpSchema,
  codexPromptSchema,
  developmentSessionSchema,
  ideaSchema,
  importantLinkSchema,
  noteSchema,
  projectSchema,
  quickCaptureSchema,
  scratchpadSchema,
  taskSchema,
} from "../validation";
import { nowIso } from "../utils/time";
import { dashboardReducer } from "./reducer";
import { createFirestoreRepository } from "./firestoreAdapter";
import { moveOldBrowserCopyToFirebase } from "./oldBrowserCopy";
import { searchDashboard } from "./search";
import {
  type DashboardRepository,
  type DashboardSyncStatus,
  type DashboardAction,
  type SearchResult,
  type MutationResult,
} from "./types";
import { useAuth } from "../auth/useAuth";
import { SCHEMA_VERSION } from "../constants";
import { normalizeTaskStatus } from "../workflow";
import { StatusScreen } from "../../components/StatusScreen";

type TaskGeneratedFields =
  | "id"
  | "createdAt"
  | "updatedAt"
  | "readyAt"
  | "lastWorkedAt"
  | "totalActiveDurationMs"
  | "promptRecordIds"
  | "workSessionIds"
  | "recommendedNextStep"
  | "githubBranch"
  | "githubCommit"
  | "githubPullRequest"
  | "legacyStatus";
type NewTaskInput = Omit<Task, TaskGeneratedFields> & Partial<Pick<Task,
  "readyAt" | "lastWorkedAt" | "recommendedNextStep" | "githubBranch" | "githubCommit" | "githubPullRequest"
>>;

type PromptGeneratedFields =
  | "id"
  | "createdAt"
  | "updatedAt"
  | "lastUsedAt"
  | "sequenceNumber"
  | "promptSummary"
  | "requestedChange"
  | "createdBy"
  | "completedWork"
  | "unfinishedWork"
  | "problemsDiscovered"
  | "decisionsMade"
  | "filesModified"
  | "commits"
  | "branch"
  | "blocker"
  | "recommendedNextStep"
  | "activeDurationMs"
  | "testResults"
  | "buildResults"
  | "deploymentStatus"
  | "legacyStatus"
  | "source"
  | "relatedSessionId";
type NewPromptInput = Omit<CodexPrompt, PromptGeneratedFields> & Partial<Pick<CodexPrompt,
  "sequenceNumber" | "promptSummary" | "requestedChange" | "createdBy" | "completedWork"
  | "unfinishedWork" | "problemsDiscovered" | "decisionsMade" | "filesModified" | "commits"
  | "branch" | "blocker" | "recommendedNextStep" | "activeDurationMs" | "testResults" | "buildResults"
  | "deploymentStatus" | "source" | "relatedSessionId"
>>;

type SessionGeneratedFields =
  | "id"
  | "startedAt"
  | "endedAt"
  | "status"
  | "activeStartedAt"
  | "activeDurationMs"
  | "taskId"
  | "promptRecordId"
  | "source"
  | "resumeFromNote"
  | "blocker"
  | "nextStep"
  | "testResults"
  | "buildResults"
  | "deploymentStatus";
type NewSessionInput = Omit<DevelopmentSession, SessionGeneratedFields> & Partial<Pick<DevelopmentSession,
  "activeDurationMs" | "taskId" | "promptRecordId" | "source" | "resumeFromNote" | "blocker" | "nextStep"
  | "testResults" | "buildResults" | "deploymentStatus"
>>;

const ActivityTypeSet = new Set<ActivityType>([
  "project_created",
  "idea_captured",
  "idea_converted",
  "idea_updated",
  "task_created",
  "task_started",
  "task_status_changed",
  "task_blocked",
  "task_reopened",
  "task_completed",
  "prompt_prepared",
  "prompt_started",
  "prompt_completed",
  "prompt_failed",
  "work_summary_added",
  "blocker_recorded",
  "decision_accepted",
  "prompt_used",
  "session_started",
  "session_paused",
  "session_resumed",
  "session_corrected",
  "session_completed",
  "resume_generated",
  "ai_context_generated",
  "github_repository_imported",
  "github_repository_updated",
  "github_repository_unavailable",
]);

const makeId = () => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }

  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const ensureActivityType = (value: string): ActivityType => {
  if (ActivityTypeSet.has(value as ActivityType)) {
    return value as ActivityType;
  }

  return "project_created";
};

const normalizeText = (value: string) => value.trim();

const updatesProjectRecency = (action: DashboardAction) =>
  action.type !== "seed"
  && action.type !== "project_upsert"
  && action.type !== "activity_add";

const protectedProjectUpdateFields = new Set([
  "id",
  "createdAt",
  "updatedAt",
  "lastWorkedAt",
]);

const deriveProjectRecencyTouch = (
  previousData: DashboardData,
  projectedData: DashboardData,
  action: DashboardAction,
) => {
  if (!updatesProjectRecency(action)) {
    return undefined;
  }

  const previousProjects = new Map(previousData.projects.map((project) => [project.id, project]));
  const touchedProject = projectedData.projects.find((project) => {
    const previous = previousProjects.get(project.id);
    return previous !== undefined && previous !== project;
  });

  if (!touchedProject?.lastWorkedAt) {
    return undefined;
  }

  return {
    projectId: touchedProject.id,
    updatedAt: touchedProject.updatedAt,
    lastWorkedAt: touchedProject.lastWorkedAt,
  };
};

const buildActivityFromInput = (event: {
  projectId: string;
  type: string;
  summary: string;
  entityType: string;
  entityId: string;
  metadata: string;
  actor?: ActivityEvent["actor"];
  taskId?: string | null;
  promptRecordId?: string | null;
  workSessionId?: string | null;
}) =>
  activityEventSchema.parse({
    id: makeId(),
    projectId: event.projectId,
    type: ensureActivityType(event.type),
    summary: event.summary,
    entityType: event.entityType,
    entityId: event.entityId,
    metadata: event.metadata,
    ...(event.actor ? { actor: event.actor } : {}),
    ...(event.taskId !== undefined ? { taskId: event.taskId } : {}),
    ...(event.promptRecordId !== undefined ? { promptRecordId: event.promptRecordId } : {}),
    ...(event.workSessionId !== undefined ? { workSessionId: event.workSessionId } : {}),
    createdAt: nowIso(),
  });

export interface DashboardContextValue {
  data: DashboardData;
  isMutationReady: boolean;
  lastActionError: string | null;
  clearLastActionError: () => void;
  /** "synced" = everything on screen is saved in Firebase. */
  syncStatus: DashboardSyncStatus;
  /** Set when live updates from Firebase stopped; reloading the page restarts them. */
  connectionProblem: string | null;

  createProject: (title: string, purpose: string) => Promise<Project>;
  updateProject: (
    id: string,
    updates: Partial<Omit<Project, "id" | "createdAt" | "updatedAt" | "lastWorkedAt">>,
  ) => void;
  runQuickCapture: (
    payload: { projectId: string; text: string; classification: CaptureClassification },
  ) => Promise<MutationResult>;

  addIdea: (idea: Omit<Idea, "id" | "createdAt" | "updatedAt" | "linkedTaskId" | "convertedAt" | "legacyStatus">) => Idea;
  updateIdea: (id: string, updates: Partial<Idea>) => void;
  archiveIdea: (id: string) => void;
  convertIdeaToTask: (ideaId: string) => Task | null;

  addTask: (task: NewTaskInput) => Task;
  updateTask: (id: string, updates: Partial<Task>) => void;
  startTask: (id: string) => void;
  blockTask: (id: string, reason: string) => void;
  completeTask: (id: string) => void;
  setTaskStatus: (id: string, status: Task["status"], blocker?: string) => void;

  addBrainDump: (payload: Omit<BrainDump, "id" | "createdAt" | "updatedAt" | "status" | "convertedEntityType" | "convertedEntityId">) => BrainDump;
  updateBrainDump: (id: string, updates: Partial<BrainDump>) => void;
  deleteBrainDump: (id: string) => void;
  convertBrainDumpToIdea: (id: string) => void;
  convertBrainDumpToTask: (id: string) => void;

  updateScratchpad: (projectId: string, markdown: string) => void;
  getProjectScratchpad: (projectId: string) => Scratchpad | null;

  upsertDecision: (
    decision: Omit<ArchitectureDecision, "id" | "createdAt" | "updatedAt"> & { decidedAt?: string },
  ) => ArchitectureDecision;
  updateDecisionStatus: (id: string, status: ArchitectureDecision["status"]) => void;

  upsertPrompt: (
    prompt: NewPromptInput,
  ) => CodexPrompt;
  markPromptUsed: (id: string, summary: string) => void;
  createTaskPromptRecord: (payload: {
    taskId: string;
    summary: string;
    requestedChange: string;
    prompt?: string;
    source?: CodexPrompt["source"];
    workSessionId?: string | null;
  }) => CodexPrompt | null;

  addNote: (note: Omit<Note, "id" | "createdAt" | "updatedAt">) => Note;
  updateNote: (id: string, updates: Partial<Note>) => void;

  addLink: (link: Omit<ImportantLink, "id" | "createdAt" | "updatedAt">) => ImportantLink;
  updateLink: (id: string, updates: Partial<ImportantLink>) => void;

  startSession: (session: NewSessionInput) => DevelopmentSession;
  endSession: (id: string, updates: Partial<DevelopmentSession>) => void;
  appendSessionNote: (id: string, note: string) => void;
  startTaskWorkSession: (payload: {
    taskId: string;
    promptRecordId?: string | null;
    source?: DevelopmentSession["source"];
    resumeFromNote?: string;
  }) => DevelopmentSession | null;
  pauseTaskWorkSession: (id: string, nextStep?: string) => void;
  resumeTaskWorkSession: (id: string, resumeFromNote?: string) => void;
  finishTaskWorkSession: (
    id: string,
    updates?: Partial<DevelopmentSession>,
    status?: "completed" | "abandoned",
  ) => void;
  correctTaskWorkSession: (id: string, activeDurationMs: number) => void;

  search: (query: string) => SearchResult[];
}

const DashboardContext = createContext<DashboardContextValue | null>(null);

export const emptyDashboardData = (): DashboardData => ({
  schemaVersion: SCHEMA_VERSION,
  projects: [],
  ideas: [],
  tasks: [],
  brainDumps: [],
  scratchpads: [],
  architectureDecisions: [],
  codexPrompts: [],
  notes: [],
  importantLinks: [],
  developmentSessions: [],
  activities: [],
});

const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Unknown error.";

// How long the first load waits for Firebase before the page says it can't reach it.
export const FIRST_LOAD_PATIENCE_MS = 15_000;

type ActiveRepository = { uid: string; repository: DashboardRepository };
type LoadProblem = { attempt: number; message: string };

/**
 * Mounted only for a signed-in user (see SignInGate), and remounted when the user changes.
 */
export function DashboardProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const uid = auth.status === "authenticated" ? auth.user?.uid ?? null : null;

  const [data, dispatch] = useReducer(dashboardReducer, undefined, emptyDashboardData);
  const dataRef = useRef<DashboardData>(data);
  const [loadedUid, setLoadedUid] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadProblem, setLoadProblem] = useState<LoadProblem | null>(null);
  const [connectionProblem, setConnectionProblem] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [pendingWrites, setPendingWrites] = useState(0);
  const [lastActionError, setLastActionError] = useState<string | null>(null);

  const activeRef = useRef<ActiveRepository | null>(null);
  const loadedUidRef = useRef<string | null>(null);
  const pendingWritesRef = useRef(0);
  // The newest view Firebase has sent, and one held back while a save is in flight
  // (so the screen doesn't jump back and forth during the save).
  const latestSnapshotRef = useRef<DashboardData | null>(null);
  const heldSnapshotRef = useRef<DashboardData | null>(null);

  const replaceData = useCallback((next: DashboardData) => {
    dataRef.current = next;
    dispatch({ type: "seed", payload: next });
  }, []);

  useEffect(() => {
    activeRef.current = null;
    latestSnapshotRef.current = null;
    heldSnapshotRef.current = null;
    if (!uid) return undefined;

    let cancelled = false;
    let unsubscribe: (() => void) | null = null;
    const reportLoadProblem = (message: string) => {
      if (!cancelled && loadedUidRef.current !== uid) {
        setLoadProblem({ attempt, message });
      }
    };
    const patience = window.setTimeout(
      () => reportLoadProblem("Can't reach Firebase. Check the internet connection, then try again."),
      FIRST_LOAD_PATIENCE_MS,
    );

    void (async () => {
      try {
        const repository = await createFirestoreRepository(uid);
        if (cancelled) return;
        const active: ActiveRepository = { uid, repository };
        activeRef.current = active;
        unsubscribe = repository.subscribe(
          (snapshot, meta) => {
            if (cancelled || activeRef.current !== active) return;
            if (loadedUidRef.current !== uid) {
              // The first view must be Firebase's answer, not an empty in-memory cache.
              if (!meta.fromServer) return;
              loadedUidRef.current = uid;
              window.clearTimeout(patience);
              setLoadedUid(uid);
            }
            setOffline(!meta.fromServer);
            latestSnapshotRef.current = snapshot;
            if (pendingWritesRef.current > 0) {
              heldSnapshotRef.current = snapshot;
              return;
            }
            replaceData(snapshot);
          },
          (error) => {
            if (cancelled || activeRef.current !== active) return;
            if (loadedUidRef.current !== uid) {
              window.clearTimeout(patience);
              reportLoadProblem(`Couldn't load your dashboard from Firebase: ${errorText(error)}`);
              return;
            }
            setConnectionProblem(
              `Live updates from Firebase stopped (${errorText(error)}). Reload the page.`,
            );
          },
        );
        void moveOldBrowserCopyToFirebase(uid);
      } catch (error) {
        window.clearTimeout(patience);
        reportLoadProblem(`Couldn't load your dashboard from Firebase: ${errorText(error)}`);
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(patience);
      unsubscribe?.();
      activeRef.current = null;
    };
  }, [uid, attempt, replaceData]);

  // Closing the tab while a change is still on its way to Firebase would lose it.
  useEffect(() => {
    if (pendingWrites === 0) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pendingWrites]);

  const applyAction = useCallback(
    async (
      action: DashboardAction,
      activity?: {
        projectId: string;
        type: string;
        summary: string;
        entityType: string;
        entityId: string;
        metadata: string;
        actor?: ActivityEvent["actor"];
        taskId?: string | null;
        promptRecordId?: string | null;
        workSessionId?: string | null;
      },
    ): Promise<MutationResult> => {
      if (action.type === "seed") {
        return { ok: true };
      }

      const active = activeRef.current;
      if (!active || loadedUidRef.current !== active.uid) {
        const error = "Your dashboard is still loading. Try again in a moment.";
        setLastActionError(error);
        return { ok: false, error };
      }

      const previousData = dataRef.current;
      const activityRecord = activity ? buildActivityFromInput(activity) : undefined;
      let projected = dashboardReducer(previousData, action);
      if (activityRecord) {
        projected = dashboardReducer(projected, { type: "activity_add", payload: activityRecord });
      }
      const projectRecencyTouch = deriveProjectRecencyTouch(previousData, projected, action);
      replaceData(projected);
      setLastActionError(null);

      pendingWritesRef.current += 1;
      setPendingWrites(pendingWritesRef.current);
      let failure: string | null = null;
      try {
        await active.repository.applyAction(action, activityRecord, projectRecencyTouch);
      } catch (error) {
        failure = `Not saved to Firebase: ${errorText(error)}`;
        setLastActionError(failure);
      } finally {
        pendingWritesRef.current -= 1;
        setPendingWrites(pendingWritesRef.current);
        if (pendingWritesRef.current === 0 && activeRef.current === active) {
          // After a failed save, go back to what Firebase actually has.
          const next = failure ? latestSnapshotRef.current : heldSnapshotRef.current;
          heldSnapshotRef.current = null;
          if (next) replaceData(next);
        }
      }
      return failure ? { ok: false, error: failure } : { ok: true };
    },
    [replaceData],
  );

  const clearLastActionError = useCallback(() => {
    setLastActionError(null);
  }, []);

  const createProject = useCallback(
    async (title: string, purpose: string): Promise<Project> => {
      const now = nowIso();
      const slug = normalizeText(title)
        .toLowerCase()
        .replace(/\s+/g, "-")
        .replace(/[^a-z0-9-]/g, "")
        .slice(0, 64) || "project";

      const parsed = projectSchema.parse({
        id: makeId(),
        title: normalizeText(title),
        slug,
        purpose: normalizeText(purpose),
        status: "active",
        currentBranch: "main",
        currentObjective: "",
        currentBlocker: "",
        nextRecommendedTask: "",
        createdAt: now,
        updatedAt: now,
      });

      await applyAction(
        {
          type: "project_upsert",
          payload: parsed,
        },
        {
          projectId: parsed.id,
          type: "project_created",
          summary: `Created project ${parsed.title}`,
          entityType: "project",
          entityId: parsed.id,
          metadata: "manual",
        },
      );
      return parsed;
    },
    [applyAction],
  );

  const updateProject = useCallback(
    (
      id: string,
      updates: Partial<Omit<Project, "id" | "createdAt" | "updatedAt" | "lastWorkedAt">>,
    ) => {
      const current = dataRef.current.projects.find((project) => project.id === id);
      if (!current) {
        setLastActionError("Project not found.");
        return;
      }

      const safeUpdates = Object.fromEntries(
        Object.entries(updates).filter(
          ([key, value]) => value !== undefined && !protectedProjectUpdateFields.has(key),
        ),
      ) as Partial<Omit<Project, "id" | "createdAt" | "updatedAt" | "lastWorkedAt">>;
      projectSchema.parse({ ...current, ...safeUpdates });
      void applyAction({ type: "project_update", payload: { id, updates: safeUpdates } });
    },
    [applyAction],
  );

  const getProjectScratchpad = useCallback(
    (projectId: string): Scratchpad | null => {
      return dataRef.current.scratchpads.find((item) => item.projectId === projectId) ?? null;
    },
    [],
  );

  const addIdea = useCallback(
    (idea: Omit<Idea, "id" | "createdAt" | "updatedAt" | "linkedTaskId" | "convertedAt" | "legacyStatus">): Idea => {
      const now = nowIso();
      const parsed = ideaSchema.parse({
        ...idea,
        id: makeId(),
        linkedTaskId: null,
        convertedAt: null,
        createdAt: now,
        updatedAt: now,
      });

      void applyAction(
        {
          type: "idea_add",
          payload: parsed,
        },
        {
          projectId: parsed.projectId,
          type: "idea_captured",
          summary: `Captured idea: ${parsed.text}`,
          entityType: "idea",
          entityId: parsed.id,
          metadata: parsed.description,
        },
      );

      return parsed;
    },
    [applyAction],
  );

  const updateIdea = useCallback((id: string, updates: Partial<Idea>) => {
    void applyAction({ type: "idea_update", payload: { id, updates } });
  }, [applyAction]);

  const archiveIdea = useCallback((id: string) => {
    void applyAction({ type: "idea_archive", payload: { id } });
  }, [applyAction]);

  const convertIdeaToTask = useCallback(
    (ideaId: string): Task | null => {
      const source = dataRef.current.ideas.find((idea) => idea.id === ideaId);
      if (!source) {
        setLastActionError("Idea not found.");
        return null;
      }
      if (source.linkedTaskId) {
        const existing = dataRef.current.tasks.find((task) =>
          task.id === source.linkedTaskId && task.projectId === source.projectId);
        if (existing) return existing;
        setLastActionError("This idea already points to a task that is not available in the project.");
        return null;
      }

      const now = nowIso();
      const parsedTask = taskSchema.parse({
        id: makeId(),
        projectId: source.projectId,
        title: source.text,
        details: source.description,
        type: "feature",
        status: "ready",
        priority: source.priority,
        blockedReason: "",
        sourceIdeaId: source.id,
        acceptanceCriteria: "",
        implementationNotes: "",
        startedAt: null,
        completedAt: null,
        readyAt: now,
        lastWorkedAt: null,
        totalActiveDurationMs: 0,
        promptRecordIds: [],
        workSessionIds: [],
        recommendedNextStep: "Review the requested change and acceptance criteria with ChatGPT.",
        githubBranch: "",
        githubCommit: "",
        githubPullRequest: "",
        createdAt: now,
        updatedAt: now,
      });

      void applyAction(
        {
          type: "idea_to_task",
          payload: {
            ideaId: source.id,
            taskId: parsedTask.id,
            task: parsedTask,
            convertedAt: now,
          },
        },
        {
          projectId: source.projectId,
          type: "idea_converted",
          summary: `Converted idea to task: ${source.text}`,
          entityType: "task",
          entityId: parsedTask.id,
          metadata: source.id,
          actor: "marwan",
          taskId: parsedTask.id,
        },
      );

      return parsedTask;
    },
    [applyAction],
  );

  const addTask = useCallback(
    (task: NewTaskInput): Task => {
      const now = nowIso();
      const parsed = taskSchema.parse({
        ...task,
        id: makeId(),
        status: normalizeTaskStatus(task.status),
        readyAt: normalizeTaskStatus(task.status) === "ready" ? task.readyAt ?? now : task.readyAt ?? null,
        lastWorkedAt: task.lastWorkedAt ?? null,
        totalActiveDurationMs: 0,
        promptRecordIds: [],
        workSessionIds: [],
        recommendedNextStep: task.recommendedNextStep ?? "",
        githubBranch: task.githubBranch ?? "",
        githubCommit: task.githubCommit ?? "",
        githubPullRequest: task.githubPullRequest ?? "",
        createdAt: now,
        updatedAt: now,
      });
      void applyAction(
        { type: "task_add", payload: parsed },
        {
          projectId: parsed.projectId,
          type: "task_created",
          summary: `Created task: ${parsed.title}`,
          entityType: "task",
          entityId: parsed.id,
          metadata: parsed.details,
          actor: "marwan",
          taskId: parsed.id,
        },
      );
      return parsed;
    },
    [applyAction],
  );

  const updateTask = useCallback((id: string, updates: Partial<Task>) => {
    void applyAction({ type: "task_update", payload: { id, updates } });
  }, [applyAction]);

  const startTask = useCallback(
    (id: string) => {
      const task = dataRef.current.tasks.find((entry) => entry.id === id);
      if (!task) {
        setLastActionError("Task not found.");
        return;
      }

      void applyAction(
        {
          type: "task_start",
          payload: { id },
        },
        {
          projectId: task.projectId,
          type: "task_started",
          summary: `Started task: ${task.title}`,
          entityType: "task",
          entityId: task.id,
          metadata: "started",
        },
      );
    },
    [applyAction],
  );

  const blockTask = useCallback(
    (id: string, reason: string) => {
      void applyAction({ type: "task_block", payload: { id, reason } });
    },
    [applyAction],
  );

  const completeTask = useCallback(
    (id: string) => {
      const task = dataRef.current.tasks.find((entry) => entry.id === id);
      if (!task) {
        setLastActionError("Task not found.");
        return;
      }

      void applyAction(
        {
          type: "task_complete",
          payload: { id },
        },
        {
          projectId: task.projectId,
          type: "task_completed",
          summary: `Completed task: ${task.title}`,
          entityType: "task",
          entityId: task.id,
          metadata: "completed",
        },
      );
    },
    [applyAction],
  );

  const setTaskStatus = useCallback(
    (id: string, status: Task["status"], blocker?: string) => {
      const task = dataRef.current.tasks.find((entry) => entry.id === id);
      if (!task) {
        setLastActionError("Task not found.");
        return;
      }
      const previous = normalizeTaskStatus(task.status);
      const next = normalizeTaskStatus(status);
      if (next === "blocked" && !blocker?.trim()) {
        setLastActionError("Describe the blocker before marking this task blocked.");
        return;
      }
      const type = next === "completed"
        ? "task_completed"
        : next === "blocked"
          ? "task_blocked"
          : previous === "completed"
            ? "task_reopened"
            : next === "in_progress"
              ? "task_started"
              : "task_status_changed";
      const label = next.replaceAll("_", " ");
      const at = nowIso();
      void applyAction(
        { type: "task_set_status", payload: { id, status: next, blocker, at } },
        {
          projectId: task.projectId,
          type,
          summary: next === "blocked"
            ? `Blocked task: ${task.title}`
            : `${next === "completed" ? "Completed" : previous === "completed" ? "Reopened" : "Moved"} task: ${task.title}${type === "task_status_changed" ? ` to ${label}` : ""}`,
          entityType: "task",
          entityId: task.id,
          metadata: next === "blocked" ? blocker!.trim() : `${previous} -> ${next}`,
          actor: "marwan",
          taskId: task.id,
        },
      );
    },
    [applyAction],
  );

  const addBrainDump = useCallback(
    (
      payload: Omit<BrainDump, "id" | "createdAt" | "updatedAt" | "status" | "convertedEntityType" | "convertedEntityId">,
    ): BrainDump => {
      const now = nowIso();
      const parsed = brainDumpSchema.parse({
        ...payload,
        id: makeId(),
        status: "active",
        convertedEntityType: null,
        convertedEntityId: null,
        createdAt: now,
        updatedAt: now,
      });
      void applyAction({ type: "brain_dump_add", payload: parsed });
      return parsed;
    },
    [applyAction],
  );

  const updateBrainDump = useCallback((id: string, updates: Partial<BrainDump>) => {
    void applyAction({ type: "brain_dump_update", payload: { id, updates } });
  }, [applyAction]);

  const deleteBrainDump = useCallback((id: string) => {
    void applyAction({ type: "brain_dump_delete", payload: { id } });
  }, [applyAction]);

  const convertBrainDumpToIdea = useCallback(
    (id: string) => {
      const entry = dataRef.current.brainDumps.find((item) => item.id === id);
      if (!entry) {
        setLastActionError("Brain dump entry not found.");
        return;
      }

      const created = addIdea({
        projectId: entry.projectId,
        text: entry.text,
        description: "Converted from brain dump",
        status: "ready_for_review",
        priority: "medium",
        source: "other",
        tags: [],
      });

      void applyAction({
        type: "brain_dump_update",
        payload: {
          id,
          updates: {
            status: "converted",
            convertedEntityType: "idea",
            convertedEntityId: created.id,
            updatedAt: nowIso(),
          },
        },
      });
    },
    [addIdea, applyAction],
  );

  const convertBrainDumpToTask = useCallback(
    (id: string) => {
      const entry = dataRef.current.brainDumps.find((item) => item.id === id);
      if (!entry) {
        setLastActionError("Brain dump entry not found.");
        return;
      }

      const created = addTask({
        projectId: entry.projectId,
        title: entry.text.slice(0, 80),
        details: entry.text,
        type: "feature",
        status: "open",
        priority: "medium",
        blockedReason: "",
        sourceIdeaId: null,
        acceptanceCriteria: "",
        implementationNotes: "",
        startedAt: null,
        completedAt: null,
      });

      void applyAction({
        type: "brain_dump_update",
        payload: {
          id,
          updates: {
            status: "converted",
            convertedEntityType: "task",
            convertedEntityId: created.id,
            updatedAt: nowIso(),
          },
        },
      });
    },
    [addTask, applyAction],
  );

  const updateScratchpad = useCallback(
    (projectId: string, markdown: string) => {
      const parsed = scratchpadSchema.parse({
        projectId,
        markdown,
        updatedAt: nowIso(),
      });
      void applyAction({
        type: "scratchpad_update",
        payload: { projectId: parsed.projectId, markdown: parsed.markdown },
      });
    },
    [applyAction],
  );

  const upsertDecision = useCallback(
    (
      decision: Omit<ArchitectureDecision, "id" | "createdAt" | "updatedAt"> & { decidedAt?: string },
    ): ArchitectureDecision => {
      const now = nowIso();
      const parsed = architectureDecisionSchema.parse({
        ...decision,
        id: makeId(),
        decidedAt: decision.decidedAt || now,
        createdAt: now,
        updatedAt: now,
      });
      void applyAction({ type: "architecture_decision_upsert", payload: parsed });
      return parsed;
    },
    [applyAction],
  );

  const updateDecisionStatus = useCallback((id: string, status: ArchitectureDecision["status"]) => {
    void applyAction({
      type: "architecture_decision_update_status",
      payload: { id, status },
    });
  }, [applyAction]);

  const upsertPrompt = useCallback(
    (prompt: NewPromptInput): CodexPrompt => {
      const now = nowIso();
      const taskPrompts = prompt.relatedTaskId
        ? dataRef.current.codexPrompts.filter((entry) => entry.relatedTaskId === prompt.relatedTaskId)
        : [];
      const parsed = codexPromptSchema.parse({
        ...prompt,
        id: makeId(),
        status: prompt.status || "prepared",
        relatedTaskId: prompt.relatedTaskId || null,
        relatedSessionId: prompt.relatedSessionId ?? null,
        source: prompt.source ?? "manual",
        sequenceNumber: prompt.sequenceNumber ?? taskPrompts.length + 1,
        promptSummary: prompt.promptSummary ?? prompt.purpose,
        requestedChange: prompt.requestedChange ?? prompt.purpose,
        createdBy: prompt.createdBy
          ?? (prompt.source === "chatgpt" ? "chatgpt" : prompt.source === "codex" ? "codex" : "marwan"),
        completedWork: prompt.completedWork ?? [],
        unfinishedWork: prompt.unfinishedWork ?? [],
        problemsDiscovered: prompt.problemsDiscovered ?? [],
        decisionsMade: prompt.decisionsMade ?? [],
        filesModified: prompt.filesModified ?? [],
        commits: prompt.commits ?? [],
        branch: prompt.branch ?? "",
        blocker: prompt.blocker ?? "",
        recommendedNextStep: prompt.recommendedNextStep ?? "",
        activeDurationMs: prompt.activeDurationMs ?? 0,
        testResults: prompt.testResults ?? [],
        buildResults: prompt.buildResults ?? [],
        deploymentStatus: prompt.deploymentStatus ?? "",
        createdAt: now,
        updatedAt: now,
        lastUsedAt: null,
      });
      void applyAction({ type: "prompt_upsert", payload: parsed });
      return parsed;
    },
    [applyAction],
  );

  const markPromptUsed = useCallback(
    (id: string, summary: string) => {
      const prompt = dataRef.current.codexPrompts.find((entry) => entry.id === id);
      if (!prompt) {
        setLastActionError("Prompt not found.");
        return;
      }

      void applyAction(
        {
          type: "prompt_mark_used",
          payload: { id, usedSummary: summary },
        },
        {
          projectId: prompt.projectId,
          type: "prompt_used",
          summary: `Used prompt: ${prompt.title}`,
          entityType: "prompt",
          entityId: id,
          metadata: summary,
        },
      );
    },
    [applyAction],
  );

  const createTaskPromptRecord = useCallback((payload: {
    taskId: string;
    summary: string;
    requestedChange: string;
    prompt?: string;
    source?: CodexPrompt["source"];
    workSessionId?: string | null;
  }): CodexPrompt | null => {
    const task = dataRef.current.tasks.find((entry) => entry.id === payload.taskId);
    if (!task) {
      setLastActionError("Task not found.");
      return null;
    }
    const source = payload.source ?? "chatgpt";
    const record = upsertPrompt({
      projectId: task.projectId,
      title: payload.summary.slice(0, 160),
      purpose: payload.summary,
      prompt: payload.prompt || payload.requestedChange,
      resultSummary: "",
      status: "prepared",
      relatedTaskId: task.id,
      relatedSessionId: payload.workSessionId ?? null,
      source,
      promptSummary: payload.summary,
      requestedChange: payload.requestedChange,
      createdBy: source === "chatgpt" ? "chatgpt" : source === "codex" ? "codex" : "marwan",
    });
    void applyAction(
      { type: "activity_add", payload: buildActivityFromInput({
        projectId: task.projectId,
        type: "prompt_prepared",
        summary: `Prepared prompt ${record.sequenceNumber} for ${task.title}`,
        entityType: "prompt",
        entityId: record.id,
        metadata: payload.summary,
        actor: record.createdBy,
        taskId: task.id,
        promptRecordId: record.id,
        workSessionId: record.relatedSessionId,
      }) },
    );
    return record;
  }, [applyAction, upsertPrompt]);

  const addNote = useCallback(
    (note: Omit<Note, "id" | "createdAt" | "updatedAt">): Note => {
      const now = nowIso();
      const parsed = noteSchema.parse({
        ...note,
        id: makeId(),
        createdAt: now,
        updatedAt: now,
      });
      void applyAction({ type: "note_add", payload: parsed });
      return parsed;
    },
    [applyAction],
  );

  const updateNote = useCallback((id: string, updates: Partial<Note>) => {
    void applyAction({ type: "note_update", payload: { id, updates } });
  }, [applyAction]);

  const addLink = useCallback(
    (link: Omit<ImportantLink, "id" | "createdAt" | "updatedAt">): ImportantLink => {
      const now = nowIso();
      const parsed = importantLinkSchema.parse({
        ...link,
        id: makeId(),
        createdAt: now,
        updatedAt: now,
      });
      void applyAction({ type: "link_add", payload: parsed });
      return parsed;
    },
    [applyAction],
  );

  const updateLink = useCallback((id: string, updates: Partial<ImportantLink>) => {
    void applyAction({ type: "link_update", payload: { id, updates } });
  }, [applyAction]);

  const startSession = useCallback(
    (session: NewSessionInput): DevelopmentSession => {
      const now = nowIso();
      const parsed = developmentSessionSchema.parse({
        ...session,
        id: makeId(),
        startedAt: now,
        endedAt: null,
        status: "active",
        taskId: session.taskId ?? null,
        promptRecordId: session.promptRecordId ?? null,
        source: session.source ?? "manual",
        summary: session.summary || "",
        objective: session.objective,
        tasksWorkedOn: session.tasksWorkedOn || [],
        tasksCompleted: session.tasksCompleted || [],
        ideasAdded: session.ideasAdded || [],
        problemsDiscovered: session.problemsDiscovered || [],
        decisionsMade: session.decisionsMade || [],
        promptsUsed: session.promptsUsed || [],
        filesModified: session.filesModified || [],
        commits: session.commits || [],
        nextStartingPoint: session.nextStartingPoint || "",
        notes: session.notes || "",
        activeStartedAt: now,
        activeDurationMs: session.activeDurationMs ?? 0,
        resumeFromNote: session.resumeFromNote ?? "",
        blocker: session.blocker ?? "",
        nextStep: session.nextStep ?? session.nextStartingPoint ?? "",
        testResults: session.testResults ?? [],
        buildResults: session.buildResults ?? [],
        deploymentStatus: session.deploymentStatus ?? "",
      });

      void applyAction(
        {
          type: "session_start",
          payload: parsed,
        },
        {
          projectId: parsed.projectId,
          type: "session_started",
          summary: `Started session: ${parsed.objective}`,
          entityType: "session",
          entityId: parsed.id,
          metadata: "started",
          actor: parsed.source === "manual" ? "marwan" : parsed.source,
          taskId: parsed.taskId,
          promptRecordId: parsed.promptRecordId,
          workSessionId: parsed.id,
        },
      );
      return parsed;
    },
    [applyAction],
  );

  const endSession = useCallback(
    (id: string, updates: Partial<DevelopmentSession>) => {
      const session = dataRef.current.developmentSessions.find((entry) => entry.id === id);
      if (!session) {
        setLastActionError("Session not found.");
        return;
      }

      const at = nowIso();
      void applyAction(
        {
          type: "session_finish",
          payload: { id, updates, at, status: "completed" },
        },
        {
          projectId: session.projectId,
          type: "session_completed",
          summary: `Completed session: ${session.objective}`,
          entityType: "session",
          entityId: id,
          metadata: "completed",
          actor: session.source === "manual" ? "marwan" : session.source,
          taskId: session.taskId,
          promptRecordId: session.promptRecordId,
          workSessionId: session.id,
        },
      );
    },
    [applyAction],
  );

  const appendSessionNote = useCallback((id: string, note: string) => {
    void applyAction({ type: "session_note_append", payload: { id, note } });
  }, [applyAction]);

  const startTaskWorkSession = useCallback((payload: {
    taskId: string;
    promptRecordId?: string | null;
    source?: DevelopmentSession["source"];
    resumeFromNote?: string;
  }): DevelopmentSession | null => {
    const task = dataRef.current.tasks.find((entry) => entry.id === payload.taskId);
    if (!task) {
      setLastActionError("Task not found.");
      return null;
    }
    const existingActive = dataRef.current.developmentSessions.find((session) =>
      session.taskId === task.id && session.status === "active");
    if (existingActive) return existingActive;
    return startSession({
      projectId: task.projectId,
      taskId: task.id,
      promptRecordId: payload.promptRecordId ?? null,
      source: payload.source ?? "manual",
      objective: task.title,
      summary: "",
      branch: task.githubBranch || undefined,
      completedItems: [],
      unfinishedItems: [],
      currentBlocker: task.blockedReason,
      tasksWorkedOn: [task.id],
      tasksCompleted: [],
      ideasAdded: [],
      problemsDiscovered: [],
      decisionsMade: [],
      promptsUsed: payload.promptRecordId ? [payload.promptRecordId] : [],
      filesModified: [],
      commits: [],
      nextStartingPoint: task.recommendedNextStep,
      notes: "",
      resumeFromNote: payload.resumeFromNote ?? task.recommendedNextStep,
      blocker: task.blockedReason,
      nextStep: task.recommendedNextStep,
    });
  }, [startSession]);

  const pauseTaskWorkSession = useCallback((id: string, nextStep?: string) => {
    const session = dataRef.current.developmentSessions.find((entry) => entry.id === id);
    if (!session) {
      setLastActionError("Work session not found.");
      return;
    }
    const at = nowIso();
    void applyAction(
      { type: "session_pause", payload: { id, at, nextStep } },
      {
        projectId: session.projectId,
        type: "session_paused",
        summary: `Paused work on ${session.objective}`,
        entityType: "session",
        entityId: session.id,
        metadata: nextStep ?? session.nextStep,
        actor: session.source === "manual" ? "marwan" : session.source,
        taskId: session.taskId,
        promptRecordId: session.promptRecordId,
        workSessionId: session.id,
      },
    );
  }, [applyAction]);

  const resumeTaskWorkSession = useCallback((id: string, resumeFromNote?: string) => {
    const session = dataRef.current.developmentSessions.find((entry) => entry.id === id);
    if (!session) {
      setLastActionError("Work session not found.");
      return;
    }
    const at = nowIso();
    void applyAction(
      { type: "session_resume", payload: { id, at, resumeFromNote } },
      {
        projectId: session.projectId,
        type: "session_resumed",
        summary: `Resumed work on ${session.objective}`,
        entityType: "session",
        entityId: session.id,
        metadata: resumeFromNote ?? session.resumeFromNote,
        actor: session.source === "manual" ? "marwan" : session.source,
        taskId: session.taskId,
        promptRecordId: session.promptRecordId,
        workSessionId: session.id,
      },
    );
  }, [applyAction]);

  const finishTaskWorkSession = useCallback((
    id: string,
    updates: Partial<DevelopmentSession> = {},
    status: "completed" | "abandoned" = "completed",
  ) => {
    const session = dataRef.current.developmentSessions.find((entry) => entry.id === id);
    if (!session) {
      setLastActionError("Work session not found.");
      return;
    }
    const at = nowIso();
    void applyAction(
      { type: "session_finish", payload: { id, at, status, updates } },
      {
        projectId: session.projectId,
        type: "session_completed",
        summary: `${status === "abandoned" ? "Stopped" : "Finished"} work on ${session.objective}`,
        entityType: "session",
        entityId: session.id,
        metadata: updates.summary ?? session.summary,
        actor: session.source === "manual" ? "marwan" : session.source,
        taskId: session.taskId,
        promptRecordId: session.promptRecordId,
        workSessionId: session.id,
      },
    );
  }, [applyAction]);

  const correctTaskWorkSession = useCallback((id: string, activeDurationMs: number) => {
    const session = dataRef.current.developmentSessions.find((entry) => entry.id === id);
    if (!session || !Number.isSafeInteger(activeDurationMs) || activeDurationMs < 0) {
      setLastActionError("Enter a valid corrected active duration.");
      return;
    }
    const at = nowIso();
    void applyAction(
      { type: "session_correct", payload: { id, activeDurationMs, at } },
      {
        projectId: session.projectId,
        type: "session_corrected",
        summary: `Corrected active time for ${session.objective}`,
        entityType: "session",
        entityId: session.id,
        metadata: "Manual time correction recorded.",
        actor: "marwan",
        taskId: session.taskId,
        promptRecordId: session.promptRecordId,
        workSessionId: session.id,
      },
    );
  }, [applyAction]);

  const runQuickCapture = useCallback(
    async (
      payload: { projectId: string; text: string; classification: CaptureClassification },
    ): Promise<MutationResult> => {
      const validation = quickCaptureSchema.safeParse(payload);
      if (!validation.success) {
        const error = validation.error.issues[0]?.message ?? "Quick capture is invalid.";
        setLastActionError(error);
        return { ok: false, error };
      }

      const parsed = validation.data;
      const text = parsed.text;
      if (!text.trim()) {
        const error = "Quick capture requires text.";
        setLastActionError(error);
        return { ok: false, error };
      }
      if (!dataRef.current.projects.some((project) => project.id === parsed.projectId)) {
        const error = "Choose an available project before saving the capture.";
        setLastActionError(error);
        return { ok: false, error };
      }

      try {
        if (parsed.classification === "idea") {
          const now = nowIso();
          const idea = ideaSchema.parse({
            id: makeId(),
            projectId: parsed.projectId,
            text,
            description: "",
            status: "inbox",
            priority: "medium",
            source: "other",
            tags: [],
            linkedTaskId: null,
            createdAt: now,
            updatedAt: now,
          });
          return await applyAction(
            { type: "idea_add", payload: idea },
            {
              projectId: idea.projectId,
              type: "idea_captured",
              summary: `Captured idea: ${idea.text}`,
              entityType: "idea",
              entityId: idea.id,
              metadata: idea.description,
            },
          );
        }

        if (parsed.classification === "brain_dump") {
          const now = nowIso();
          const brainDump = brainDumpSchema.parse({
            id: makeId(),
            projectId: parsed.projectId,
            text,
            status: "active",
            convertedEntityType: null,
            convertedEntityId: null,
            createdAt: now,
            updatedAt: now,
          });
          return await applyAction({ type: "brain_dump_add", payload: brainDump });
        }

        if (parsed.classification === "scratchpad") {
          const existing = dataRef.current.scratchpads.find(
            (item) => item.projectId === parsed.projectId,
          );
          const nextMarkdown = existing?.markdown ? `${existing.markdown}\n\n${text}` : text;
          const scratchpad = scratchpadSchema.parse({
            projectId: parsed.projectId,
            markdown: nextMarkdown,
            updatedAt: nowIso(),
          });
          return await applyAction({
            type: "scratchpad_update",
            payload: { projectId: scratchpad.projectId, markdown: scratchpad.markdown },
          });
        }

        if (parsed.classification === "task" || parsed.classification === "bug") {
          const now = nowIso();
          const task = taskSchema.parse({
            id: makeId(),
            projectId: parsed.projectId,
            title: text,
            details: "",
            type: parsed.classification === "bug" ? "bug" : "feature",
            status: "open",
            priority: "medium",
            blockedReason: "",
            sourceIdeaId: null,
            acceptanceCriteria: "",
            implementationNotes: "",
            startedAt: null,
            completedAt: null,
            createdAt: now,
            updatedAt: now,
          });
          return await applyAction({ type: "task_add", payload: task });
        }

        const now = nowIso();
        const note = noteSchema.parse({
          id: makeId(),
          projectId: parsed.projectId,
          title: text.slice(0, 80) || "Quick note",
          section: "capture",
          tags: [],
          markdown: text,
          createdAt: now,
          updatedAt: now,
        });
        return await applyAction({ type: "note_add", payload: note });
      } catch (cause) {
        const error = cause instanceof Error ? cause.message : "Quick capture could not be saved.";
        setLastActionError(error);
        return { ok: false, error };
      }
    },
    [applyAction],
  );

  const syncStatus: DashboardSyncStatus = connectionProblem
    ? "error"
    : offline
      ? "offline"
      : pendingWrites > 0
        ? "saving"
        : "synced";

  const search = useCallback(
    (query: string) => searchDashboard(data, query),
    [data],
  );

  const contextValue = useMemo<DashboardContextValue>(
    () => ({
      data,
      isMutationReady: true,
      lastActionError,
      clearLastActionError,
      syncStatus,
      connectionProblem,

      createProject,
      updateProject,
      runQuickCapture,

      addIdea,
      updateIdea,
      archiveIdea,
      convertIdeaToTask,

      addTask,
      updateTask,
      startTask,
      blockTask,
      completeTask,
      setTaskStatus,

      addBrainDump,
      updateBrainDump,
      deleteBrainDump,
      convertBrainDumpToIdea,
      convertBrainDumpToTask,

      updateScratchpad,
      getProjectScratchpad,

      upsertDecision,
      updateDecisionStatus,

      upsertPrompt,
      markPromptUsed,
      createTaskPromptRecord,

      addNote,
      updateNote,

      addLink,
      updateLink,

      startSession,
      endSession,
      appendSessionNote,
      startTaskWorkSession,
      pauseTaskWorkSession,
      resumeTaskWorkSession,
      finishTaskWorkSession,
      correctTaskWorkSession,

      search,
    }),
    [
      data,
      lastActionError,
      clearLastActionError,
      syncStatus,
      connectionProblem,
      createProject,
      updateProject,
      runQuickCapture,
      addIdea,
      updateIdea,
      archiveIdea,
      convertIdeaToTask,
      addTask,
      updateTask,
      startTask,
      blockTask,
      completeTask,
      setTaskStatus,
      addBrainDump,
      updateBrainDump,
      deleteBrainDump,
      convertBrainDumpToIdea,
      convertBrainDumpToTask,
      updateScratchpad,
      getProjectScratchpad,
      upsertDecision,
      updateDecisionStatus,
      upsertPrompt,
      markPromptUsed,
      createTaskPromptRecord,
      addNote,
      updateNote,
      addLink,
      updateLink,
      startSession,
      endSession,
      appendSessionNote,
      startTaskWorkSession,
      pauseTaskWorkSession,
      resumeTaskWorkSession,
      finishTaskWorkSession,
      correctTaskWorkSession,
      search,
    ],
  );

  if (!uid || loadedUid !== uid) {
    const problem = loadProblem?.attempt === attempt ? loadProblem.message : null;
    return problem ? (
      <StatusScreen
        title="Couldn't open your dashboard"
        message={problem}
        action={{ label: "Try again", onClick: () => setAttempt((value) => value + 1) }}
      />
    ) : (
      <StatusScreen title="Loading your dashboard…" message="Getting your projects from Firebase." />
    );
  }

  return <DashboardContext.Provider value={contextValue}>{children}</DashboardContext.Provider>;
}

export function useDashboard() {
  const context = useContext(DashboardContext);
  if (!context) {
    throw new Error("useDashboard must be used within a DashboardProvider");
  }

  return context;
}
