export type ShellKind = "powershell" | "cmd";

export type ShellRisk = "low" | "medium" | "high";

export type ShellReview = {
  allowed: boolean;
  risk: ShellRisk;
  reason: string | null;
  warnings: string[];
};

export type ShellRunResult = {
  shell: ShellKind;
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  truncated: boolean;
};
