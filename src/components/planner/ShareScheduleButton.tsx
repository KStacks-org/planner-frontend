import { useEffect, useState } from "react";
import { Check, Copy, Loader2, Share2 } from "lucide-react";
import { toast } from "sonner";
import { startLogin, useAuth } from "@/lib/auth";
import {
	createShareLink,
	revokeShareLink,
	useCloudStore,
} from "@/lib/cloud-sync";
import type { ScheduleTab } from "@/lib/schedule-store";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

export function ShareScheduleButton({ tab }: { tab: ScheduleTab }) {
	const { data: user } = useAuth();
	const storedUrl = useCloudStore((s) => s.docs[tab.id]?.shareUrl ?? null);
	const [open, setOpen] = useState(false);
	const [loading, setLoading] = useState(false);
	const [url, setUrl] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		// The parent also keys this component by tab.id; this guards state if reused.
		setOpen(false);
		setUrl(null);
		setLoading(false);
		setCopied(false);
	}, [tab.id]);

	const handleOpen = async () => {
		if (!user) {
			toast.info("Sign in to share a schedule");
			startLogin();
			return;
		}
		setOpen(true);
		setCopied(false);
		if (storedUrl) {
			setUrl(storedUrl);
			return;
		}
		setLoading(true);
		try {
			const share = await createShareLink(tab);
			setUrl(share.url);
		} catch (e) {
			toast.error("Could not create a share link", {
				description: e instanceof Error ? e.message : undefined,
			});
			setOpen(false);
		} finally {
			setLoading(false);
		}
	};

	const handleCopy = async () => {
		if (!url) return;
		try {
			await navigator.clipboard.writeText(url);
			setCopied(true);
			toast.success("Link copied");
		} catch {
			toast.error("Copy failed. Select the link and copy it manually.");
		}
	};

	const handleRevoke = async () => {
		setLoading(true);
		try {
			await revokeShareLink(tab.id);
			setUrl(null);
			toast.success("Sharing stopped");
			setOpen(false);
		} catch (e) {
			toast.error("Could not stop sharing", {
				description: e instanceof Error ? e.message : undefined,
			});
		} finally {
			setLoading(false);
		}
	};

	return (
		<>
			<Button
				variant="outline"
				size="icon"
				className="h-8 w-8"
				onClick={() => void handleOpen()}
				title="Share schedule"
				aria-label="Share schedule"
			>
				<Share2 className="h-4 w-4" />
			</Button>

			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Share "{tab.name}"</DialogTitle>
						<DialogDescription>
							Anyone with this link can view the schedule. They cannot edit it.
							You can stop sharing at any time.
						</DialogDescription>
					</DialogHeader>

					{loading && !url ? (
						<div className="flex items-center gap-2 text-sm text-muted-foreground py-2">
							<Loader2 className="h-4 w-4 animate-spin" />
							Creating link...
						</div>
					) : url ? (
						<div className="flex gap-2">
							<Input readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
							<Button
								variant="outline"
								size="icon"
								onClick={() => void handleCopy()}
								aria-label="Copy link"
							>
								{copied ? (
									<Check className="h-4 w-4 text-primary" />
								) : (
									<Copy className="h-4 w-4" />
								)}
							</Button>
						</div>
					) : null}

					<DialogFooter className="gap-2 sm:gap-0">
						{url && (
							<Button
								variant="outline"
								className="text-destructive"
								disabled={loading}
								onClick={() => void handleRevoke()}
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
