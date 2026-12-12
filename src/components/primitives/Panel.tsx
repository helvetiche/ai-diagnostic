import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export function Panel({
  className,
  tone = "solid",
  ...props
}: ComponentProps<"section"> & { tone?: "solid" | "glass" }) {
  return (
    <section
      className={cn(
        "rounded-panel",
        tone === "glass" ? "glass-panel" : "border border-border-subtle bg-surface shadow-card",
        className,
      )}
      {...props}
    />
  );
}
