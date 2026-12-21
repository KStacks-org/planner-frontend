import { useEffect } from "react";
import { useAuth } from "@/lib/auth";
import { startSync, stopSync } from "@/lib/cloud-sync";

/**
 * Keeps cloud sync tied to the auth query. Mounted once at the app root.
 */
export function SyncEffects() {
	const { data: user, isFetched } = useAuth();

	useEffect(() => {
		if (!isFetched) return;
		if (user) {
			void startSync(user.id);
		} else {
			stopSync();
		}
	}, [isFetched, user?.id]);

	useEffect(() => () => stopSync(), []);

	return null;
}
