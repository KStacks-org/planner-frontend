// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/lib/auth", () => ({
  apiFetch: (path: string, init?: RequestInit) =>
    fetch(`http://api.test${path}`, init as RequestInit),
}));

import {
  createShareLink,
  flushLocalChanges,
  resolveSyncPrompt,
  revokeShareLink,
  startSync,
  stopSync,
  useCloudStore,
} from "./cloud-sync";
import { useScheduleStore, type ScheduleTab } from "./schedule-store";
import type { Course } from "@/types";

interface Doc {
  id: string;
  name: string;
  payload: { version: number; termCode: string; courses: Course[] };
  revision: number;
  createdAt: string;
  updatedAt: string;
  shareToken: string | null;
  shareUrl: string | null;
}

const docs = new Map<string, Doc>();
const USER = "11111111-1111-1111-1111-111111111111";
const OTHER_USER = "33333333-3333-3333-3333-333333333333";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function installServer() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = (init?.method ?? "GET").toUpperCase();
      const path = url.pathname;

      if (method === "GET" && path === "/schedules/api/schedules") {
        return json(
          [...docs.values()].map((d) => ({
            id: d.id,
            name: d.name,
            revision: d.revision,
            updatedAt: d.updatedAt,
            courseCount: d.payload.courses.length,
            shared: d.shareToken !== null,
          })),
        );
      }

      const shareMatch = path.match(
        /^\/schedules\/api\/schedules\/([^/]+)\/share$/,
      );
      if (shareMatch) {
        const doc = docs.get(shareMatch[1]);
        if (!doc) return json({ message: "not found" }, 404);
        if (method === "POST") {
          doc.shareToken ??= crypto.randomUUID();
          doc.shareUrl = `https://planner.kstacks.org/s/${doc.shareToken}`;
          return json({ token: doc.shareToken, url: doc.shareUrl });
        }
        doc.shareToken = null;
        doc.shareUrl = null;
        return new Response(null, { status: 204 });
      }

      const docMatch = path.match(/^\/schedules\/api\/schedules\/([^/]+)$/);
      if (docMatch) {
        const id = docMatch[1];
        if (method === "GET") {
          const doc = docs.get(id);
          return doc ? json(doc) : json({ message: "not found" }, 404);
        }
        if (method === "DELETE") {
          docs.delete(id);
          return new Response(null, { status: 204 });
        }
        if (method === "PUT") {
          const body = JSON.parse(String(init?.body)) as {
            name: string;
            payload: Doc["payload"];
          };
          const existing = docs.get(id);
          const ifMatch = (
            init?.headers as Record<string, string> | undefined
          )?.["If-Match"];
          if (existing) {
            if (!ifMatch) {
              return json(
                {
                  code: "REVISION_REQUIRED",
                  message: "need revision",
                  current: existing,
                },
                409,
              );
            }
            if (Number(ifMatch) !== existing.revision) {
              return json(
                {
                  code: "REVISION_CONFLICT",
                  message: "stale",
                  current: existing,
                },
                409,
              );
            }
          }
          const now = new Date().toISOString();
          const saved: Doc = {
            id,
            name: body.name,
            payload: body.payload,
            revision: existing ? existing.revision + 1 : 0,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
            shareToken: existing?.shareToken ?? null,
            shareUrl: existing?.shareUrl ?? null,
          };
          docs.set(id, saved);
          return json(saved);
        }
      }

      return json({ message: `unhandled ${method} ${path}` }, 404);
    }),
  );
}

function course(id: number): Course {
  return {
    id,
    crn: 1000 + id,
    section: "01",
    courseCode: "CPCS",
    courseNumber: String(200 + id),
    title: `Course ${id}`,
    primaryInstructor: "TBA",
    credits: 3,
    branch: "Main",
    schedules: [
      {
        type: "Class",
        days: "U",
        time: "8:00 AM - 9:15 AM",
        room: "TBA",
        instructor: "TBA",
      },
    ],
  };
}

