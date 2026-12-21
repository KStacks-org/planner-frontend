import { Cloud, GitMerge } from "lucide-react";
import { resolveSyncPrompt, useCloudStore } from "@/lib/cloud-sync";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

// Shown on the first sign-in when both this device and the account have
// schedules. The user must pick one; it cannot be dismissed.
export function SyncPromptDialog() {
  const prompt = useCloudStore((s) => s.prompt);
  const isSyncing = useCloudStore((s) => s.status === "syncing");

  if (!prompt) return null;

  return (
    <Dialog open>
      <DialogContent
        showCloseButton={false}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>Schedules on this device</DialogTitle>
          <DialogDescription>
            This device has {plural(prompt.localOnlyCount, "schedule")} not in
            your account, and your account has{" "}
            {plural(prompt.cloudCount, "schedule")}. Choose what to keep.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="outline"
            className="gap-2"
            disabled={isSyncing}
            onClick={() => resolveSyncPrompt("cloud")}
          >
            <Cloud className="h-4 w-4" />
            Use cloud schedules
          </Button>
          <Button
            className="gap-2"
            disabled={isSyncing}
            onClick={() => resolveSyncPrompt("merge")}
          >
            <GitMerge className="h-4 w-4" />
            Merge schedules
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
