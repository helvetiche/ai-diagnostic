import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";

import { AskAiDrawer } from "./components/AskAiDrawer";
import { AiSettingsDrawer } from "./components/AiSettingsDrawer";
import { PreparingDiagnostic } from "./components/PreparingDiagnostic";
import { Sidebar } from "./components/layout/Sidebar";
import { usePreload } from "./hooks/usePreload";
import { useSamplerStreaming } from "./hooks/useSamplerStreaming";
import type { ScreenId } from "./lib/navigation";

const Configure = lazy(() =>
  import("./screens/Configure").then((module) => ({ default: module.Configure })),
);
const Connection = lazy(() =>
  import("./screens/Connection").then((module) => ({ default: module.Connection })),
);
const Logs = lazy(() => import("./screens/Logs").then((module) => ({ default: module.Logs })));
const Power = lazy(() => import("./screens/Power").then((module) => ({ default: module.Power })));
const Processes = lazy(() =>
  import("./screens/Processes").then((module) => ({ default: module.Processes })),
);
const ResourceGraph = lazy(() =>
  import("./screens/ResourceGraph").then((module) => ({ default: module.ResourceGraph })),
);
const Services = lazy(() =>
  import("./screens/Services").then((module) => ({ default: module.Services })),
);

const LOG_VIEWS: Partial<Record<ScreenId, "reliability" | "events" | "devices">> = {
  reliability: "reliability",
  events: "events",
  devices: "devices",
};

function ScreenContent({ screen }: { screen: ScreenId }) {
  const logView = LOG_VIEWS[screen];
  if (logView) {
    return <Logs view={logView} />;
  }
  if (screen === "overview") {
    return <ResourceGraph />;
  }
  if (screen === "power") {
    return <Power />;
  }
  if (screen === "processes") {
    return <Processes />;
  }
  if (screen === "services") {
    return <Services />;
  }
  if (screen === "connection") {
    return <Connection />;
  }
  return <Configure />;
}

function App() {
  const { ready, tasks, progress } = usePreload();
  const [screen, setScreen] = useState<ScreenId>("overview");
  const [askAiOpen, setAskAiOpen] = useState(false);
  const [askAiSession, setAskAiSession] = useState(0);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const scrollerRef = useRef<HTMLDivElement>(null);
  useSamplerStreaming();

  useEffect(() => {
    scrollerRef.current?.scrollTo(0, 0);
  }, [screen]);

  function handleSelect(next: ScreenId) {
    setScreen(next);
    setAskAiOpen(false);
    setAiSettingsOpen(false);
  }

  function handleAskAi() {
    if (!askAiOpen) {
      setAskAiSession((value) => value + 1);
    }
    setAskAiOpen((value) => !value);
  }

  const closeAskAi = useCallback(() => setAskAiOpen(false), []);
  const openAiSettings = useCallback(() => setAiSettingsOpen(true), []);

  if (!ready) {
    return <PreparingDiagnostic tasks={tasks} progress={progress} />;
  }

  return (
    <>
      <div className="app-canvas flex h-full overflow-hidden">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-50 focus:rounded-control focus:bg-surface focus:px-3 focus:py-2 focus:text-[12px] focus:font-medium focus:text-foreground focus:shadow-soft"
        >
          Skip to content
        </a>

        <Sidebar
          active={screen}
          onSelect={handleSelect}
          onAskAi={handleAskAi}
          askAiOpen={askAiOpen}
        />

        <div ref={scrollerRef} className="min-w-0 flex-1 overflow-y-auto overscroll-y-none">
          <main id="main" className="min-h-full">
            <div key={screen} className="screen-enter">
              <Suspense fallback={null}>
                <ScreenContent screen={screen} />
              </Suspense>
            </div>
          </main>
        </div>
      </div>

      {askAiSession > 0 ? (
        <AskAiDrawer
          open={askAiOpen}
          screen={screen}
          onClose={closeAskAi}
          onOpenSettings={openAiSettings}
          keyboardActive={!aiSettingsOpen}
        />
      ) : null}

      <AiSettingsDrawer open={aiSettingsOpen} onClose={() => setAiSettingsOpen(false)} />
    </>
  );
}

export default App;
