import { useAuth, startLogin, useLogout } from "@/lib/auth";
import { useCloudStore, retrySync } from "@/lib/cloud-sync";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Cloud,
  CloudOff,
  Loader2,
  LogIn,
  LogOut,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";

function getInitials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return (parts[0][0] + (parts[1]?.[0] ?? "")).toUpperCase();
}

function SyncStatusIcon() {
  const status = useCloudStore((s) => s.status);
  const error = useCloudStore((s) => s.error);

  if (status === "syncing") {
    return (
      <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
    );
  }
  if (status === "error") {
    return (
      <CloudOff
        className="h-3.5 w-3.5 text-destructive"
        aria-label={error ?? "Sync error"}
      />
    );
  }
  return <Cloud className="h-3.5 w-3.5 text-primary" aria-label="Synced" />;
}

export function UserMenu() {
  const { data: user, isLoading } = useAuth();
  const logout = useLogout();
  const status = useCloudStore((s) => s.status);
  const lastSyncedAt = useCloudStore((s) => s.lastSyncedAt);

  if (isLoading) return <Skeleton className="h-9 w-20" />;

  if (!user) {
    return (
      <Button
        variant="outline"
        className="h-9 gap-2"
        onClick={() => startLogin()}
        aria-label="Sign in"
      >
        <LogIn className="h-4 w-4" />
        <span className="hidden sm:inline">Sign in</span>
      </Button>
    );
  }

  const statusText =
    status === "syncing"
      ? "Syncing…"
      : status === "error"
        ? "Sync failed"
        : lastSyncedAt
          ? "Synced"
          : "Signed in";

  const handleLogout = async () => {
    await logout();
    toast.success("Signed out", {
      description: "Your schedules stay on this device.",
    });
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          className="h-9 gap-2 px-1.5"
          aria-label="Open account menu"
        >
          <Avatar size="sm">
            <AvatarFallback className="bg-primary/15 text-primary text-[11px] font-bold">
              {getInitials(user.name)}
            </AvatarFallback>
          </Avatar>
          <span className="hidden md:inline max-w-28 truncate text-xs">
            {user.name.split(" ")[0]}
          </span>
          <SyncStatusIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="space-y-0.5">
          <div className="text-sm font-medium truncate">{user.name}</div>
          <div className="text-xs font-normal text-muted-foreground truncate">
            {user.email}
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled className="text-muted-foreground">
          <SyncStatusIcon />
          {statusText}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {status === "error" && (
          <DropdownMenuItem onClick={retrySync}>
            <RefreshCw className="h-3.5 w-3.5" />
            Retry sync
          </DropdownMenuItem>
        )}
        <DropdownMenuItem variant="destructive" onClick={handleLogout}>
          <LogOut className="h-3.5 w-3.5" />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
