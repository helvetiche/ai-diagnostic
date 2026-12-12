import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AppWindowIcon } from "@phosphor-icons/react";

const iconCache = new Map<string, string | null>();
const pendingIcons = new Map<string, Promise<string | null>>();
const ICON_CACHE_LIMIT = 200;

function rememberIcon(path: string, icon: string | null) {
  iconCache.set(path, icon);

  // Data-URL icons are a few KB each. Keep the cache bounded instead of
  // retaining every executable path the process list has ever shown.
  if (iconCache.size > ICON_CACHE_LIMIT) {
    const oldest = iconCache.keys().next().value;
    if (oldest !== undefined) {
      iconCache.delete(oldest);
    }
  }
}

function loadIcon(path: string): Promise<string | null> {
  const existing = pendingIcons.get(path);
  if (existing) {
    return existing;
  }

  const request = invoke<string | null>("get_process_icon", { path })
    .then((icon) => {
      rememberIcon(path, icon);
      return icon;
    })
    .catch(() => {
      rememberIcon(path, null);
      return null;
    })
    .finally(() => {
      pendingIcons.delete(path);
    });

  pendingIcons.set(path, request);
  return request;
}

function useProcessIcon(path: string | null): string | null {
  const [icon, setIcon] = useState<string | null>(() =>
    path ? (iconCache.get(path) ?? null) : null,
  );

  useEffect(() => {
    if (!path) {
      setIcon(null);
      return;
    }

    const cached = iconCache.get(path);
    if (cached !== undefined) {
      setIcon(cached);
      return;
    }

    let cancelled = false;
    setIcon(null);
    void loadIcon(path).then((value) => {
      if (!cancelled) {
        setIcon(value);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [path]);

  return icon;
}

export function ProcessIcon({ path }: { path: string | null }) {
  const icon = useProcessIcon(path);

  if (icon) {
    return (
      <img
        src={icon}
        alt=""
        draggable={false}
        className="size-4 shrink-0 select-none"
        aria-hidden="true"
      />
    );
  }

  return (
    <span
      aria-hidden="true"
      className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
    >
      <AppWindowIcon size={13} />
    </span>
  );
}
