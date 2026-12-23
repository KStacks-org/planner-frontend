import { DesktopSchedule } from "./DesktopSchedule";
import { MobileSchedule } from "./MobileSchedule";
import { TimeGridSchedule } from "./TimeGridSchedule";
import { useUiStore } from "@/lib/ui-store";

export function ScheduleCalendar() {
	const scheduleView = useUiStore((s) => s.scheduleView);

	return (
		<div className="w-full h-full">
			{/* Desktop View (Grid) - Visible on md and up */}
			<div className="hidden md:block h-full">
				{scheduleView === "calendar" ? (
					<TimeGridSchedule />
				) : (
					<DesktopSchedule />
				)}
			</div>

			{/* Mobile View (Agenda/List) - Visible on sm and down */}
			<div className="block md:hidden h-full overflow-y-auto">
				<MobileSchedule />
			</div>
		</div>
	);
}
