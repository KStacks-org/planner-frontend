import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { toast } from "sonner";
import { apiFetch, apiUrl } from "@/lib/auth";
import { useScheduleStore, type ScheduleTab } from "@/lib/schedule-store";
import type { Course } from "@/types";

// --- API Types ---
export interface CloudScheduleSummary {
  id: string;
  name: string;
  revision: number;
  updatedAt: string;
  courseCount: number;
  shared: boolean;
}

export interface CloudScheduleDoc {
  id: string;
  name: string;
  payload: { version?: number; termCode?: string; courses?: Course[] };
  revision: number;
  createdAt: string;
  updatedAt: string;
  shareToken: string | null;
  shareUrl: string | null;
}

export interface PublicScheduleDoc {
  name: string;
  payload: { courses?: Course[] };
  updatedAt: string;
}

interface ApiError {
  code?: string;
  message?: string;
  current?: CloudScheduleDoc;
}

// What we last saw on the server for a tab, keyed by tab id
interface CloudDocMeta {
  revision: number;
  sentHash: string;
  shareToken: string | null;
  shareUrl: string | null;
}

interface CloudState {
  ownerId: string | null;
  bootstrappedFor: string | null;
  docs: Record<string, CloudDocMeta>;
  status: "idle" | "syncing" | "error";
  error: string | null;
  prompt: { localOnlyCount: number; cloudCount: number } | null;
  lastSyncedAt: number | null;
}

const SCHEDULES_PATH = "/schedules/api/schedules";
const TERM_CODE = "202702";
const FLUSH_DELAY_MS = 800;

export const useCloudStore = create<CloudState>()(
  persist(
    (): CloudState => ({
      ownerId: null,
      bootstrappedFor: null,
      docs: {},
      status: "idle",
      error: null,
      prompt: null,
      lastSyncedAt: null,
    }),
    {
      name: "kplanner-cloud-meta",
      storage: createJSONStorage(() => localStorage),
      // Only sync bookkeeping survives a reload; status is per page session
      partialize: (s) => ({
        ownerId: s.ownerId,
        bootstrappedFor: s.bootstrappedFor,
        docs: s.docs,
      }),
    },
  ),
);

// --- Metadata Helpers ---
function getDocMeta(id: string): CloudDocMeta | undefined {
  return useCloudStore.getState().docs[id];
}

function patchDocMeta(id: string, patch: Partial<CloudDocMeta>) {
  useCloudStore.setState((s) => ({
    docs: { ...s.docs, [id]: { ...s.docs[id], ...patch } },
  }));
}

function removeDocMeta(id: string) {
  useCloudStore.setState((s) => {
    const { [id]: _removed, ...docs } = s.docs;
    return { docs };
  });
}

function tabSignature(tab: ScheduleTab) {
  return JSON.stringify({ name: tab.name, courses: tab.courses });
}

function docToTab(doc: CloudScheduleDoc): ScheduleTab {
  const courses = doc.payload?.courses;
  return {
    id: doc.id,
    name: doc.name,
    courses: Array.isArray(courses) ? courses : [],
  };
}

function metaFromDoc(doc: CloudScheduleDoc): CloudDocMeta {
  return {
    revision: doc.revision,
    sentHash: tabSignature(docToTab(doc)),
    shareToken: doc.shareToken ?? null,
    shareUrl: doc.shareUrl ?? null,
  };
}

// Swaps a local tab for the server version. Never re-adds a deleted tab.
function applyCloudDoc(doc: CloudScheduleDoc) {
  const { tabs, replaceTabs } = useScheduleStore.getState();
  replaceTabs(tabs.map((t) => (t.id === doc.id ? docToTab(doc) : t)));
}

