import { useState } from "react";
import { startLogin, useAuth } from "@/lib/auth";
import {
  createShareLink,
  revokeShareLink,
  useCloudStore,
} from "@/lib/cloud-sync";
import type { ScheduleTab } from "@/lib/schedule-store";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { Check, Copy, Loader2, Share2 } from "lucide-react";
import { toast } from "sonner";

interface ShareScheduleButtonProps {
  tab: ScheduleTab;
}

// Keyed by tab id in the planner, so local state resets when the tab changes
export function ShareScheduleButton({ tab }: ShareScheduleButtonProps) {
  const { data: user } = useAuth();
  // createShareLink/revokeShareLink keep this up to date
  const shareUrl = useCloudStore((s) => s.docs[tab.id]?.shareUrl ?? null);

  const [open, setOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const handleOpen = async () => {
    if (!user) {
      toast.info("Sign in to share a schedule");
      startLogin();
      return;
    }

    setOpen(true);
    setCopied(false);
    if (shareUrl) return;

    setIsLoading(true);
    try {
      await createShareLink(tab);
    } catch (error) {
      console.error("Failed to create share link:", error);
      toast.error("Could not create a share link", {
        description: error instanceof Error ? error.message : undefined,
      });
      setOpen(false);
    } finally {
      setIsLoading(false);
    }
  };

  const handleCopy = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      toast.success("Link copied");
    } catch {
      toast.error("Copy failed", {
        description: "Select the link and copy it manually.",
      });
    }
  };

  const handleRevoke = async () => {
    setIsLoading(true);
    try {
      await revokeShareLink(tab.id);
      toast.success(`Stopped sharing "${tab.name}"`);
      setOpen(false);
    } catch (error) {
      console.error("Failed to revoke share link:", error);
      toast.error("Could not stop sharing", {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="outline"
            size="icon"
            className="h-8 w-8"
            onClick={handleOpen}
            aria-label="Share schedule"
          >
            <Share2 className="h-4 w-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {user ? "Share schedule" : "Sign in to share"}
        </TooltipContent>
      </Tooltip>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Share &ldquo;{tab.name}&rdquo;</DialogTitle>
            <DialogDescription>
              Anyone with this link can view the schedule, but not edit it. You
              can stop sharing at any time.
            </DialogDescription>
          </DialogHeader>

          {shareUrl ? (
            <div className="flex gap-2">
              <Input
                readOnly
                value={shareUrl}
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button
                variant="outline"
                size="icon"
                onClick={handleCopy}
                aria-label="Copy link"
              >
                {copied ? (
                  <Check className="h-4 w-4 text-primary" />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
              </Button>
            </div>
          ) : (
            isLoading && (
              <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Creating link…
              </div>
            )
          )}

          <DialogFooter>
            {shareUrl && (
              <Button
                variant="outline"
                className="text-destructive hover:text-destructive"
                disabled={isLoading}
                onClick={handleRevoke}
              >
                Stop sharing
              </Button>
            )}
            <Button onClick={() => setOpen(false)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
