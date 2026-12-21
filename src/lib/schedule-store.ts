import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { searchCourses } from "@/lib/api";
import { Course } from "@/types";

// New Interface for a Tab
export interface ScheduleTab {
  id: string;
  name: string;
  courses: Course[];
}

interface ScheduleState {
  tabs: ScheduleTab[];
  activeTabId: string;

  // Tab Actions
  addTab: (name: string) => string;
  addTabWithCourses: (name: string, courses: Course[]) => string;
  removeTab: (tabId: string) => void;
  renameTab: (tabId: string, newName: string) => void;
  setActiveTab: (tabId: string) => void;
  replaceTabs: (tabs: ScheduleTab[], activeTabId?: string) => void;

  // Course Actions (Apply to the ACTIVE tab)
  addCourse: (course: Course) => void;
  removeCourse: (courseId: number) => void;

  // Selectors
  getActiveCourses: () => Course[];
  isCourseSelected: (courseId: number) => boolean;

  syncActiveTabCourses: () => Promise<void>;
}

export const useScheduleStore = create<ScheduleState>()(
  persist(
    (set, get) => {
      const firstTabId = crypto.randomUUID();
      return {
      // Initial State (Default tab)
      tabs: [{ id: firstTabId, name: "Schedule 1", courses: [] }],
      activeTabId: firstTabId,

      // --- Tab Management ---
      addTab: (name) => {
        const newId = crypto.randomUUID();
        set((state) => ({
          tabs: [...state.tabs, { id: newId, name, courses: [] }],
          activeTabId: newId,
        }));
        return newId;
      },

      addTabWithCourses: (name, courses) => {
        const newId = crypto.randomUUID();
        set((state) => ({
          tabs: [...state.tabs, { id: newId, name, courses }],
          activeTabId: newId,
        }));
        return newId;
      },

      removeTab: (tabId) => {
        const { tabs, activeTabId } = get();
        if (tabs.length <= 1) return; // Prevent deleting the last tab

        const newTabs = tabs.filter((t) => t.id !== tabId);
        // If closing active tab, switch to the first available
        const newActiveId = activeTabId === tabId ? newTabs[0].id : activeTabId;

        set({ tabs: newTabs, activeTabId: newActiveId });
      },

      renameTab: (tabId, newName) => {
        set((state) => ({
          tabs: state.tabs.map((t) =>
            t.id === tabId ? { ...t, name: newName } : t,
          ),
        }));
      },

      setActiveTab: (tabId) => set({ activeTabId: tabId }),

      replaceTabs: (tabs, activeTabId) => {
        if (tabs.length === 0) {
          const id = crypto.randomUUID();
          set({
            tabs: [{ id, name: "Schedule 1", courses: [] }],
            activeTabId: id,
          });
          return;
        }
        set((state) => ({
          tabs,
          activeTabId:
            activeTabId && tabs.some((t) => t.id === activeTabId)
              ? activeTabId
              : tabs.some((t) => t.id === state.activeTabId)
                ? state.activeTabId
                : tabs[0].id,
        }));
      },

      // --- Course Management (Targets Active Tab) ---
      addCourse: (course) => {
        const { tabs, activeTabId } = get();

        const updatedTabs = tabs.map((tab) => {
          if (tab.id !== activeTabId) return tab;

          // Prevent duplicates in this specific tab
          if (tab.courses.find((c) => c.id === course.id)) return tab;

          // Add course
          return { ...tab, courses: [...tab.courses, { ...course }] };
        });

        set({ tabs: updatedTabs });
      },

      removeCourse: (courseId) => {
        const { tabs, activeTabId } = get();
        const updatedTabs = tabs.map((tab) => {
          if (tab.id !== activeTabId) return tab;
          return {
            ...tab,
            courses: tab.courses.filter((c) => c.id !== courseId),
          };
        });
        set({ tabs: updatedTabs });
      },

      // --- Selectors ---
      getActiveCourses: () => {
        const { tabs, activeTabId } = get();
        return tabs.find((t) => t.id === activeTabId)?.courses || [];
      },

      isCourseSelected: (courseId) => {
        const courses = get().getActiveCourses();
        return !!courses.find((c) => c.id === courseId);
      },

      // --- DUCT-TAPE SYNC FUNCTION ---
      syncActiveTabCourses: async () => {
        try {
          const { tabs, activeTabId } = get();
          const tab = tabs.find((t) => t.id === activeTabId);
          if (!tab || !tab.courses?.length) return;

          const termCode = (tab.courses[0] as any).termCode ?? "202702";

          const crns = tab.courses
            .map((c) => String((c as any).crn ?? ""))
            .filter(Boolean);

          if (crns.length === 0) return;

          // Fetch fresh versions (one request per CRN)
          const results = await Promise.allSettled(
            crns.map(async (crn) => {
              const res = await searchCourses({
                termCode,
                crn,
                page: 1,
                limit: 1,
              } as any);

              return res?.data?.[0] ?? null;
            }),
          );

          const fresh = results
            .filter(
              (r): r is PromiseFulfilledResult<any> => r.status === "fulfilled",
            )
            .map((r) => r.value)
            .filter(Boolean);

          const freshByCrn = new Map(fresh.map((c) => [String(c.crn), c]));

          // Apply refresh results to the current store, not a captured tab array,
          // so tabs added by concurrent cloud sync are preserved.
          set((state) => ({
            tabs: state.tabs.map((current) => {
              if (current.id !== activeTabId) return current;
              const mergedCourses = current.courses.map((oldCourse) => {
                const crn = String((oldCourse as any).crn ?? "");
                return freshByCrn.get(crn) ?? oldCourse;
              });
              return { ...current, courses: mergedCourses };
            }),
          }));
        } catch (e) {
          console.error("syncActiveTabCourses failed:", e);
        }
      },
    };
    },
    {
      name: "kplanner-schedule-storage",
      storage: createJSONStorage(() => localStorage),

      // --- MIGRATION LOGIC ---
      version: 2,
      migrate: (persistedState: any, version) => {
        if (version === 0) {
          const oldCourses = persistedState?.selectedCourses || [];
          const id = crypto.randomUUID();
          return {
            tabs: [{ id, name: "Schedule 1", courses: oldCourses }],
            activeTabId: id,
          };
        }
        if (version === 1) {
          const state = persistedState as ScheduleState;
          const oldTabs = state.tabs || [];
          const tabs = oldTabs.map((tab) =>
            tab.id === "default" ? { ...tab, id: crypto.randomUUID() } : tab,
          );
          const defaultIndex = oldTabs.findIndex((t) => t.id === "default");
          const activeTabId =
            state.activeTabId === "default"
              ? tabs[defaultIndex]?.id ?? tabs[0]?.id ?? crypto.randomUUID()
              : state.activeTabId;
          if (tabs.length === 0) {
            const id = crypto.randomUUID();
            return {
              tabs: [{ id, name: "Schedule 1", courses: [] }],
              activeTabId: id,
            };
          }
          return { tabs, activeTabId };
        }
        return persistedState as ScheduleState;
      },
    },
  ),
);
