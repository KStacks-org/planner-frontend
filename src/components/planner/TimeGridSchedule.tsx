import { useState } from "react";
import { DAYS_HEADER } from "@/lib/schedule-utils";
import { cn } from "@/lib/utils";
import { Calendar as CalendarIcon, Moon, Sparkles } from "lucide-react";
import { getCourseHue } from "@/lib/get-course-hue";
import { useUiStore } from "@/lib/ui-store";
import { Button } from "@/components/ui/button";
import { EventDetailDialog } from "./EventDetailDialog";
import {
  useScheduleData,
  formatMinutesToTime,
  getDayTimeRange,
  type ScheduleEventData,
} from "@/lib/use-schedule-data";
import type { Course, Schedule } from "@/types";

const PX_PER_HOUR = 96;
/** Ramadan classes are shorter, so they need a taller scale to fit four lines. */
const RAMADAN_PX_PER_HOUR = 112;
/** Narrowest an on-screen lane may get before the grid scrolls sideways. */
const MIN_LANE_REM = 6;
const GUTTER_REM = 3.5;

interface PositionedEvent extends ScheduleEventData {
  lane: number;
  laneCount: number;
}

/** Events without a parsable time range (e.g. TBA) can't be placed on the grid. */
function isTimed(event: ScheduleEventData) {
  return event.endVal > event.startVal;
}

/**
 * Put overlapping events side by side. Events that overlap, directly or through
 * a chain, form a group whose members share the same number of lanes.
 * Expects events sorted by start time.
 */
function assignLanes(events: ScheduleEventData[]) {
  const positioned: PositionedEvent[] = [];
  let group: PositionedEvent[] = [];
  let laneEnds: number[] = [];

  const closeGroup = () => {
    group.forEach((e) => (e.laneCount = laneEnds.length));
    group = [];
    laneEnds = [];
  };

  events.forEach((event) => {
    if (laneEnds.every((end) => end <= event.startVal)) closeGroup();

    let lane = laneEnds.findIndex((end) => end <= event.startVal);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = event.endVal;

    const item = { ...event, lane, laneCount: 1 };
    group.push(item);
    positioned.push(item);
  });
  closeGroup();

  return positioned;
}

interface TimeGridScheduleProps {
  /** Grow to fit all content instead of scrolling (used for image export). */
  expanded?: boolean;
}

