export type DeviceCategory = "printer" | "phone" | "camera" | "access-point" | "other";

export type DeviceCatalogEntry = {
  ip: string;
  label: string;
  category: DeviceCategory;
  model: string | null;
  location: string | null;
  serial: string | null;
  note: string | null;
  previousIp: string | null;
};

export type DeviceEntryStatus = "new" | "changed" | "unchanged";

export type ParsedDeviceLine = {
  line: number;
  ip: string;
  rawLabel: string;
  entry: DeviceCatalogEntry;
  status: DeviceEntryStatus;
};

export type DeviceLineIssue = {
  line: number;
  text: string;
  reason: string;
};

export type DeviceListParse = {
  title: string | null;
  entries: ParsedDeviceLine[];
  issues: DeviceLineIssue[];
  lines: number;
};

export type SystemPrinter = {
  name: string;
  port: string;
  ip: string;
  adapterIp: string | null;
  adapterName: string | null;
  adapterDhcp: boolean | null;
};

export type SharedPrinter = {
  name: string;
  server: string;
  port: string | null;
  ip: string | null;
  driver: string | null;
  status: string | null;
  adapterIp: string | null;
  adapterName: string | null;
  adapterDhcp: boolean | null;
};

export type PrinterScan = {
  tcpIp: SystemPrinter[];
  shared: SharedPrinter[];
};

export type PrinterInstall = {
  printer: string;
  port: string;
  driver: string;
  createdPort: boolean;
  alreadyInstalled: boolean;
};

export type DevicePing = {
  ip: string;
  reachable: boolean;
  sent: number;
  received: number;
  lossPct: number;
  rttMs: number | null;
  minRttMs: number | null;
  maxRttMs: number | null;
  jitterMs: number | null;
  ttl: number | null;
  status: string;
};
