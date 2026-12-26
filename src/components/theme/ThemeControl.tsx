import { useEffect, useRef, useState } from "react";
import { CheckIcon, MoonIcon } from "@phosphor-icons/react";

import { Button } from "@/components/primitives/Button";
import { useTheme } from "@/theme/ThemeProvider";
import { ACCENTS } from "@/theme/theme";
import { cn } from "@/lib/utils";

export function ThemeControl({ placement = "down" }: { placement?: "down" | "up" }) {
  const { accent, setAccent } = useTheme();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) {
      return;
    }

    if (open) {
      if (!panel.open) {
        panel.show();
      }
      panel.focus();
    } else if (panel.open) {
      panel.close();
      return;
    }

    if (!open) {
      return;
    }

    function handlePointerDown(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div className="relative" ref={rootRef}>
      <Button
        ref={triggerRef}
        variant="ghost"
        size="icon"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Theme"
        onClick={() => setOpen((current) => !current)}
      >
        <MoonIcon size={18} aria-hidden="true" />
      </Button>

      <dialog
        ref={panelRef}
        aria-label="Theme"
        tabIndex={-1}
        onCancel={(event) => {
          // Let the effect sync `open` so focus returns to the trigger.
          event.preventDefault();
          setOpen(false);
          triggerRef.current?.focus();
        }}
        className={cn(
          "pop-enter glass absolute z-50 m-0 max-h-[min(70vh,420px)] w-[264px] max-w-none overflow-y-auto rounded-panel p-3 outline-none",
          placement === "up" ? "right-0 bottom-full mb-2" : "top-full right-0 mt-2",
        )}
      >
        <p className="px-1 text-[11px] font-medium text-muted-foreground">Accent</p>
        <div className="mt-2 grid grid-cols-2 gap-1" role="group" aria-label="Accent color">
          {ACCENTS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={accent === item.id}
              onClick={() => setAccent(item.id)}
              className={cn(
                "flex h-10 items-center gap-2.5 rounded-control px-2 text-left text-[12px] font-medium transition-colors duration-[120ms] ease-soft",
                accent === item.id
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-surface-muted hover:text-foreground",
              )}
            >
              <span
                aria-hidden="true"
                className="size-4 shrink-0 rounded-full border border-white/10"
                style={{ backgroundColor: item.swatch.dark }}
              />
              <span className="flex-1">{item.label}</span>
              {accent === item.id ? (
                <CheckIcon size={14} aria-hidden="true" className="text-primary" />
              ) : null}
            </button>
          ))}
        </div>
      </dialog>
    </div>
  );
}
