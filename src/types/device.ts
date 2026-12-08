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

export type DevicePing = {
  ip: string;
  reachable: boolean;
  rttMs: number | null;
  ttl: number | null;
  status: string;
};
