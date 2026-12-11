import {
  FolderOpenIcon,
  PlusIcon,
  QrCodeIcon,
  ShareNetworkIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useCallback, useEffect, useRef, useState } from "react";

import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { toDataURL } from "qrcode";

import { Button } from "@/components/primitives/Button";
import { cn } from "@/lib/utils";
import type { DeviceCatalogEntry } from "@/types/device";
import type { AddFilesResult, TransferFile, TransferSnapshot } from "@/types/transfer";

const DEFAULT_MINUTES = 5;
const DURATION_OPTIONS = [5, 10, 15] as const;

const ACTION_CLASS =
  "inline-flex items-center gap-1 text-[10px] text-muted-foreground transition-colors duration-[120ms] ease-soft hover:text-foreground disabled:pointer-events-none disabled:opacity-45";

const INACTIVE: TransferSnapshot = {
  active: false,
  url: null,
  expiresAtMs: null,
  minutes: null,
  deviceIp: null,
  deviceLabel: null,
  blockedIp: null,
  inboxDir: null,
  outboxDir: null,
  firewallWarning: null,
  inbox: [],
  outbox: [],
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let index = 0;

  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }

  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function FileList({
  title,
  empty,
  files,
  onOpen,
}: {
  title: string;
  empty: string;
  files: TransferFile[];
  onOpen: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 border border-border-subtle bg-surface p-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-medium text-foreground">{title}</p>
        <button type="button" onClick={onOpen} className={ACTION_CLASS} title="Open this folder">
          <FolderOpenIcon size={10} aria-hidden="true" />
          Open
        </button>
      </div>

      {files.length === 0 ? (
        <p className="text-[10px] leading-4 text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex max-h-40 flex-col overflow-y-auto">
          {files.map((file) => (
            <li
              key={file.name}
              className="flex items-center justify-between gap-2 border-t border-border-subtle py-1 first:border-t-0 first:pt-0 last:pb-0"
            >
              <span className="truncate text-[11px] text-foreground" title={file.name}>
                {file.name}
              </span>
              <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                {formatSize(file.size)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function FileTransferDrawer({
  device,
  closing,
  onClose,
}: {
  device: DeviceCatalogEntry;
  closing: boolean;
  onClose: () => void;
}) {
  const [snapshot, setSnapshot] = useState<TransferSnapshot | null>(null);
  const [duration, setDuration] = useState(DEFAULT_MINUTES);
  const [qr, setQr] = useState<string | null>(null);
  const [busy, setBusy] = useState<"starting" | "stopping" | "adding" | "updating" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const mounted = useRef(true);
  const started = useRef(false);
  const closingRef = useRef(false);
  const active = snapshot?.active === true;
  const sessionUrl = snapshot?.active ? snapshot.url : null;

  const applySnapshot = useCallback((next: TransferSnapshot) => {
    if (next.active) {
      setDuration(next.minutes);
    }

    setSnapshot(next);
    setSyncError(null);
  }, []);

  const startSession = useCallback(
    async (sessionMinutes: number) => {
      if (closingRef.current) {
        return;
      }

      setBusy("starting");
      setError(null);
      setSyncError(null);
      setNotice(null);

      try {
        const next = await invoke<TransferSnapshot>("start_file_transfer", {
          deviceIp: device.ip,
          deviceLabel: device.label,
          minutes: sessionMinutes,
        });

        if (closingRef.current) {
          await invoke("stop_file_transfer").catch(() => {});
          return;
        }

        if (mounted.current) {
          setDuration(sessionMinutes);
          applySnapshot(next);
          setNow(Date.now());
        }
      } catch (startError) {
        if (mounted.current) {
          setSnapshot((current) => (current?.active ? current : INACTIVE));
          setError(message(startError));
        }
      } finally {
        if (mounted.current) {
          setBusy(null);
        }
      }
    },
    [applySnapshot, device.ip, device.label],
  );

  const refresh = useCallback(async () => {
    try {
      const next = await invoke<TransferSnapshot>("transfer_snapshot");

      if (mounted.current) {
        applySnapshot(next);
      }

      return next;
    } catch (refreshError) {
      if (mounted.current) {
        setSnapshot((current) => current ?? INACTIVE);
        setSyncError(message(refreshError));
      }

      return null;
    }
  }, [applySnapshot]);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (started.current) {
      return;
    }

    started.current = true;

    void (async () => {
      setBusy("starting");

      try {
        const existing = await invoke<TransferSnapshot>("transfer_snapshot");

        if (!mounted.current || closingRef.current) {
          return;
        }

        if (existing.active && existing.deviceIp === device.ip) {
          applySnapshot(existing);
          setNow(Date.now());
          return;
        }

        await startSession(DEFAULT_MINUTES);
      } catch (openError) {
        if (mounted.current) {
          setSnapshot(INACTIVE);
          setError(message(openError));
        }
      } finally {
        if (mounted.current) {
          setBusy(null);
        }
      }
    })();
  }, [applySnapshot, device.ip, startSession]);

  useEffect(() => {
    if (!active) {
      return;
    }

    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);

    return () => window.clearInterval(timer);
  }, [active]);

  useEffect(() => {
    if (!active) {
      return;
    }

    const timer = window.setInterval(() => {
      void refresh();
    }, 2500);

    return () => window.clearInterval(timer);
  }, [active, refresh]);

  useEffect(() => {
    if (!sessionUrl) {
      setQr(null);
      return;
    }

    let cancelled = false;
    setQr(null);

    void toDataURL(sessionUrl, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 320,
      color: { dark: "#15181d", light: "#ffffff" },
    })
      .then((dataUrl) => {
        if (!cancelled) {
          setQr(dataUrl);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQr(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [sessionUrl]);

  async function changeDuration(nextMinutes: number) {
    if (busy !== null) {
      return;
    }

    setDuration(nextMinutes);

    if (!snapshot?.active || nextMinutes === snapshot.minutes) {
      return;
    }

    setBusy("updating");
    setError(null);

    try {
      const next = await invoke<TransferSnapshot>("set_file_transfer_minutes", {
        minutes: nextMinutes,
      });

      if (mounted.current) {
        applySnapshot(next);
        setNow(Date.now());
      }
    } catch (durationError) {
      if (mounted.current) {
        setDuration(snapshot.minutes ?? DEFAULT_MINUTES);
        setError(message(durationError));
      }
    } finally {
      if (mounted.current) {
        setBusy(null);
      }
    }
  }

  function startSharing() {
    if (busy !== null) {
      return;
    }

    void startSession(duration);
  }

  async function stopSession() {
    setBusy("stopping");
    setError(null);

    try {
      await invoke("stop_file_transfer");

      if (mounted.current) {
        setSnapshot(INACTIVE);
        setQr(null);
      }
    } catch (stopError) {
      if (mounted.current) {
        setError(message(stopError));
      }
    } finally {
      if (mounted.current) {
        setBusy(null);
      }
    }
  }

  async function chooseFiles() {
    setBusy("adding");
    setError(null);
    setSyncError(null);
    setNotice(null);

    try {
      const picked = await open({
        multiple: true,
        directory: false,
        title: "Choose files to send",
      });
      const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];

      if (paths.length === 0) {
        return;
      }

      const result = await invoke<AddFilesResult>("add_transfer_files", { files: paths });

      if (result.added > 0) {
        setNotice(`${result.added} file${result.added === 1 ? "" : "s"} added.`);
      }

      if (result.failed.length > 0) {
        setError(
          `Could not add ${result.failed.length} file${
            result.failed.length === 1 ? "" : "s"
          }: ${result.failed.join(" ")}`,
        );
      }

      await refresh();
    } catch (addError) {
      setError(message(addError));
    } finally {
      setBusy(null);
    }
  }

  async function openFolder(kind: "inbox" | "outbox" | "root") {
    try {
      await invoke("open_transfer_folder", { kind });
    } catch (folderError) {
      setError(message(folderError));
    }
  }

  function handleClose() {
    if (closingRef.current) {
      return;
    }

    closingRef.current = true;
    void invoke("stop_file_transfer").catch(() => {});
    onClose();
  }

  const remaining =
    snapshot?.active && snapshot.expiresAtMs !== null
      ? Math.max(0, snapshot.expiresAtMs - now)
      : null;

  return (
    <>
      <div
        className={cn(
          "fixed inset-0 z-40 bg-background/60 duration-240",
          closing ? "animate-out fade-out" : "animate-in fade-in",
        )}
        onClick={handleClose}
        aria-hidden
      />

      <aside
        role="dialog"
        aria-modal="true"
        aria-label={`Share files with ${device.label}`}
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex h-screen w-full max-w-[400px] flex-col border-l border-border bg-surface shadow-card duration-240",
          closing
            ? "animate-out fade-out slide-out-to-right"
            : "animate-in fade-in slide-in-from-right",
        )}
      >
        <div className="flex items-start justify-between gap-3 px-4 py-3">
          <div className="flex min-w-0 items-start gap-2">
            <ShareNetworkIcon size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="truncate text-[13px] font-medium text-foreground">
                Share with {device.label}
              </h2>
              <p className="font-mono text-[10px] text-muted-foreground">{device.ip}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close share drawer"
            className="text-muted-foreground transition-colors duration-[120ms] ease-soft hover:text-foreground"
          >
            <XIcon size={14} weight="fill" aria-hidden="true" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 pb-6">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-medium text-muted-foreground">Session length</p>
              {remaining !== null ? (
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {formatClock(remaining)}
                </span>
              ) : null}
            </div>

            <div className="grid grid-cols-3 gap-1">
              {DURATION_OPTIONS.map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  onClick={() => void changeDuration(minutes)}
                  disabled={busy !== null}
                  className={cn(
                    "h-8 text-[11px] font-medium transition-colors duration-[120ms] ease-soft disabled:opacity-45",
                    duration === minutes
                      ? "bg-primary text-primary-foreground"
                      : "bg-surface-muted text-foreground hover:bg-accent",
                  )}
                >
                  {minutes} min
                </button>
              ))}
            </div>

            {snapshot?.active ? (
              <p className="text-[10px] leading-4 text-muted-foreground">
                Changes the time for the current session. The QR code stays the same.
              </p>
            ) : null}
          </div>

          <p className="text-[10px] leading-4 text-muted-foreground">
            Only <span className="font-mono text-foreground">{device.ip}</span> can connect to this
            session.
          </p>

          {snapshot === null ? (
            <div className="border border-border-subtle bg-surface p-3">
              <p className="text-[11px] text-muted-foreground">Starting session...</p>
            </div>
          ) : !snapshot.active ? (
            <div className="flex flex-col gap-3 border border-border-subtle bg-surface p-3">
              <p className="text-[11px] leading-4 text-muted-foreground">
                {busy === "starting" ? "Starting session..." : "This session has ended."}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="primary" onClick={startSharing} disabled={busy !== null}>
                  <QrCodeIcon size={12} aria-hidden="true" />
                  Start sharing
                </Button>
                <button
                  type="button"
                  onClick={() => void openFolder("root")}
                  className={ACTION_CLASS}
                >
                  <FolderOpenIcon size={10} aria-hidden="true" />
                  Transfer folder
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-col items-center gap-2 border border-border-subtle bg-white p-3">
                {qr ? (
                  <img
                    src={qr}
                    alt={`QR code to share files with ${device.label}`}
                    width={200}
                    height={200}
                    className="block size-[200px]"
                  />
                ) : (
                  <span className="size-[200px] bg-surface-muted" aria-hidden="true" />
                )}
                <p className="text-center font-mono text-[10px] leading-4 break-all text-muted-foreground">
                  {snapshot.url}
                </p>
              </div>

              <p className="text-[10px] leading-4 text-muted-foreground">
                Scan with the phone camera.
              </p>

              {snapshot.blockedIp ? (
                <p className="text-[10px] leading-4 text-warning">
                  Blocked a connection from{" "}
                  <span className="font-mono">{snapshot.blockedIp}</span>.
                </p>
              ) : null}

              {snapshot.firewallWarning ? (
                <p
                  className="text-[10px] leading-4 text-warning"
                  title={snapshot.firewallWarning}
                >
                  The firewall rule was not added. If the phone cannot connect, allow WIT-RCS
                  through Windows Firewall.
                </p>
              ) : null}

              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Button
                  variant="quiet"
                  onClick={() => void chooseFiles()}
                  disabled={busy !== null}
                >
                  <PlusIcon size={12} aria-hidden="true" />
                  {busy === "adding" ? "Adding" : "Choose files"}
                </Button>
                <button
                  type="button"
                  onClick={() => void openFolder("outbox")}
                  className={ACTION_CLASS}
                  title="Open the folder sent to the phone"
                >
                  <FolderOpenIcon size={10} aria-hidden="true" />
                  Outbox
                </button>
                <button
                  type="button"
                  onClick={() => void openFolder("inbox")}
                  className={ACTION_CLASS}
                  title="Open the folder received from the phone"
                >
                  <FolderOpenIcon size={10} aria-hidden="true" />
                  Inbox
                </button>
                <button
                  type="button"
                  onClick={() => void openFolder("root")}
                  className={ACTION_CLASS}
                  title="Open the folder where transfers are saved"
                >
                  <FolderOpenIcon size={10} aria-hidden="true" />
                  Transfer folder
                </button>
                <button
                  type="button"
                  onClick={() => void stopSession()}
                  disabled={busy !== null}
                  className={cn(ACTION_CLASS, "hover:text-critical")}
                >
                  <XIcon size={10} aria-hidden="true" />
                  End
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2">
                <FileList
                  title="Received on this PC"
                  empty="No files from the phone yet."
                  files={snapshot.inbox}
                  onOpen={() => void openFolder("inbox")}
                />
                <FileList
                  title="Shared with the phone"
                  empty="Choose files to make them available."
                  files={snapshot.outbox}
                  onOpen={() => void openFolder("outbox")}
                />
              </div>
            </>
          )}

          {(error ?? syncError) ? (
            <p aria-live="polite" className="text-[10px] leading-4 break-words text-critical">
              {error ?? syncError}
            </p>
          ) : null}
          {notice ? (
            <p aria-live="polite" className="text-[10px] leading-4 text-success">
              {notice}
            </p>
          ) : null}
        </div>
      </aside>
    </>
  );
}
