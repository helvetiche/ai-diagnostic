import { useEffect } from "react";

import { DeviceCatalogSection } from "@/components/DeviceCatalogSection";
import { PageHeader, Screen } from "@/components/layout/Screen";

export function Connection() {
  useEffect(() => {
    document.title = "Windog - Connection";
  }, []);

  return (
    <Screen>
      <PageHeader title="Connection" />
      <DeviceCatalogSection />
    </Screen>
  );
}
