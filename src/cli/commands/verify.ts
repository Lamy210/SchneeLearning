import {
  type AttestationCheck,
  checkAttestation,
  createAttestation,
  defaultAttestationPath,
  readAttestation,
  type VerificationAttestation,
  writeAttestation,
} from "../../verify/attestation.js";

export interface VerifyAttestOptions {
  cwd: string;
  checks: string[];
  out?: string;
}

export interface VerifyAttestResult {
  attestation: VerificationAttestation;
  path: string;
}

export function parseChecks(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function runVerifyAttest(options: VerifyAttestOptions): VerifyAttestResult {
  const attestation = createAttestation(options.cwd, options.checks);
  const path = options.out ?? defaultAttestationPath(options.cwd, attestation.subject.commit);
  writeAttestation(path, attestation);
  return { attestation, path };
}

export function runVerifyCheck(cwd: string, file: string): AttestationCheck {
  return checkAttestation(cwd, readAttestation(file));
}
