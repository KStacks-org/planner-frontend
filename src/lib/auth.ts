import { useQuery, useQueryClient } from "@tanstack/react-query";

/** Mirrors com.kaustack.auth.model.User, returned by GET /auth/me. */
export interface AuthUser {
	id: string;
	name: string;
	email: string;
	gender: "UNKNOWN" | "MALE" | "FEMALE";
}

export const API_URL = (import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");
export const AUTH_QUERY_KEY = ["auth-user"] as const;

const RETURN_TO_KEY = "auth:return-to";

function apiUrl(path: string) {
	if (!API_URL) {
		throw new Error(
			"VITE_API_URL is not set. It is baked in at build time, so the build/image is misconfigured.",
		);
	}
	return `${API_URL}${path}`;
}

let refreshInFlight: Promise<boolean> | null = null;

export function refreshAccessToken(): Promise<boolean> {
	if (!refreshInFlight) {
		refreshInFlight = fetch(apiUrl("/auth/refresh"), {
			method: "POST",
			credentials: "include",
		})
			.then((response) => response.ok)
			.catch(() => false)
			.finally(() => {
				refreshInFlight = null;
			});
	}
	return refreshInFlight;
}

/**
 * fetch against the KStacks API with cookies enabled. When the 5 minute
 * access token has expired, refreshes once and retries before giving up.
 */
export async function apiFetch(
	path: string,
	init: RequestInit = {},
	retry = true,
): Promise<Response> {
	const response = await fetch(apiUrl(path), {
		...init,
		credentials: "include",
	});
	if (response.status === 401 && retry) {
		const refreshed = await refreshAccessToken();
		if (refreshed) {
			return apiFetch(path, init, false);
		}
	}
	return response;
}

async function fetchCurrentUser(): Promise<AuthUser | null> {
	let response = await apiFetch("/auth/me");
	if (response.status === 401) {
		const refreshed = await refreshAccessToken();
		if (!refreshed) return null;
		response = await apiFetch("/auth/me", {}, false);
		if (response.status === 401) return null;
	}
	if (!response.ok) {
		throw new Error(`GET /auth/me failed with ${response.status}`);
	}
	return (await response.json()) as AuthUser;
}

export function useAuth() {
	return useQuery({
		queryKey: AUTH_QUERY_KEY,
		queryFn: fetchCurrentUser,
		retry: 1,
		staleTime: 1000 * 60 * 4,
	});
}

/**
 * Sends the user through the KStacks auth service and back to the planner
 * page they were on. The auth service only accepts allowlisted origins.
 */
export function startLogin(returnTo?: string) {
	const target =
		returnTo ??
		`${window.location.origin}${window.location.pathname}${window.location.search}`;
	try {
		sessionStorage.setItem(RETURN_TO_KEY, target);
	} catch {
		// storage disabled: backend redirects to the configured default
	}
	window.location.href = `${apiUrl("/auth/login")}?return_to=${encodeURIComponent(target)}`;
}

export function useLogout() {
	const queryClient = useQueryClient();
	return async () => {
		try {
			const response = await fetch(apiUrl("/auth/logout"), {
				method: "POST",
				credentials: "include",
			});
			if (!response.ok) {
				console.error(`POST /auth/logout failed with ${response.status}`);
			}
		} catch (e) {
			console.error("Error signing out: ", e);
		}
		// Publish null so mounted observers see the signed-out state.
		queryClient.setQueryData(AUTH_QUERY_KEY, null);
	};
}
