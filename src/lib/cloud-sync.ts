import { create } from "zustand";
import { toast } from "sonner";
import { apiFetch } from "@/lib/auth";
import { useScheduleStore, type ScheduleTab } from "@/lib/schedule-store";
import type { Course } from "@/types";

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
	payload: {
		version?: number;
		termCode?: string;
		courses?: Course[];
	};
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

interface CloudDocMeta {
	revision: number;
	updatedAt: string;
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

interface PersistedMeta {
	ownerId: string | null;
	bootstrappedFor: string | null;
	docs: Record<string, CloudDocMeta>;
}

const META_KEY = "kplanner-cloud-meta";
const TERM_CODE = "202702";

class SyncAborted extends Error {}

function loadMeta(): PersistedMeta {
	const empty: PersistedMeta = { ownerId: null, bootstrappedFor: null, docs: {} };
	try {
		const raw = localStorage.getItem(META_KEY);
		if (!raw) return empty;
		const parsed = JSON.parse(raw) as Partial<PersistedMeta>;
		return {
			ownerId: parsed.ownerId ?? null,
			bootstrappedFor: parsed.bootstrappedFor ?? null,
			docs: parsed.docs ?? {},
		};
	} catch {
		return empty;
	}
}

const initialMeta = loadMeta();

export const useCloudStore = create<CloudState>(() => ({
	ownerId: initialMeta.ownerId,
	bootstrappedFor: initialMeta.bootstrappedFor,
	docs: initialMeta.docs,
	status: "idle",
	error: null,
	prompt: null,
	lastSyncedAt: null,
}));

function persistMeta() {
	const s = useCloudStore.getState();
	try {
		localStorage.setItem(
			META_KEY,
			JSON.stringify({
				ownerId: s.ownerId,
				bootstrappedFor: s.bootstrappedFor,
				docs: s.docs,
			}),
		);
	} catch {
		// storage disabled: cloud remains usable for this page session
	}
}

function patchDocMeta(id: string, patch: Partial<CloudDocMeta>) {
	const docs = useCloudStore.getState().docs;
	useCloudStore.setState({ docs: { ...docs, [id]: { ...docs[id], ...patch } as CloudDocMeta } });
	persistMeta();
}

function removeDocMeta(id: string) {
	const docs = { ...useCloudStore.getState().docs };
	delete docs[id];
	useCloudStore.setState({ docs });
	persistMeta();
}

function tabSignature(tab: ScheduleTab) {
	return JSON.stringify({ name: tab.name, courses: tab.courses });
}

function tabPayload(tab: ScheduleTab) {
	return {
		version: 1,
		termCode: TERM_CODE,
		courses: tab.courses,
	};
}

function docToTab(doc: CloudScheduleDoc): ScheduleTab {
	const courses = Array.isArray(doc.payload?.courses)
		? (doc.payload.courses as Course[])
		: [];
	return { id: doc.id, name: doc.name, courses };
}

function metaFromDoc(doc: CloudScheduleDoc) {
	return {
		revision: doc.revision,
		updatedAt: doc.updatedAt,
		sentHash: tabSignature(docToTab(doc)),
	};
}

/** Replaces an existing tab with the server document; never re-adds a deleted tab. */
function applyCloudDoc(doc: CloudScheduleDoc, onlyExisting: boolean) {
	const state = useScheduleStore.getState();
	const exists = state.tabs.some((t) => t.id === doc.id);
	if (!exists && onlyExisting) return;
	const tab = docToTab(doc);
	const tabs = exists
		? state.tabs.map((t) => (t.id === doc.id ? tab : t))
		: [...state.tabs, tab];
	state.replaceTabs(tabs, state.activeTabId);
}

async function readError(res: Response): Promise<{ code?: string; message?: string; current?: CloudScheduleDoc }> {
	try {
		return (await res.json()) as { code?: string; message?: string; current?: CloudScheduleDoc };
	} catch {
		return {};
	}
}

async function getCloud(id: string): Promise<CloudScheduleDoc> {
	const res = await apiFetch(`/schedules/api/schedules/${id}`);
	if (!res.ok) {
		throw new Error(`GET schedule failed with ${res.status}`);
	}
	return (await res.json()) as CloudScheduleDoc;
}

async function deleteCloud(id: string): Promise<void> {
	const res = await apiFetch(`/schedules/api/schedules/${id}`, { method: "DELETE" });
	if (!res.ok && res.status !== 404) {
		throw new Error(`Deleting schedule failed with ${res.status}`);
	}
}

let pendingSummaries: CloudScheduleSummary[] = [];
let syncing = false;
let pendingFlush = false;
let session = 0;
let unsubscribe: (() => void) | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lastErrorToast: string | null = null;

function assertSession(mySession: number) {
	if (mySession !== session) throw new SyncAborted();
}

function drainPendingFlush() {
	if (pendingFlush && syncing) return;
	if (syncing) return;
	pendingFlush = false;
	const state = useCloudStore.getState();
	if (!state.ownerId || state.prompt || state.bootstrappedFor !== state.ownerId) return;
	scheduleFlush();
}

async function listCloud(): Promise<CloudScheduleSummary[]> {
	const res = await apiFetch("/schedules/api/schedules");
	if (!res.ok) throw new Error(`Listing schedules failed with ${res.status}`);
	return (await res.json()) as CloudScheduleSummary[];
}

async function pushTab(
	tab: ScheduleTab,
	meta: CloudDocMeta | undefined,
	mySession: number,
): Promise<CloudScheduleDoc> {
	const payload = tabPayload(tab);
	let currentMeta = meta;
	for (let attempt = 0; attempt < 3; attempt++) {
		assertSession(mySession);
		const headers: Record<string, string> = { "Content-Type": "application/json" };
		if (currentMeta) headers["If-Match"] = String(currentMeta.revision);
		const res = await apiFetch(`/schedules/api/schedules/${tab.id}`, {
			method: "PUT",
			headers,
			body: JSON.stringify({ name: tab.name, payload }),
		});
		assertSession(mySession);
		if (res.ok) {
			const doc = (await res.json()) as CloudScheduleDoc;
			patchDocMeta(doc.id, metaFromDoc(doc));
			return doc;
		}
		const body = await readError(res);
		if (res.status === 409 && body.code === "REVISION_CONFLICT" && body.current) {
			applyCloudDoc(body.current, true);
			patchDocMeta(body.current.id, metaFromDoc(body.current));
			toast.info(`"${tab.name}" changed on another device`, {
				description: "Loaded the newer version from your account.",
			});
			return body.current;
		}
		if (res.status === 409 && body.code === "REVISION_REQUIRED") {
			const fresh = await getCloud(tab.id);
			assertSession(mySession);
			currentMeta = { ...(useCloudStore.getState().docs[tab.id] ?? meta), ...metaFromDoc(fresh) } as CloudDocMeta;
			continue;
		}
		throw new Error(body.message || `Saving schedule failed with ${res.status}`);
	}
	throw new Error("Saving schedule failed after retries");
}

async function reconcile(
	summaries: CloudScheduleSummary[],
	choice: "merge" | "cloud",
	mySession: number,
	wasBootstrapped: boolean,
) {
	const initialTabs = [...useScheduleStore.getState().tabs];
	const initialById = new Map(initialTabs.map((t) => [t.id, t]));
	const summaryIds = new Set(summaries.map((s) => s.id));
	const pulledDocs = new Map<string, CloudScheduleDoc>();
	let concurrentLocalChange = false;

	for (const summary of summaries) {
		assertSession(mySession);
		const initial = initialById.get(summary.id);
		const meta = useCloudStore.getState().docs[summary.id];

		if (choice === "cloud") {
			pulledDocs.set(summary.id, await getCloud(summary.id));
			continue;
		}

		if (!initial && meta && wasBootstrapped) {
			// Present in cloud metadata and previously synced, absent locally: local deletion.
			await deleteCloud(summary.id);
			assertSession(mySession);
			removeDocMeta(summary.id);
			continue;
		}

		if (initial && meta && meta.sentHash !== tabSignature(initial)) {
			await pushTab(initial, meta, mySession);
			continue;
		}

		pulledDocs.set(summary.id, await getCloud(summary.id));
	}

	if (choice === "merge") {
		for (const tab of initialTabs) {
			if (summaryIds.has(tab.id) || useCloudStore.getState().docs[tab.id]) continue;
			if (tab.courses.length === 0) continue;
			await pushTab(tab, undefined, mySession);
		}
	}

	assertSession(mySession);

	const currentTabs = useScheduleStore.getState().tabs;
	const result = new Map(currentTabs.map((t) => [t.id, t]));

	for (const [id, doc] of pulledDocs) {
		const current = result.get(id);
		const initial = initialById.get(id);
		const changedDuringSync =
			!!current && !!initial && tabSignature(current) !== tabSignature(initial);

		if (current) {
			if (choice === "cloud" || !changedDuringSync) {
				result.set(id, docToTab(doc));
			}
			// else keep the edit made while the request was in flight; flush will push it.
		} else if (initial) {
			// Deleted locally while the request was in flight; flush will delete it remotely.
			concurrentLocalChange = true;
		} else if (choice === "cloud" || !useCloudStore.getState().docs[id]) {
			result.set(id, docToTab(doc));
		}
		// An untracked local deletion is represented by the catch above; tracked deletions
		// were already removed on the server before this commit.
		patchDocMeta(id, metaFromDoc(doc));
	}

	// If a current tab was edited while its own push was in flight, keep local and retry.
	for (const [id, initial] of initialById) {
		const current = useScheduleStore.getState().tabs.find((t) => t.id === id);
		if (current && tabSignature(current) !== tabSignature(initial) && summaryIds.has(id)) {
			concurrentLocalChange = true;
		}
	}

	const finalTabs = [...result.values()];
	const docsAfterPull = useCloudStore.getState().docs;
	const withoutPlaceholders = finalTabs.filter(
		(t) => t.courses.length > 0 || docsAfterPull[t.id] || pulledDocs.has(t.id),
	);
	const tabs = withoutPlaceholders.length > 0 ? withoutPlaceholders : finalTabs;
	useScheduleStore.getState().replaceTabs(tabs, useScheduleStore.getState().activeTabId);
	useCloudStore.setState({ lastSyncedAt: Date.now() });
	persistMeta();

	if (concurrentLocalChange) {
		pendingFlush = true;
	}
}

function scheduleFlush() {
	if (syncing) {
		pendingFlush = true;
		return;
	}
	if (flushTimer) clearTimeout(flushTimer);
	flushTimer = setTimeout(() => {
		flushTimer = null;
		void flushLocalChanges();
	}, 800);
}

export async function flushLocalChanges() {
	const state = useCloudStore.getState();
	const userId = state.ownerId;
	if (!userId || syncing || state.prompt) return;
	if (state.bootstrappedFor !== userId) return;

	const mySession = session;
	syncing = true;
	pendingFlush = false;
	try {
		const tabs = useScheduleStore.getState().tabs;
		const tabIds = new Set(tabs.map((t) => t.id));

		for (const id of Object.keys(useCloudStore.getState().docs)) {
			if (tabIds.has(id)) continue;
			assertSession(mySession);
			await deleteCloud(id);
			assertSession(mySession);
			removeDocMeta(id);
		}

		for (const tab of tabs) {
			const meta = useCloudStore.getState().docs[tab.id];
			if (!meta && tab.courses.length === 0) continue;
			if (meta && meta.sentHash === tabSignature(tab)) continue;
			assertSession(mySession);
			await pushTab(tab, meta, mySession);
		}

		assertSession(mySession);
		useCloudStore.setState({
			status: "idle",
			error: null,
			lastSyncedAt: Date.now(),
		});
		lastErrorToast = null;
	} catch (e) {
		if (e instanceof SyncAborted) return;
		const message = e instanceof Error ? e.message : "Sync failed";
		useCloudStore.setState({ status: "error", error: message });
		if (lastErrorToast !== message) {
			lastErrorToast = message;
			toast.error("Could not sync schedules", { description: message });
		}
	} finally {
		if (mySession === session) {
			syncing = false;
			drainPendingFlush();
		}
	}
}

/**
 * Signs out of cloud sync without touching local schedules. A later sign-in
 * with the same account resumes from the hidden metadata; a different account
 * starts from that account's own documents.
 */
export function stopSync() {
	if (unsubscribe) {
		unsubscribe();
		unsubscribe = null;
	}
	if (flushTimer) {
		clearTimeout(flushTimer);
		flushTimer = null;
	}
	session++;
	syncing = false;
	pendingFlush = false;
	pendingSummaries = [];
	useCloudStore.setState({ status: "idle", error: null, prompt: null });
}

export async function startSync(userId: string) {
	const state = useCloudStore.getState();
	const previousOwner = state.ownerId;

	if (previousOwner && previousOwner !== userId) {
		// Switched accounts in the same browser: do not upload the previous account's
		// schedules (or persist them locally under the new identity).
		useScheduleStore.getState().replaceTabs([]);
		useCloudStore.setState({
			ownerId: userId,
			docs: {},
			bootstrappedFor: null,
			status: "idle",
			error: null,
			prompt: null,
		});
	} else if (previousOwner !== userId) {
		useCloudStore.setState({
			ownerId: userId,
			docs: {},
			bootstrappedFor: null,
			status: "idle",
			error: null,
			prompt: null,
		});
	}
	persistMeta();

	if (!unsubscribe) {
		unsubscribe = useScheduleStore.subscribe((state, prev) => {
			if (state.tabs === prev.tabs) return;
			if (syncing) {
				pendingFlush = true;
				return;
			}
			scheduleFlush();
		});
	}

	const mySession = ++session;
	syncing = true;
	useCloudStore.setState({ status: "syncing", error: null, prompt: null });

	try {
		const summaries = await listCloud();
		assertSession(mySession);
		const cloudIds = new Set(summaries.map((s) => s.id));
		const meaningfulLocal = useScheduleStore
			.getState()
			.tabs.filter((t) => t.courses.length > 0);
		const localOnly = meaningfulLocal.filter((t) => !cloudIds.has(t.id));
		const firstForUser = useCloudStore.getState().bootstrappedFor !== userId;

		if (firstForUser && summaries.length > 0 && localOnly.length > 0) {
			pendingSummaries = summaries;
			useCloudStore.setState({
				status: "idle",
				prompt: {
					localOnlyCount: localOnly.length,
					cloudCount: summaries.length,
				},
			});
			return;
		}

		await reconcile(summaries, "merge", mySession, !firstForUser);
		assertSession(mySession);
		useCloudStore.setState({
			status: "idle",
			bootstrappedFor: userId,
			prompt: null,
		});
		persistMeta();
	} catch (e) {
		if (e instanceof SyncAborted) return;
		const message = e instanceof Error ? e.message : "Sync failed";
		useCloudStore.setState({ status: "error", error: message });
		toast.error("Could not load your schedules", { description: message });
	} finally {
		if (mySession === session) {
			syncing = false;
			drainPendingFlush();
		}
	}
}

export async function resolveSyncPrompt(choice: "merge" | "cloud") {
	if (syncing) return;
	const userId = useCloudStore.getState().ownerId;
	if (!userId) {
		useCloudStore.setState({ prompt: null });
		return;
	}
	const mySession = ++session;
	const previousPrompt = useCloudStore.getState().prompt;
	syncing = true;
	useCloudStore.setState({ status: "syncing", prompt: null, error: null });
	try {
		await reconcile(pendingSummaries, choice, mySession, false);
		assertSession(mySession);
		useCloudStore.setState({
			status: "idle",
			bootstrappedFor: userId,
			prompt: null,
		});
		persistMeta();
	} catch (e) {
		if (e instanceof SyncAborted) return;
		const message = e instanceof Error ? e.message : "Sync failed";
		useCloudStore.setState({ status: "error", error: message, prompt: previousPrompt });
		toast.error("Could not apply your choice", { description: message });
	} finally {
		if (mySession === session) {
			syncing = false;
			drainPendingFlush();
		}
	}
}

/** Retries the initial or failed sync without a page reload. */
export function retrySync() {
	const state = useCloudStore.getState();
	if (!state.ownerId) return;
	void startSync(state.ownerId);
}

export async function createShareLink(tab: ScheduleTab) {
	const state = useCloudStore.getState();
	if (!state.ownerId) throw new Error("Sign in to share schedules.");
	const mySession = session;
	const doc = await pushTab(tab, state.docs[tab.id], mySession);
	const res = await apiFetch(`/schedules/api/schedules/${tab.id}/share`, {
		method: "POST",
	});
	assertSession(mySession);
	if (!res.ok) {
		const body = await readError(res);
		throw new Error(body.message || `Sharing failed with ${res.status}`);
	}
	const share = (await res.json()) as { token: string; url: string };
	patchDocMeta(tab.id, {
		...metaFromDoc(doc),
		shareToken: share.token,
		shareUrl: share.url,
	});
	return share;
}

export async function revokeShareLink(tabId: string) {
	const res = await apiFetch(`/schedules/api/schedules/${tabId}/share`, {
		method: "DELETE",
	});
	if (!res.ok && res.status !== 404) {
		throw new Error(`Stopping share failed with ${res.status}`);
	}
	patchDocMeta(tabId, { shareToken: null, shareUrl: null });
}
