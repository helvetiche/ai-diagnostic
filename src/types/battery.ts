export type BatteryReportBattery = {
  id: string | null;
  manufacturer: string | null;
  chemistry: string | null;
  designCapacity: number | null;
  fullChargeCapacity: number | null;
  healthPercent: number | null;
  cycleCount: number | null;
};

export type BatteryReportUsage = {
  timestamp: string | null;
  localTimestamp: string | null;
  entryType: string | null;
  ac: boolean;
  chargeCapacity: number | null;
  discharge: number | null;
  fullChargeCapacity: number | null;
};

export type BatteryReport = {
  scanTime: string | null;
  usageStartTime: string | null;
  usageWindowDays: number | null;
  batteries: BatteryReportBattery[];
  designRuntimeMinutes: number | null;
  fullRuntimeMinutes: number | null;
  usageEntryCount: number;
  onBatteryMinutes: number | null;
  recentUsage: BatteryReportUsage[];
};
