const PROTECTED_PROCESS_NAMES = new Set([
  "system",
  "idle",
  "registry",
  "memory compression",
  "csrss.exe",
  "dwm.exe",
  "wininit.exe",
  "winlogon.exe",
  "services.exe",
  "lsass.exe",
  "smss.exe",
  "svchost.exe",
  "securityhealthservice.exe",
  "msmpeng.exe",
  "nissrv.exe",
  "mpdefendercoreservice.exe",
  "loupe-ai.exe",
  "loupe ai.exe",
]);

export function isProtectedProcess(name: string | null | undefined): boolean {
  return name ? PROTECTED_PROCESS_NAMES.has(name.toLowerCase()) : false;
}
