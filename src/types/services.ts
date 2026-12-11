export type ServiceInfo = {
  name: string;
  displayName: string;
  description: string;
  state: string;
  status: string;
  startMode: string;
  startName: string;
  processId: number | null;
  pathName: string;
  serviceType: string;
  exitCode: number | null;
  delayedAutoStart: boolean;
  acceptStop: boolean;
  acceptPause: boolean;
  dependencies: string[];
};

export type ServiceListSnapshot = {
  sampledAt: number;
  services: ServiceInfo[];
};

export type ServiceAction = "start" | "stop" | "restart";
