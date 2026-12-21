import { Loader2, LogIn, LogOut, Cloud, CloudOff, RefreshCw } from "lucide-react";
import { useAuth, startLogin, useLogout } from "@/lib/auth";
import { useCloudStore, retrySync } from "@/lib/cloud-sync";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

function initials(name: string) {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	if (parts.length === 0) return "?";
	return (parts[0][0] + (parts[1]?.[0] ?? "")).toUpperCase();
}

function SyncStatusIcon() {
	const status = useCloudStore((s) => s.status);
	const error = useCloudStore((s) => s.error);
	if (status === "syncing") {
		return <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />;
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

	if (isLoading) {
		return <div className="h-8 w-20 animate-pulse bg-muted" />;
	}

	if (!user) {
		return (
			<Button
				variant="outline"
				size="sm"
				className="h-8 gap-1.5"
				aria-label="Sign in"
				onClick={() => startLogin()}
			>
				<LogIn className="h-3.5 w-3.5" />
				<span className="hidden sm:inline">Sign in</span>
			</Button>
		);
	}

	const statusText =
		status === "syncing"
			? "Syncing..."
			: status === "error"
				? "Sync failed"
				: lastSyncedAt
					? "Synced"
					: "Signed in";

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className="h-8 gap-2 px-1.5"
					aria-label="Open account menu"
				>
					<span
						className={cn(
							"h-6 w-6 rounded-full bg-primary/15 text-primary text-[11px] font-bold",
							"flex items-center justify-center shrink-0",
						)}
						aria-hidden="true"
					>
						{initials(user.name)}
					</span>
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
				<DropdownMenuItem disabled className="gap-2 text-xs text-muted-foreground">
					{status === "syncing" ? (
						<RefreshCw className="h-3.5 w-3.5 animate-spin" />
					) : (
						<SyncStatusIcon />
					)}
					{statusText}
				</DropdownMenuItem>
		<DropdownMenuSeparator />
				{status === "error" && (
					<DropdownMenuItem className="gap-2" onClick={() => retrySync()}>
						<RefreshCw className="h-3.5 w-3.5" />
						Retry sync
					</DropdownMenuItem>
				)}
				<DropdownMenuItem
					className="gap-2 text-destructive focus:text-destructive"
					onClick={() => {
						void logout();
					}}
				>
					<LogOut className="h-3.5 w-3.5" />
					Sign out
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
