import { useQuery, useQueryClient } from "@tanstack/react-query";

const API_URL = (import.meta.env.VITE_API_URL || "").replace(/\/+$/, "");

const AUTH_QUERY_KEY = ["auth-user"] as const;

// Mirrors com.kaustack.auth.model.User, returned by GET /auth/me
export interface AuthUser {
  id: string;
  name: string;
  email: string;
  gender: "UNKNOWN" | "MALE" | "FEMALE";
}

export function apiUrl(path: string) {
  // VITE_API_URL is baked in at build time, so a missing value means a bad build
  if (!API_URL) throw new Error("VITE_API_URL is not set");
  return `${API_URL}${path}`;
}

// Share one refresh between concurrent 401s
let refreshInFlight: Promise<boolean> | null = null;

function refreshAccessToken(): Promise<boolean> {
  refreshInFlight ??= fetch(apiUrl("/auth/refresh"), {
    method: "POST",
    credentials: "include",
  })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

// fetch against the KStacks API with cookies. The access token only lives
// 5 minutes, so on a 401 we refresh once and retry before giving up.
export async function apiFetch(
  path: string,
  init: RequestInit = {},
  retry = true,
): Promise<Response> {
  const res = await fetch(apiUrl(path), { ...init, credentials: "include" });
  if (res.status === 401 && retry && (await refreshAccessToken())) {
    return apiFetch(path, init, false);
  }
  return res;
}

async function fetchCurrentUser(): Promise<AuthUser | null> {
  const res = await apiFetch("/auth/me");
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`Failed to fetch user (${res.status})`);
  return res.json();
}

export function useAuth() {
  return useQuery({
    queryKey: AUTH_QUERY_KEY,
    queryFn: fetchCurrentUser,
    retry: 1,
    staleTime: 1000 * 60 * 4,
  });
}

// Sends the user through the KStacks auth service, which redirects back to
// the current page. Only allowlisted origins are accepted by the backend.
export function startLogin() {
  const { origin, pathname, search } = window.location;
  const returnTo = encodeURIComponent(`${origin}${pathname}${search}`);
  window.location.href = `${apiUrl("/auth/login")}?return_to=${returnTo}`;
}

export function useLogout() {
  const queryClient = useQueryClient();

  return async () => {
    try {
      const res = await apiFetch("/auth/logout", { method: "POST" }, false);
      if (!res.ok) console.error(`Sign out failed (${res.status})`);
    } catch (e) {
      console.error("Sign out failed:", e);
    }
    // Publish null so mounted observers see the signed-out state
    queryClient.setQueryData(AUTH_QUERY_KEY, null);
  };
}
