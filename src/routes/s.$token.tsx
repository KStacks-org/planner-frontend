import { useMemo } from "react";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { UserMenu } from "@/components/auth/UserMenu";
import { Button } from "@/components/ui/button";
import { fetchSharedSchedule } from "@/lib/cloud-sync";
import { useScheduleStore } from "@/lib/schedule-store";
import { useUiStore } from "@/lib/ui-store";
import { DAY_MAP, DAYS_HEADER, parseTimeRange } from "@/lib/schedule-utils";
import { getCourseHue } from "@/lib/get-course-hue";
import { Calendar as CalendarIcon, Loader2, Plus } from "lucide-react";
import type { Course, Schedule } from "@/types";
import { toast } from "sonner";

export const Route = createFileRoute("/s/$token")({
  component: SharedSchedulePage,
});

function SharedSchedulePage() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const addTabWithCourses = useScheduleStore((s) => s.addTabWithCourses);
  const setView = useUiStore((s) => s.setView);

  const {
    data: doc,
    error,
    isLoading,
  } = useQuery({
    queryKey: ["shared-schedule", token],
    queryFn: () => fetchSharedSchedule(token),
    retry: false,
  });

  const courses = doc?.payload?.courses ?? [];

  const handleAdd = () => {
    if (!doc) return;
    const name = `${doc.name} (shared)`;
    addTabWithCourses(name, courses);
    toast.success(`Added "${name}" to your schedules`);
    setView("planner");
    navigate({ to: "/" });
  };

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground font-sans">
      <header className="bg-background border-b border-border h-14 px-3 md:px-6 flex justify-between items-center sticky top-0 z-50 shrink-0">
        {/* Logo */}
        <Link to="/" className="flex items-center gap-2.5 select-none">
          <img
            src="/planner-light.svg"
            alt=""
            aria-hidden="true"
            className="block dark:hidden h-6 md:h-7 w-auto"
          />
          <img
            src="/planner-dark.svg"
            alt=""
            aria-hidden="true"
            className="hidden dark:block h-6 md:h-7 w-auto"
          />
          <div className="font-bold text-lg md:text-xl tracking-tight text-foreground">
            Shared schedule
          </div>
        </Link>

        <nav className="flex items-center gap-2">
          <UserMenu />
          <Button className="h-9 gap-2" onClick={handleAdd} disabled={!doc}>
            <Plus className="h-4 w-4" />
            <span className="hidden sm:inline">Add to my schedules</span>
            <span className="sm:hidden">Add</span>
          </Button>
        </nav>
      </header>

      <main className="flex-1 w-full max-w-6xl mx-auto p-3 md:p-6 flex flex-col gap-4">
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 py-24 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" />
            Loading schedule…
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center py-24 text-center">
            <h1 className="text-xl font-bold">Could not load the schedule</h1>
            <p className="text-muted-foreground mt-2">{error.message}</p>
          </div>
        ) : !doc ? (
          <div className="flex flex-col items-center justify-center py-24 text-center">
            <CalendarIcon className="h-10 w-10 text-muted-foreground/50 mb-4" />
            <h1 className="text-2xl font-bold">This schedule was not found</h1>
            <p className="text-muted-foreground mt-2">
              The link may have been revoked by its owner.
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
              <h1 className="text-2xl md:text-3xl font-bold tracking-tight">
                {doc.name}
              </h1>
              <span className="text-sm text-muted-foreground">
                {courses.length} {courses.length === 1 ? "course" : "courses"}
              </span>
            </div>
            <SharedCalendar courses={courses} />
            <p className="text-xs text-muted-foreground px-1">
              Read-only view. Add it to your schedules to edit a copy.
            </p>
          </>
        )}
      </main>
    </div>
  );
}

interface SharedEvent {
  course: Course;
  schedule: Schedule;
  start: number;
}

// Read-only week view. The planner calendars read from the schedule store,
// so the shared page renders its own simple column layout.
function SharedCalendar({ courses }: { courses: Course[] }) {
  const eventsByDay = useMemo(() => {
    const byDay: SharedEvent[][] = DAYS_HEADER.map(() => []);

    courses.forEach((course) => {
      course.schedules?.forEach((schedule) => {
        const range = parseTimeRange(schedule.time);
        if (!range) return;

        schedule.days.split("").forEach((day) => {
          const dayIndex = DAY_MAP[day];
          if (dayIndex === undefined) return;
          byDay[dayIndex].push({ course, schedule, start: range.start });
        });
      });
    });

    return byDay.map((events) => events.sort((a, b) => a.start - b.start));
  }, [courses]);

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
        {DAYS_HEADER.map((day, dayIndex) => (
          <div key={day} className="flex flex-col">
            <div className="py-2 text-center text-xs font-bold uppercase tracking-wider bg-muted/30 border-b border-border">
              {day}
            </div>
            <div className="flex flex-col gap-2 p-2 flex-1 min-h-40">
              {eventsByDay[dayIndex].length === 0 && (
                <span className="text-xs text-muted-foreground/50 text-center py-6">
                  -
                </span>
              )}
              {eventsByDay[dayIndex].map(({ course, schedule }, i) => {
                const hue = getCourseHue(
                  course.courseCode,
                  course.courseNumber,
                );

                return (
                  <div
                    key={`${course.id}-${i}`}
                    className="border border-border bg-card p-2 text-xs leading-snug"
                    style={{ borderLeft: `3px solid hsl(${hue} 70% 45%)` }}
                  >
                    <div className="font-semibold text-foreground">
                      {course.courseCode} {course.courseNumber}
                    </div>
                    <div className="text-muted-foreground line-clamp-2">
                      {course.title}
                    </div>
                    <div className="mt-1 font-medium text-foreground">
                      {schedule.time}
                    </div>
                    {schedule.room && schedule.room !== "TBA" && (
                      <div className="text-muted-foreground">
                        {schedule.room}
                      </div>
                    )}
                    {schedule.instructor && schedule.instructor !== "TBA" && (
                      <div className="text-muted-foreground truncate">
                        {schedule.instructor}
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
