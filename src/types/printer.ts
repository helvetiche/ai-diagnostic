export type PrinterSupplyReading = {
  color: string | null;
  label: string | null;
  name: string | null;
  partNumber: string | null;
  percent: number | null;
  level: number | null;
  maxCapacity: number | null;
  unit: string | null;
  source: "snmp" | "web" | string;
};

export type PrinterInputTray = {
  name: string | null;
  kind: string | null;
  mediaWidthMm: number | null;
  mediaLengthMm: number | null;
  maxCapacity: number | null;
  capacityUnit: string | null;
  currentLevel: number | null;
  mediaType: string | null;
  mediaColor: string | null;
};

export type PrinterOutputTray = {
  name: string | null;
  maxCapacity: number | null;
  capacityUnit: string | null;
  remainingCapacity: number | null;
};

export type PrinterCover = {
  name: string | null;
  status: string | null;
};

export type PrinterNetworkAddress = {
  ip: string;
  mask: string | null;
};

export type PrinterWebPaperTray = {
  name: string | null;
  size: string | null;
  mediaType: string | null;
  remaining: string | null;
};

export type PrinterWebDetail = {
  label: string;
  value: string;
};

export type PrinterUsageEntry = {
  label: string;
  count: number | null;
};

export type PrinterUsageBySize = {
  size: string;
  simplexBw: number | null;
  simplexColor: number | null;
  duplexBw: number | null;
  duplexColor: number | null;
};

export type PrinterWebUsage = {
  firstPrintingDate: string | null;
  totalPages: number | null;
  bwPages: number | null;
  colorPages: number | null;
  simplexPages: number | null;
  duplexPages: number | null;
  bySize: PrinterUsageBySize[];
  byFunction: PrinterUsageEntry[];
  byLanguage: PrinterUsageEntry[];
  details: PrinterWebDetail[];
};

export type PrinterStatusReport = {
  ip: string;
  online: boolean;
  model: string | null;
  name: string | null;
  serial: string | null;
  firmware: string | null;
  hardwareVersion: string | null;
  status: string | null;
  deviceStatus: string | null;
  display: string | null;
  errorState: string[];
  uptimeSeconds: number | null;
  network: {
    hostname: string | null;
    description: string | null;
    interface: string | null;
    macAddress: string | null;
    linkUp: boolean | null;
    addresses: PrinterNetworkAddress[];
  };
  counters: {
    lifeCount: number | null;
    lifeCountUnit: string | null;
  };
  supplies: PrinterSupplyReading[];
  inputTrays: PrinterInputTray[];
  outputTrays: PrinterOutputTray[];
  covers: PrinterCover[];
  mediaPaths: string[];
  languages: string[];
  snmp: {
    reachable: boolean;
    error: string | null;
    tablesError: string | null;
  };
  web: {
    reachable: boolean;
    error: string | null;
    requiresPassword: boolean;
    scannerStatus: string | null;
    paperTrays: PrinterWebPaperTray[];
    details: PrinterWebDetail[];
    usage: PrinterWebUsage | null;
    usageError: string | null;
  };
};