function tab(id: string, name: string, courses: Course[]): ScheduleTab {
  return { id, name, courses };
}

function resetDevice(clearServer = true) {
  stopSync();
  if (clearServer) docs.clear();
  localStorage.clear();
  useCloudStore.setState({
    ownerId: null,
    bootstrappedFor: null,
    docs: {},
    status: "idle",
    error: null,
    prompt: null,
    lastSyncedAt: null,
  });
  useScheduleStore
    .getState()
    .replaceTabs([tab(crypto.randomUUID(), "Schedule 1", [])]);
}

describe("cloud sync", () => {
  beforeEach(() => {
    installServer();
    resetDevice();
  });

  it("uploads local schedules on first sign-in and pulls them on another device", async () => {
    const tabId = crypto.randomUUID();
    useScheduleStore
      .getState()
      .replaceTabs([tab(tabId, "Semester", [course(1)])]);

    await startSync(USER);
    expect(docs.get(tabId)?.revision).toBe(0);
    expect(docs.get(tabId)?.payload.courses).toHaveLength(1);
    expect(useCloudStore.getState().status).toBe("idle");

    // Second device: same account, empty local storage but the server keeps its data.
    resetDevice(false);
    await startSync(USER);
    const restored = useScheduleStore.getState().tabs;
    expect(restored).toHaveLength(1);
    expect(restored[0].id).toBe(tabId);
    expect(restored[0].name).toBe("Semester");
    expect(restored[0].courses).toHaveLength(1);
    expect(useCloudStore.getState().bootstrappedFor).toBe(USER);
  });

  it("pushes edits with the current revision and handles a concurrent update", async () => {
    const tabId = crypto.randomUUID();
    useScheduleStore
      .getState()
      .replaceTabs([tab(tabId, "Semester", [course(1)])]);
    await startSync(USER);

    useScheduleStore
      .getState()
      .replaceTabs([tab(tabId, "Semester 2", [course(1), course(2)])]);
    await flushLocalChanges();
    expect(docs.get(tabId)?.revision).toBe(1);
    expect(docs.get(tabId)?.name).toBe("Semester 2");
    expect(docs.get(tabId)?.payload.courses).toHaveLength(2);

    // Another device saves through the same server endpoint.
    const remote = docs.get(tabId)!;
    docs.set(tabId, {
      ...remote,
      name: "From phone",
      revision: remote.revision + 1,
      updatedAt: new Date().toISOString(),
    });

    useScheduleStore
      .getState()
      .replaceTabs([tab(tabId, "Local edit", [course(3)])]);
    await flushLocalChanges();

    const localAfter = useScheduleStore
      .getState()
      .tabs.find((t) => t.id === tabId);
    expect(localAfter?.name).toBe("From phone");
    expect(docs.get(tabId)?.name).toBe("From phone");
  });

  it("deletes a removed tab from the server", async () => {
    const keepId = crypto.randomUUID();
    const dropId = crypto.randomUUID();
    useScheduleStore
      .getState()
      .replaceTabs([
        tab(keepId, "Keep", [course(1)]),
        tab(dropId, "Drop", [course(2)]),
      ]);
    await startSync(USER);
    expect(docs.has(dropId)).toBe(true);

    useScheduleStore.getState().replaceTabs([tab(keepId, "Keep", [course(1)])]);
    await flushLocalChanges();
    expect(docs.has(dropId)).toBe(false);
  });

  it("shares and revokes a schedule", async () => {
    const tabId = crypto.randomUUID();
    useScheduleStore
      .getState()
      .replaceTabs([tab(tabId, "Shared", [course(1)])]);
    await startSync(USER);

    const share = await createShareLink(useScheduleStore.getState().tabs[0]);
    expect(share.url).toContain("https://planner.kstacks.org/s/");
    expect(useCloudStore.getState().docs[tabId].shareToken).toBe(share.token);

    await revokeShareLink(tabId);
    expect(docs.get(tabId)?.shareToken).toBeNull();
    expect(useCloudStore.getState().docs[tabId].shareToken).toBeNull();
  });

  it("propagates a deletion made offline after a reload instead of restoring it", async () => {
    const keepId = crypto.randomUUID();
    const dropId = crypto.randomUUID();
    useScheduleStore
      .getState()
      .replaceTabs([
        tab(keepId, "Keep", [course(1)]),
        tab(dropId, "Drop", [course(2)]),
      ]);
    await startSync(USER);
    expect(docs.has(dropId)).toBe(true);

    // Simulate deleting locally and reloading before the debounce flush runs.
    stopSync();
    useScheduleStore.getState().replaceTabs([tab(keepId, "Keep", [course(1)])]);

    await startSync(USER);
    expect(docs.has(dropId)).toBe(false);
    expect(useScheduleStore.getState().tabs.map((t) => t.id)).toEqual([keepId]);
  });

  it("does not upload the previous account's tabs after an account switch", async () => {
    const tabId = crypto.randomUUID();
    useScheduleStore
      .getState()
      .replaceTabs([tab(tabId, "First user", [course(1)])]);
    await startSync(USER);
    expect(docs.has(tabId)).toBe(true);

    stopSync();
    // The mock server does not scope by user; start the new account empty.
    docs.clear();
    await startSync(OTHER_USER);
    const tabs = useScheduleStore.getState().tabs;
    expect(tabs.some((t) => t.name === "First user")).toBe(false);
    expect(tabs.length).toBeGreaterThan(0);
    expect(docs.size).toBe(0);
    expect(Object.keys(useCloudStore.getState().docs)).toHaveLength(0);
  });

  it("asks before mixing schedules and keeps only cloud ones when chosen", async () => {
    const cloudId = crypto.randomUUID();
    const localId = crypto.randomUUID();
    useScheduleStore
      .getState()
      .replaceTabs([tab(cloudId, "Cloud", [course(1)])]);
    await startSync(USER);

    // Same account on a device that already has its own schedule.
    resetDevice(false);
    useScheduleStore
      .getState()
      .replaceTabs([tab(localId, "Local", [course(2)])]);
    await startSync(USER);
    expect(useCloudStore.getState().prompt).toEqual({
      localOnlyCount: 1,
      cloudCount: 1,
    });

    await resolveSyncPrompt("cloud");
    await flushLocalChanges();
    expect(useScheduleStore.getState().tabs.map((t) => t.id)).toEqual([
      cloudId,
    ]);
    expect(docs.has(localId)).toBe(false);
    expect(useCloudStore.getState().bootstrappedFor).toBe(USER);
  });

  it("merges local schedules into the account when chosen", async () => {
    const cloudId = crypto.randomUUID();
    const localId = crypto.randomUUID();
    useScheduleStore
      .getState()
      .replaceTabs([tab(cloudId, "Cloud", [course(1)])]);
    await startSync(USER);

    resetDevice(false);
    useScheduleStore
      .getState()
      .replaceTabs([tab(localId, "Local", [course(2)])]);
    await startSync(USER);
    await resolveSyncPrompt("merge");

    const ids = useScheduleStore.getState().tabs.map((t) => t.id);
    expect(ids).toHaveLength(2);
    expect(ids).toEqual(expect.arrayContaining([cloudId, localId]));
    expect(docs.has(localId)).toBe(true);
  });

  describe("debounced push", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("pushes local edits after the debounce and then goes idle", async () => {
      const tabId = crypto.randomUUID();
      useScheduleStore
        .getState()
        .replaceTabs([tab(tabId, "Semester", [course(1)])]);
      await startSync(USER);
      await vi.runAllTimersAsync();

      useScheduleStore.getState().renameTab(tabId, "Renamed");
      expect(docs.get(tabId)?.name).toBe("Semester");
      await vi.advanceTimersByTimeAsync(1000);
      expect(docs.get(tabId)?.name).toBe("Renamed");

      // Nothing left to push: no follow-up flush keeps getting scheduled.
      await vi.runAllTimersAsync();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
