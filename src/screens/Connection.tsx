import { useEffect } from "react";

import { DeviceCatalogSection } from "@/components/DeviceCatalogSection";
import { Screen } from "@/components/layout/Screen";

export function Connection() {
  useEffect(() => {
    document.title = "WIT-RCS - Connection";
  }, []);

  return (
    <Screen>
      <h1 className="sr-only">Connection</h1>
      <DeviceCatalogSection />
    </Screen>
  );
}
