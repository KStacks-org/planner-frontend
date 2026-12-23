import { create } from "zustand";
import { persist } from "zustand/middleware";

export type AppView = "planner" | "generate";
export type ScheduleView = "cards" | "calendar";

interface UiState {
  view: AppView;
  setView: (v: AppView) => void;
  scheduleView: ScheduleView;
  setScheduleView: (v: ScheduleView) => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      view: "planner",
      setView: (v) => set({ view: v }),
      scheduleView: "cards",
      setScheduleView: (v) => set({ scheduleView: v }),
    }),
    {
      name: "kplanner-ui-state",
    },
  ),
);