// --- API Wrappers ---
async function readApiError(res: Response): Promise<ApiError> {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

async function fetchCloudSchedules(): Promise<CloudScheduleSummary[]> {
  const res = await apiFetch(SCHEDULES_PATH);
  if (!res.ok) throw new Error(`Failed to list schedules (${res.status})`);
  return res.json();
}

async function fetchCloudSchedule(id: string): Promise<CloudScheduleDoc> {
  const res = await apiFetch(`${SCHEDULES_PATH}/${id}`);
  if (!res.ok) throw new Error(`Failed to fetch schedule (${res.status})`);
  return res.json();
}

async function deleteCloudSchedule(id: string) {
  const res = await apiFetch(`${SCHEDULES_PATH}/${id}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Failed to delete schedule (${res.status})`);
  }
}

// Public read-only view. Resolves null when the link is revoked or unknown.
export async function fetchSharedSchedule(
  token: string,
): Promise<PublicScheduleDoc | null> {
  const res = await fetch(
    apiUrl(`/schedules/api/public/schedules/${encodeURIComponent(token)}`),
  );
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Failed to load schedule (${res.status})`);
  return res.json();
}

// --- Sync Engine ---
// Only one sync task runs at a time. Bumping `session` (sign-out, account
// switch, new bootstrap) aborts the running task at its next checkpoint.
class SyncAborted extends Error {}

let session = 0;
let syncing = false;
let pendingFlush = false;
let pendingSummaries: CloudScheduleSummary[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let unsubscribe: (() => void) | null = null;

function assertSession(mySession: number) {
  if (mySession !== session) throw new SyncAborted();
}

function scheduleFlush() {
  if (syncing) {
    // Picked up once the running task finishes
    pendingFlush = true;
    return;
  }
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushLocalChanges();
  }, FLUSH_DELAY_MS);
}

async function runSync(
  mySession: number,
  task: () => Promise<void>,
  onError: (message: string) => void,
) {
  syncing = true;
  try {
    await task();
  } catch (e) {
    if (e instanceof SyncAborted) return;
    const message = e instanceof Error ? e.message : "Sync failed";
    onError(message);
    useCloudStore.setState({ status: "error", error: message });
  } finally {
    // An aborted task leaves the lock to the session that replaced it
    if (mySession === session) {
      syncing = false;
      if (pendingFlush) {
        pendingFlush = false;
        scheduleFlush();
      }
    }
  }
}

async function pushTab(
  tab: ScheduleTab,
  mySession: number,
): Promise<CloudScheduleDoc> {
  let revision = getDocMeta(tab.id)?.revision;

  for (let attempt = 0; attempt < 3; attempt++) {
    assertSession(mySession);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (revision !== undefined) headers["If-Match"] = String(revision);

    const res = await apiFetch(`${SCHEDULES_PATH}/${tab.id}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        name: tab.name,
        payload: { version: 1, termCode: TERM_CODE, courses: tab.courses },
      }),
    });
    assertSession(mySession);

    if (res.ok) {
      const doc: CloudScheduleDoc = await res.json();
      patchDocMeta(doc.id, metaFromDoc(doc));
      return doc;
    }

    const body = await readApiError(res);
    if (
      res.status === 409 &&
      body.code === "REVISION_CONFLICT" &&
      body.current
    ) {
      // Another device saved first: theirs wins
      applyCloudDoc(body.current);
      patchDocMeta(body.current.id, metaFromDoc(body.current));
      toast.info(`"${tab.name}" changed on another device`, {
        description: "Loaded the newer version from your account.",
      });
      return body.current;
    }
    if (res.status === 409 && body.code === "REVISION_REQUIRED") {
      // Exists on the server but we never tracked it: retry with its revision
      revision = (await fetchCloudSchedule(tab.id)).revision;
      continue;
    }
    throw new Error(body.message || `Failed to save schedule (${res.status})`);
  }
  throw new Error("Failed to save schedule after retries");
}