export function TimeGridSchedule({ expanded = false }: TimeGridScheduleProps) {
  const setView = useUiStore((s) => s.setView);
  const { selectedCourses, scheduleByDay, isRamadanMode } = useScheduleData(5);

  const [selectedEvent, setSelectedEvent] = useState<{
    course: Course;
    schedule: Schedule;
  } | null>(null);

  const days = scheduleByDay.map((dayEvents) => {
    const events = assignLanes(dayEvents.filter(isTimed));
    return {
      events,
      untimed: dayEvents.filter((e) => !isTimed(e)),
      laneCount: Math.max(1, ...events.map((e) => e.laneCount)),
    };
  });
  const timedEvents = days.flatMap((d) => d.events);
  const hasUntimed = days.some((d) => d.untimed.length > 0);

  if (timedEvents.length === 0 && !hasUntimed) {
    const noCourses = selectedCourses.length === 0;

    return (
      <div
        className={cn(
          "h-full w-full border border-dashed border-muted-foreground/25 bg-muted/10 flex flex-col items-center justify-center text-center p-8",
          expanded && "h-auto flex-1",
        )}
      >
        <div className="bg-background p-4 mb-4 shadow-sm border border-border">
          <CalendarIcon className="h-8 w-8 text-muted-foreground/50" />
        </div>
        <p className="font-semibold text-lg text-foreground">
          {noCourses ? "Your schedule is empty" : "No classes Sunday to Thursday"}
        </p>
        <p className="text-sm text-muted-foreground mt-2 max-w-sm">
          {noCourses
            ? "Add courses one-by-one, or let the generator build one for you."
            : "Your selected courses have no meeting days in this range."}
        </p>
        {noCourses && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setView("generate")}
            className="mt-5 gap-2 text-primary border-primary/40 hover:bg-primary/10 hover:text-primary"
          >
            <Sparkles className="h-4 w-4" />
            Auto-generate schedules
          </Button>
        )}
      </div>
    );
  }

  // Whole-hour bounds around the earliest start and latest end of the week.
  const rangeStart = timedEvents.length
    ? Math.floor(Math.min(...timedEvents.map((e) => e.startVal)) / 60) * 60
    : 0;
  const rangeEnd = timedEvents.length
    ? Math.ceil(Math.max(...timedEvents.map((e) => e.endVal)) / 60) * 60
    : 0;
  const hours = Array.from(
    { length: (rangeEnd - rangeStart) / 60 },
    (_, i) => rangeStart + i * 60,
  );

  const pxPerHour = isRamadanMode ? RAMADAN_PX_PER_HOUR : PX_PER_HOUR;
  const toPx = (mins: number) => (mins / 60) * pxPerHour;

  // Days with conflicts get proportionally more room, on screen and in exports.
  const gridStyle = {
    gridTemplateColumns: `${GUTTER_REM}rem ${days
      .map((d) => {
        const min = expanded ? 0 : d.laneCount * MIN_LANE_REM;
        return `minmax(${min}rem, ${d.laneCount}fr)`;
      })
      .join(" ")}`,
  };
  const totalLanes = days.reduce((sum, d) => sum + d.laneCount, 0);

  const renderEvent = (
    event: ScheduleEventData,
    className: string,
    style?: React.CSSProperties,
  ) => {
    const hue = getCourseHue(
      event.course.courseCode,
      event.course.courseNumber,
    );
    const code = `${event.course.courseCode} ${event.course.courseNumber}`;
    const room = event.schedule.room || "TBA";

    return (
      <button
        type="button"
        key={`${event.course.crn}-${event.startVal}-${event.schedule.days}-${room}`}
        onClick={() => setSelectedEvent(event)}
        title={`${code} (${event.course.section}) ${event.course.title}\n${event.schedule.time}\n${room}`}
        style={{ ...style, "--course-hue": hue } as React.CSSProperties}
        // The padding insets the card without moving its time position.
        className={cn("group p-0.5 text-left cursor-pointer", className)}
      >
        {/* Opaque base so grid lines don't show through the tinted card. */}
        <span className="block h-full w-full bg-background">
          <span
            className={cn(
              "flex flex-col h-full w-full min-w-0 overflow-hidden px-2 py-1 border shadow-sm transition-colors leading-3",
              "bg-[hsla(var(--course-hue),85%,60%,0.12)] group-hover:bg-[hsla(var(--course-hue),85%,60%,0.18)]",
              "border-[hsla(var(--course-hue),70%,45%,0.3)] dark:border-[hsla(var(--course-hue),70%,60%,0.3)]",
              "text-[hsl(var(--course-hue),80%,35%)] dark:text-[hsl(var(--course-hue),85%,80%)]",
            )}
          >
            <span className="flex justify-between gap-1 min-w-0">
              <span className="font-bold text-[11px] truncate">{code}</span>
              <span className="font-bold text-[10px] shrink-0">
                {event.course.section}
              </span>
            </span>
            <span className="text-[10px] opacity-80 truncate" dir="auto">
              {event.course.title}
            </span>
            <span className="text-[10px] font-semibold opacity-90 truncate">
              {event.schedule.time}
            </span>
            <span className="text-[10px] opacity-80 truncate" dir="auto">
              {room}
            </span>
          </span>
        </span>
      </button>
    );
  };

  return (
    <>
      <div
        className={cn(
          "h-full w-full bg-background border border-border shadow-sm overflow-auto",
          expanded && "h-auto flex-1 overflow-visible",
        )}
      >
        <div
          style={
            expanded
              ? undefined
              : { minWidth: `${GUTTER_REM + totalLanes * MIN_LANE_REM}rem` }
          }
        >
          {/* HEADER ROW */}
          <div
            className={cn(
              "sticky top-0 z-10 bg-background border-b border-border",
              expanded && "static",
            )}
          >
            <div className="grid bg-muted/20 min-h-16" style={gridStyle}>
              <div className="border-r border-border flex items-center justify-center">
                {isRamadanMode && (
                  <Moon className="h-5 w-5 text-amber-500 fill-amber-500/20" />
                )}
              </div>
              {DAYS_HEADER.slice(0, 5).map((day, dayIndex) => (
                <div
                  key={day}
                  className="flex flex-col items-center justify-center px-2 py-3 min-w-0 border-r border-border last:border-r-0"
                >
                  <span className="font-bold text-sm text-foreground uppercase tracking-wider leading-none">
                    {day}
                  </span>
                  {days[dayIndex].events.length > 0 && (
                    <span className="text-[10px] text-muted-foreground font-medium mt-1.5 text-center">
                      {getDayTimeRange(days[dayIndex].events)}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* UNTIMED ROW */}
          {hasUntimed && (
            <div
              className="grid border-b border-border bg-muted/10"
              style={gridStyle}
            >
              <div className="border-r border-border flex items-center justify-center text-[10px] font-medium text-muted-foreground">
                TBA
              </div>
              {days.map((d, i) => (
                <div
                  key={i}
                  className="flex flex-col gap-1 p-1.5 min-w-0 border-r border-border last:border-r-0"
                >
                  {d.untimed.map((event) => renderEvent(event, "w-full"))}
                </div>
              ))}
            </div>
          )}

          {/* Gap above the first hour. A separate row, so event offsets stay
              relative to the top of the time grid. */}
          <div
            aria-hidden
            className="grid h-3 bg-muted/5"
            style={gridStyle}
          >
            <div className="border-r border-b border-border/60 border-r-border bg-background/50" />
            {days.map((_, i) => (
              <div
                key={i}
                className="border-r border-b border-border/60 border-r-border last:border-r-0"
              />
            ))}
          </div>

          {/* TIME GRID */}
          <div className="grid bg-muted/5" style={gridStyle}>
            <div className="border-r border-border bg-background/50">
              {hours.map((hour) => (
                <div
                  key={hour}
                  style={{ height: pxPerHour }}
                  className="border-b border-border/60 px-2 pt-1.5 text-right text-[10px] font-medium text-muted-foreground whitespace-nowrap"
                >
                  {formatMinutesToTime(hour).replace(":00", "")}
                </div>
              ))}
            </div>

            {days.map((d, i) => (
              <div
                key={i}
                className="relative min-w-0 border-r border-border last:border-r-0"
              >
                {hours.map((hour) => (
                  <div
                    key={hour}
                    style={{ height: pxPerHour }}
                    className="border-b border-border/60"
                  />
                ))}
                {/* Insets lanes from the column edges. */}
                <div className="absolute inset-y-0 inset-x-1">
                  {d.events.map((event) =>
                    renderEvent(event, "absolute hover:z-[5]", {
                      top: toPx(event.startVal - rangeStart),
                      height: toPx(event.endVal - event.startVal),
                      left: `${(event.lane / event.laneCount) * 100}%`,
                      width: `${100 / event.laneCount}%`,
                    }),
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <EventDetailDialog
        event={selectedEvent}
        onClose={() => setSelectedEvent(null)}
      />
    </>
  );
}
