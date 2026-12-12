import {createHash} from 'node:crypto';

// The exporter signs the serialized envelope before appending sha256.
export function rehashBackup(backup: {sha256: string}): void {
  const {sha256: _, ...envelope} = backup;
  backup.sha256 = createHash('sha256').update(JSON.stringify(envelope)).digest('hex');
}