async function reconcile(
  summaries: CloudScheduleSummary[],
  choice: "merge" | "cloud",
  mySession: number,
  wasBootstrapped: boolean,
) {
  const initialTabs = useScheduleStore.getState().tabs;
  const initialById = new Map(initialTabs.map((t) => [t.id, t]));
  const cloudIds = new Set(summaries.map((s) => s.id));
  const pulled = new Map<string, CloudScheduleDoc>();

  for (const { id } of summaries) {
    assertSession(mySession);
    const local = initialById.get(id);
    const meta = getDocMeta(id);

    if (choice === "merge" && !local && meta && wasBootstrapped) {
      // Synced before but gone locally: deleted while offline
      await deleteCloudSchedule(id);
      assertSession(mySession);
      removeDocMeta(id);
    } else if (
      choice === "merge" &&
      local &&
      meta &&
      meta.sentHash !== tabSignature(local)
    ) {
      // Edited locally since the last push
      await pushTab(local, mySession);
    } else {
      pulled.set(id, await fetchCloudSchedule(id));
    }
  }

  if (choice === "merge") {
    // Upload schedules that only exist on this device
    for (const tab of initialTabs) {
      if (cloudIds.has(tab.id) || getDocMeta(tab.id)) continue;
      if (tab.courses.length === 0) continue;
      await pushTab(tab, mySession);
    }
  }

  assertSession(mySession);

  // Apply results to the current tabs, not the snapshot, so edits made while
  // requests were in flight survive. The store subscription marks those edits
  // for the follow-up flush.
  const result = new Map(
    useScheduleStore.getState().tabs.map((t) => [t.id, t]),
  );

  if (choice === "cloud") {
    // Drop the schedules that were only on this device
    for (const tab of initialTabs) {
      if (!cloudIds.has(tab.id)) result.delete(tab.id);
    }
  }

  for (const [id, doc] of pulled) {
    const current = result.get(id);
    const initial = initialById.get(id);

    if (current) {
      const editedDuringSync =
        !!initial && tabSignature(current) !== tabSignature(initial);
      if (choice === "cloud" || !editedDuringSync) {
        result.set(id, docToTab(doc));
      }
    } else if (!initial && (choice === "cloud" || !getDocMeta(id))) {
      // New from the cloud. A tab deleted while syncing stays deleted and the
      // flush removes it remotely.
      result.set(id, docToTab(doc));
    }
    patchDocMeta(id, metaFromDoc(doc));
  }

  // Drop the empty placeholder tab once real schedules exist
  const docs = useCloudStore.getState().docs;
  const tabs = [...result.values()];
  const meaningful = tabs.filter((t) => t.courses.length > 0 || docs[t.id]);
  useScheduleStore
    .getState()
    .replaceTabs(meaningful.length > 0 ? meaningful : tabs);
  useCloudStore.setState({ lastSyncedAt: Date.now() });
}

// --- Public Actions ---
export async function flushLocalChanges() {
  const { ownerId, bootstrappedFor, prompt } = useCloudStore.getState();
  if (!ownerId || bootstrappedFor !== ownerId || prompt) return;
  if (syncing) {
    pendingFlush = true;
    return;
  }

  const mySession = session;
  await runSync(
    mySession,
    async () => {
      const tabs = useScheduleStore.getState().tabs;
      const tabIds = new Set(tabs.map((t) => t.id));

      // Tracked schedules missing locally were deleted by the user
      for (const id of Object.keys(useCloudStore.getState().docs)) {
        if (tabIds.has(id)) continue;
        assertSession(mySession);
        await deleteCloudSchedule(id);
        assertSession(mySession);
        removeDocMeta(id);
      }

      for (const tab of tabs) {
        const meta = getDocMeta(tab.id);
        // Skip unchanged tabs and untracked empty placeholders
        if (meta ? meta.sentHash === tabSignature(tab) : !tab.courses.length) {
          continue;
        }
        await pushTab(tab, mySession);
      }

      assertSession(mySession);
      useCloudStore.setState({
        status: "idle",
        error: null,
        lastSyncedAt: Date.now(),
      });
    },
    (message) => {
      // Debounced flushes retry often; only toast a new error once
      if (useCloudStore.getState().error === message) return;
      toast.error("Could not sync schedules", { description: message });
    },
  );
}

