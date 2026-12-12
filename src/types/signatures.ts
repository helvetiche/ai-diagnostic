export type SignatureResult = {
  path: string;
  /** Authenticode status, for example Valid, NotSigned, or NotTrusted. */
  status: string;
  signer: string | null;
};
