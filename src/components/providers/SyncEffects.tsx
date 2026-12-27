import { useEffect } from "react";
import { useAuth } from "@/lib/auth";
import { startSync, stopSync } from "@/lib/cloud-sync";

// Keeps cloud sync tied to the signed-in user. Mounted once at the app root.
export function SyncEffects() {
  const { data: user } = useAuth();
  const userId = user?.id;

  useEffect(() => {
    if (!userId) return;

    void startSync(userId);

    // Runs on sign-out, account switch, and unmount
    return () => stopSync();
  }, [userId]);

  return null;
}
