export type TransferFile = {
  name: string;
  size: number;
  modifiedMs: number;
};

export type TransferSnapshot =
  | {
      active: false;
      url: null;
      expiresAtMs: null;
      minutes: null;
      deviceIp: null;
      deviceLabel: null;
      blockedIp: null;
      inboxDir: null;
      outboxDir: null;
      firewallWarning: string | null;
      inbox: TransferFile[];
      outbox: TransferFile[];
    }
  | {
      active: true;
      url: string;
      expiresAtMs: number;
      minutes: number;
      deviceIp: string;
      deviceLabel: string;
      blockedIp: string | null;
      inboxDir: string;
      outboxDir: string;
      firewallWarning: string | null;
      inbox: TransferFile[];
      outbox: TransferFile[];
    };

export type AddFilesResult = {
  added: number;
  failed: string[];
};