export async function startSync(userId: string) {
  const { ownerId } = useCloudStore.getState();
  if (ownerId !== userId) {
    // Switched accounts in this browser: do not upload the previous
    // account's schedules or keep them under the new identity
    if (ownerId) useScheduleStore.getState().replaceTabs([]);
    useCloudStore.setState({
      ownerId: userId,
      bootstrappedFor: null,
      docs: {},
    });
  }

  unsubscribe ??= useScheduleStore.subscribe((state, prev) => {
    if (state.tabs !== prev.tabs) scheduleFlush();
  });

  const mySession = ++session;
  useCloudStore.setState({ status: "syncing", error: null, prompt: null });

  await runSync(
    mySession,
    async () => {
      const summaries = await fetchCloudSchedules();
      assertSession(mySession);

      const cloudIds = new Set(summaries.map((s) => s.id));
      const localOnlyCount = useScheduleStore
        .getState()
        .tabs.filter((t) => t.courses.length > 0 && !cloudIds.has(t.id)).length;
      const firstForUser = useCloudStore.getState().bootstrappedFor !== userId;

      // Both sides have schedules: let the user choose before mixing them
      if (firstForUser && summaries.length > 0 && localOnlyCount > 0) {
        pendingSummaries = summaries;
        useCloudStore.setState({
          status: "idle",
          prompt: { localOnlyCount, cloudCount: summaries.length },
        });
        return;
      }

      await reconcile(summaries, "merge", mySession, !firstForUser);
      assertSession(mySession);
      useCloudStore.setState({ status: "idle", bootstrappedFor: userId });
    },
    (message) => {
      toast.error("Could not load your schedules", { description: message });
    },
  );
}

export async function resolveSyncPrompt(choice: "merge" | "cloud") {
  const { ownerId, prompt } = useCloudStore.getState();
  if (syncing) return;
  if (!ownerId) {
    useCloudStore.setState({ prompt: null });
    return;
  }

  const mySession = ++session;
  useCloudStore.setState({ status: "syncing", error: null, prompt: null });

  await runSync(
    mySession,
    async () => {
      await reconcile(pendingSummaries, choice, mySession, false);
      assertSession(mySession);
      useCloudStore.setState({ status: "idle", bootstrappedFor: ownerId });
    },
    (message) => {
      // Bring the prompt back so the user can try again
      useCloudStore.setState({ prompt });
      toast.error("Could not apply your choice", { description: message });
    },
  );
}

// Signs out of cloud sync without touching local schedules. Signing in again
// with the same account resumes from the stored metadata.
export function stopSync() {
  unsubscribe?.();
  unsubscribe = null;
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  session++;
  syncing = false;
  pendingFlush = false;
  pendingSummaries = [];
  useCloudStore.setState({ status: "idle", error: null, prompt: null });
}

// Retries a failed sync without a page reload
export function retrySync() {
  const { ownerId } = useCloudStore.getState();
  if (ownerId) void startSync(ownerId);
}

export async function createShareLink(tab: ScheduleTab) {
  if (!useCloudStore.getState().ownerId) {
    throw new Error("Sign in to share schedules");
  }

  // Save first so the link shows the latest version
  const mySession = session;
  await pushTab(tab, mySession);
  const res = await apiFetch(`${SCHEDULES_PATH}/${tab.id}/share`, {
    method: "POST",
  });
  assertSession(mySession);
  if (!res.ok) {
    const body = await readApiError(res);
    throw new Error(body.message || `Failed to share schedule (${res.status})`);
  }

  const share: { token: string; url: string } = await res.json();
  patchDocMeta(tab.id, { shareToken: share.token, shareUrl: share.url });
  return share;
}

export async function revokeShareLink(tabId: string) {
  const res = await apiFetch(`${SCHEDULES_PATH}/${tabId}/share`, {
    method: "DELETE",
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Failed to stop sharing (${res.status})`);
  }
  patchDocMeta(tabId, { shareToken: null, shareUrl: null });
}
