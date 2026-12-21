import { Cloud, GitMerge } from "lucide-react";
import { useCloudStore } from "@/lib/cloud-sync";
import { resolveSyncPrompt } from "@/lib/cloud-sync";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

export function SyncPromptDialog() {
	const prompt = useCloudStore((s) => s.prompt);
	const status = useCloudStore((s) => s.status);

	if (!prompt) return null;

	return (
		<Dialog open>
			<DialogContent
				onEscapeKeyDown={(e) => e.preventDefault()}
				onPointerDownOutside={(e) => e.preventDefault()}
				onOpenAutoFocus={(e) => e.preventDefault()}
			>
				<DialogHeader>
					<DialogTitle>Schedules on this device</DialogTitle>
					<DialogDescription>
						This device has {prompt.localOnlyCount} schedule
						{prompt.localOnlyCount === 1 ? "" : "s"} not in your account,
						and your account has {prompt.cloudCount} schedule
						{prompt.cloudCount === 1 ? "" : "s"}. Choose what to keep.
					</DialogDescription>
				</DialogHeader>
				<DialogFooter className="gap-2 sm:gap-0">
					<Button
						variant="outline"
						className="gap-2"
						disabled={status === "syncing"}
						onClick={() => void resolveSyncPrompt("cloud")}
					>
						<Cloud className="h-4 w-4" />
						Use cloud schedules
					</Button>
					<Button
						className="gap-2"
						disabled={status === "syncing"}
						onClick={() => void resolveSyncPrompt("merge")}
					>
						<GitMerge className="h-4 w-4" />
						Merge schedules
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
