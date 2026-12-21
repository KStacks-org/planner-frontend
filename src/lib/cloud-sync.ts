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

function metaFromDoc(doc: CloudScheduleDoc): CloudDocMeta {
	return {
		revision: doc.revision,
		updatedAt: doc.updatedAt,
		sentHash: tabSignature(docToTab(doc)),
		shareToken: doc.shareToken,
		shareUrl: doc.shareUrl,
	};
}

function setDocMeta(doc: CloudScheduleDoc) {
	const docs = { ...useCloudStore.getState().docs, [doc.id]: metaFromDoc(doc) };
	useCloudStore.setState({ docs });
	persistMeta();
}

/** Replaces or appends a tab with the server document without echoing a push. */
function applyCloudDoc(doc: CloudScheduleDoc) {
	const tab = docToTab(doc);
	const state = useScheduleStore.getState();
	const exists = state.tabs.some((t) => t.id === doc.id);
	const tabs = exists
		? state.tabs.map((t) => (t.id === doc.id ? tab : t))
		: [...state.tabs, tab];
	state.replaceTabs(tabs, state.activeTabId);
	if (doc.shareToken !== null) {
		const current = useCloudStore.getState().docs[doc.id];
		if (current) {
			useCloudStore.setState({
				docs: {
					...useCloudStore.getState().docs,
					[doc.id]: { ...current, shareToken: doc.shareToken, shareUrl: doc.shareUrl },
				},
			});
			persistMeta();
		}
	}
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

async function pushTab(tab: ScheduleTab, meta?: CloudDocMeta): Promise<CloudScheduleDoc> {
	const payload = tabPayload(tab);
	for (let attempt = 0; attempt < 3; attempt++) {
		const headers: Record<string, string> = { "Content-Type": "application/json" };
		if (meta) headers["If-Match"] = String(meta.revision);
		const res = await apiFetch(`/schedules/api/schedules/${tab.id}`, {
			method: "PUT",
			headers,
			body: JSON.stringify({ name: tab.name, payload }),
		});
		if (res.ok) {
			const doc = (await res.json()) as CloudScheduleDoc;
			setDocMeta(doc);
			return doc;
		}
		const body = await readError(res);
		if (res.status === 409 && body.code === "REVISION_CONFLICT" && body.current) {
			applyCloudDoc(body.current);
			setDocMeta(body.current);
			toast.info(`"${tab.name}" changed on another device`, {
				description: "Loaded the newer version from your account.",
			});
			return body.current;
		}
		if (res.status === 409 && body.code === "REVISION_REQUIRED") {
			const fresh = await getCloud(tab.id);
			meta = metaFromDoc(fresh);
			continue;
		}
		throw new Error(body.message || `Saving schedule failed with ${res.status}`);
	}
	throw new Error("Saving schedule failed after retries");
}

let pendingSummaries: CloudScheduleSummary[] = [];
let syncing = false;
let unsubscribe: (() => void) | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let lastErrorToast: string | null = null;

async function listCloud(): Promise<CloudScheduleSummary[]> {
	const res = await apiFetch("/schedules/api/schedules");
	if (!res.ok) throw new Error(`Listing schedules failed with ${res.status}`);
	return (await res.json()) as CloudScheduleSummary[];
}

async function reconcile(
	summaries: CloudScheduleSummary[],
	choice: "merge" | "cloud",
) {
	const docs = { ...useCloudStore.getState().docs };
	const localTabs = [...useScheduleStore.getState().tabs];
	const summaryIds = new Set(summaries.map((s) => s.id));
	const map = new Map(localTabs.map((t) => [t.id, t]));

	if (choice === "cloud") {
		for (const id of [...map.keys()]) {
			if (!summaryIds.has(id)) map.delete(id);
		}
	}

	for (const summary of summaries) {
		const local = map.get(summary.id);
		const meta = docs[summary.id];

		if (choice === "cloud" || !local || !meta || meta.sentHash === tabSignature(local)) {
			const doc = await getCloud(summary.id);
			map.set(doc.id, docToTab(doc));
			docs[doc.id] = metaFromDoc(doc);
			continue;
		}

		// Local edits not yet pushed for a schedule that exists remotely.
		const doc = await pushTab(local, meta);
		map.set(doc.id, docToTab(doc));
		docs[doc.id] = metaFromDoc(doc);
	}

	if (choice === "merge") {
		for (const tab of localTabs) {
			if (summaryIds.has(tab.id) || !map.has(tab.id)) continue;
			const meta = docs[tab.id];
			if (!meta && tab.courses.length === 0) continue;
			const doc = await pushTab(tab, meta);
			map.set(doc.id, docToTab(doc));
			docs[doc.id] = metaFromDoc(doc);
		}
	}

	const all = [...map.values()];
	const meaningful = all.filter((t) => t.courses.length > 0 || docs[t.id]);
	const finalTabs = meaningful.length > 0 ? meaningful : all;
	useScheduleStore.getState().replaceTabs(finalTabs);
	useCloudStore.setState({ docs, lastSyncedAt: Date.now() });
	persistMeta();
}

function scheduleFlush() {
	if (syncing) return;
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

	syncing = true;
	try {
		const tabs = useScheduleStore.getState().tabs;
		const docs = { ...useCloudStore.getState().docs };
		const tabIds = new Set(tabs.map((t) => t.id));

		for (const id of Object.keys(docs)) {
			if (!tabIds.has(id)) {
				const res = await apiFetch(`/schedules/api/schedules/${id}`, {
					method: "DELETE",
				});
				if (res.ok || res.status === 404) {
					delete docs[id];
				}
			}
		}

		for (const tab of tabs) {
			const meta = docs[tab.id];
			if (!meta && tab.courses.length === 0) continue;
			if (meta && meta.sentHash === tabSignature(tab)) continue;
			const doc = await pushTab(tab, meta);
			docs[doc.id] = metaFromDoc(doc);
		}

		useCloudStore.setState({
			docs,
			status: "idle",
			error: null,
			lastSyncedAt: Date.now(),
		});
		persistMeta();
		lastErrorToast = null;
	} catch (e) {
		const message = e instanceof Error ? e.message : "Sync failed";
		useCloudStore.setState({ status: "error", error: message });
		if (lastErrorToast !== message) {
			lastErrorToast = message;
			toast.error("Could not sync schedules", { description: message });
		}
	} finally {
		syncing = false;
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
	useCloudStore.setState({ status: "idle", error: null, prompt: null });
}

export async function startSync(userId: string) {
	if (useCloudStore.getState().ownerId !== userId) {
		useCloudStore.setState({
			ownerId: userId,
			docs: {},
			bootstrappedFor: null,
			status: "idle",
			error: null,
			prompt: null,
		});
		persistMeta();
	}

	if (!unsubscribe) {
		unsubscribe = useScheduleStore.subscribe((state, prev) => {
			if (state.tabs === prev.tabs) return;
			scheduleFlush();
		});
	}

	if (syncing) return;
	syncing = true;
	useCloudStore.setState({ status: "syncing", error: null, prompt: null });

	try {
		const summaries = await listCloud();
		const cloudIds = new Set(summaries.map((s) => s.id));
		const meaningfulLocal = useScheduleStore
			.getState()
			.tabs.filter((t) => t.courses.length > 0);
		const localOnly = meaningfulLocal.filter((t) => !cloudIds.has(t.id));
		const firstForUser =
			useCloudStore.getState().bootstrappedFor !== userId;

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

		await reconcile(summaries, "merge");
		useCloudStore.setState({
			status: "idle",
			bootstrappedFor: userId,
			prompt: null,
		});
		persistMeta();
	} catch (e) {
		const message = e instanceof Error ? e.message : "Sync failed";
		useCloudStore.setState({ status: "error", error: message });
		toast.error("Could not load your schedules", { description: message });
	} finally {
		syncing = false;
	}
}

export async function resolveSyncPrompt(choice: "merge" | "cloud") {
	if (syncing) return;
	const userId = useCloudStore.getState().ownerId;
	if (!userId) {
		useCloudStore.setState({ prompt: null });
		return;
	}
	syncing = true;
	useCloudStore.setState({ status: "syncing", prompt: null, error: null });
	try {
		const summaries = pendingSummaries;
		await reconcile(summaries, choice);
		useCloudStore.setState({
			status: "idle",
			bootstrappedFor: userId,
			prompt: null,
		});
		persistMeta();
	} catch (e) {
		const message = e instanceof Error ? e.message : "Sync failed";
		useCloudStore.setState({ status: "error", error: message });
		toast.error("Could not apply your choice", { description: message });
	} finally {
		syncing = false;
	}
}

export async function createShareLink(tab: ScheduleTab) {
	const state = useCloudStore.getState();
	if (!state.ownerId) throw new Error("Sign in to share schedules.");
	const doc = await pushTab(tab, state.docs[tab.id]);
	const res = await apiFetch(`/schedules/api/schedules/${tab.id}/share`, {
		method: "POST",
	});
	if (!res.ok) {
		const body = await readError(res);
		throw new Error(body.message || `Sharing failed with ${res.status}`);
	}
	const share = (await res.json()) as { token: string; url: string };
	const docs = {
		...useCloudStore.getState().docs,
		[tab.id]: {
			...metaFromDoc(doc),
			shareToken: share.token,
			shareUrl: share.url,
		},
	};
	useCloudStore.setState({ docs });
	persistMeta();
	return share;
}

export async function revokeShareLink(tabId: string) {
	const res = await apiFetch(`/schedules/api/schedules/${tabId}/share`, {
		method: "DELETE",
	});
	if (!res.ok && res.status !== 404) {
		throw new Error(`Stopping share failed with ${res.status}`);
	}
	const docs = { ...useCloudStore.getState().docs };
	if (docs[tabId]) {
		docs[tabId] = { ...docs[tabId], shareToken: null, shareUrl: null };
		useCloudStore.setState({ docs });
		persistMeta();
	}
}
