import { useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Calendar as CalendarIcon, Loader2, Plus } from "lucide-react";
import { API_URL, startLogin, useAuth } from "@/lib/auth";
import { useScheduleStore } from "@/lib/schedule-store";
import { DAY_MAP, DAYS_HEADER, parseTimeRange } from "@/lib/schedule-utils";
import { getCourseHue } from "@/lib/get-course-hue";
import type { Course } from "@/types";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

interface SharedSchedule {
	name: string;
	payload: { courses?: Course[] };
	updatedAt: string;
}

export const Route = createFileRoute("/s/$token")({
	component: SharedSchedulePage,
});

function SharedSchedulePage() {
	const { token } = Route.useParams();
	const navigate = useNavigate();
	const { data: user } = useAuth();
	const addTabWithCourses = useScheduleStore((s) => s.addTabWithCourses);
	const [doc, setDoc] = useState<SharedSchedule | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notFound, setNotFound] = useState(false);

	useEffect(() => {
		let cancelled = false;
		setDoc(null);
		setError(null);
		setNotFound(false);
		if (!API_URL) {
			setError("This build is missing VITE_API_URL.");
			return;
		}
		fetch(`${API_URL}/schedules/api/public/schedules/${encodeURIComponent(token)}`)
			.then(async (res) => {
				if (res.status === 404) {
					if (!cancelled) setNotFound(true);
					return;
				}
				if (!res.ok) throw new Error(`Request failed with ${res.status}`);
				const data = (await res.json()) as SharedSchedule;
				if (!cancelled) setDoc(data);
			})
			.catch((e) => {
				if (!cancelled) setError(e instanceof Error ? e.message : "Could not load schedule");
			});
		return () => {
			cancelled = true;
		};
	}, [token]);

	const courses = doc?.payload?.courses ?? [];

	const handleAdd = () => {
		if (!doc) return;
		addTabWithCourses(`${doc.name} (shared)`, courses);
		toast.success("Added to your schedules");
		void navigate({ to: "/" });
	};

	return (
		<div className="min-h-screen bg-background text-foreground flex flex-col">
			<header className="bg-background border-b border-border h-14 px-4 md:px-6 flex justify-between items-center sticky top-0 z-50">
				<button
					className="flex items-center gap-2"
					onClick={() => void navigate({ to: "/" })}
				>
					<img
						src="/planner-light.svg"
						alt=""
						className="block dark:hidden h-6 w-auto"
					/>
					<img
						src="/planner-dark.svg"
						alt=""
						className="hidden dark:block h-6 w-auto"
					/>
					<span className="font-bold text-lg tracking-tight">Shared schedule</span>
				</button>
				<div className="flex items-center gap-2">
					{!user && (
						<Button variant="ghost" size="sm" onClick={() => startLogin()}>
							Sign in
						</Button>
					)}
					<Button size="sm" className="gap-1.5" onClick={handleAdd} disabled={!doc}>
						<Plus className="h-4 w-4" />
						Add to my schedules
					</Button>
				</div>
			</header>

			<main className="flex-1 w-full max-w-6xl mx-auto p-3 md:p-6 flex flex-col gap-4">
				{notFound ? (
					<div className="flex flex-col items-center justify-center py-24 text-center">
						<CalendarIcon className="h-10 w-10 text-muted-foreground/50 mb-4" />
						<h1 className="text-2xl font-bold">This schedule was not found</h1>
						<p className="text-muted-foreground mt-2">
							The link may have been revoked by its owner.
						</p>
					</div>
				) : error ? (
					<div className="flex flex-col items-center justify-center py-24 text-center">
						<h1 className="text-xl font-bold">Could not load the schedule</h1>
						<p className="text-muted-foreground mt-2">{error}</p>
					</div>
				) : !doc ? (
					<div className="flex items-center justify-center py-24 gap-2 text-muted-foreground">
						<Loader2 className="h-5 w-5 animate-spin" />
						Loading schedule...
					</div>
				) : (
					<>
						<div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
							<h1 className="text-2xl md:text-3xl font-bold tracking-tight">
								{doc.name}
							</h1>
							<span className="text-sm text-muted-foreground">
								{courses.length} course{courses.length === 1 ? "" : "s"}
							</span>
						</div>
						<SharedCalendar courses={courses} />
						<p className="text-xs text-muted-foreground px-1">
							Read-only view. Sign in to the planner to add this schedule to your
							account.
						</p>
					</>
				)}
			</main>
		</div>
	);
}

interface PlacedEvent {
	course: Course;
	days: string;
	time: string;
	room: string;
	instructor: string;
	start: number;
	end: number;
}

function SharedCalendar({ courses }: { courses: Course[] }) {
	const byDay: PlacedEvent[][] = DAYS_HEADER.map(() => []);

	courses.forEach((course) => {
		(course.schedules ?? []).forEach((schedule) => {
			const parsed = parseTimeRange(schedule.time);
			if (!parsed) return;
			const dayChars = schedule.days.split("");
			dayChars.forEach((ch) => {
				const index = DAY_MAP[ch];
				if (index === undefined) return;
				byDay[index].push({
					course,
					days: schedule.days,
					time: schedule.time,
					room: schedule.room,
					instructor: schedule.instructor,
					start: parsed.start,
					end: parsed.end,
				});
			});
		});
	});

	byDay.forEach((events) => events.sort((a, b) => a.start - b.start));

	if (courses.length === 0) {
		return (
			<div className="border border-dashed border-border py-16 text-center text-muted-foreground">
				This schedule has no courses.
			</div>
		);
	}

	return (
		<div className="border border-border bg-background shadow-sm overflow-x-auto">
			<div className="grid grid-cols-7 min-w-[820px] divide-x divide-border">
				{DAYS_HEADER.map((day, index) => (
					<div key={day} className="flex flex-col">
						<div className="py-2 text-center text-xs font-bold uppercase tracking-wider bg-muted/30 border-b border-border">
							{day}
						</div>
						<div className="flex flex-col gap-2 p-2 flex-1 min-h-40">
							{byDay[index].length === 0 && (
								<span className="text-xs text-muted-foreground/50 text-center py-6">
									-
								</span>
							)}
							{byDay[index].map((event, i) => {
								const hue = getCourseHue(
									event.course.courseCode,
									event.course.courseNumber,
								);
								return (
									<div
										key={`${event.course.id}-${i}`}
										className="border border-border bg-card p-2 text-xs leading-snug"
										style={{ borderLeft: `3px solid hsl(${hue} 70% 45%)` }}
									>
										<div className="font-semibold text-foreground">
											{event.course.courseCode} {event.course.courseNumber}
										</div>
										<div className="text-muted-foreground line-clamp-2">
											{event.course.title}
										</div>
										<div className="mt-1 font-medium text-foreground">
											{event.time}
										</div>
										{event.room && event.room !== "TBA" && (
											<div className="text-muted-foreground">{event.room}</div>
										)}
										{event.instructor && event.instructor !== "TBA" && (
											<div className="text-muted-foreground truncate">
												{event.instructor}
											</div>
										)}
									</div>
								);
							})}
						</div>
					</div>
				))}
			</div>
		</div>
	);
}
