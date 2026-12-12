export type ProcessSample = {
  pid: number;
  name: string;
  exe: string | null;
  cpu: number;
  memory: number;
  gpu: number | null;
};

export type ProcessListSample = {
  sampledAt: number;
  processes: ProcessSample[];
};
