// Where the Hub keeps Jira API tokens. Only the Hub process reads them; agents
// never receive a token, only scoped tools.
//
//   CREW_SECRETS=keyring (default)  OS keychain via @napi-rs/keyring
//   CREW_SECRETS=file               ~/.crew/secrets.json (mode 600), for machines without a keychain
//   CREW_SECRETS=memory             tests
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { crewHome } from '@crew/shared';

export interface SecretStore {
  readonly kind: string;
  get(ref: string): string | null;
  set(ref: string, value: string): void;
  delete(ref: string): void;
}

const SERVICE = 'crew';

class KeyringStore implements SecretStore {
  readonly kind = 'keyring';
  private Entry: new (service: string, account: string) => {
    getPassword(): string | null | undefined;
    setPassword(v: string): void;
    deletePassword(): boolean;
  };
  constructor() {
    this.Entry = createRequire(import.meta.url)('@napi-rs/keyring').Entry;
    // Probe once so a missing Secret Service fails at startup, not on first use.
    const probe = new this.Entry(SERVICE, '__probe__');
    probe.setPassword('ok');
    probe.deletePassword();
  }
  get(ref: string) {
    try {
      return new this.Entry(SERVICE, ref).getPassword() ?? null;
    } catch {
      return null;
    }
  }
  set(ref: string, value: string) {
    new this.Entry(SERVICE, ref).setPassword(value);
  }
  delete(ref: string) {
    try {
      new this.Entry(SERVICE, ref).deletePassword();
    } catch {}
  }
}

class FileStore implements SecretStore {
  readonly kind = 'file';
  private file = join(crewHome(), 'secrets.json');
  private read(): Record<string, string> {
    return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {};
  }
  private write(d: Record<string, string>) {
    writeFileSync(this.file, JSON.stringify(d, null, 2), { mode: 0o600 });
    chmodSync(this.file, 0o600);
  }
  get(ref: string) {
    return this.read()[ref] ?? null;
  }
  set(ref: string, value: string) {
    this.write({ ...this.read(), [ref]: value });
  }
  delete(ref: string) {
    const d = this.read();
    delete d[ref];
    this.write(d);
  }
}

export class MemoryStore implements SecretStore {
  readonly kind = 'memory';
  private m = new Map<string, string>();
  get(ref: string) {
    return this.m.get(ref) ?? null;
  }
  set(ref: string, value: string) {
    this.m.set(ref, value);
  }
  delete(ref: string) {
    this.m.delete(ref);
  }
}

export function openSecretStore(kind = process.env.CREW_SECRETS ?? 'keyring'): SecretStore {
  if (kind === 'memory') return new MemoryStore();
  if (kind === 'file') return new FileStore();
  try {
    return new KeyringStore();
  } catch (err) {
    console.warn(`[hub] OS keychain unavailable (${(err as Error).message}); storing secrets in ${join(crewHome(), 'secrets.json')} instead.`);
    return new FileStore();
  }
}

export const secretRefs = {
  projectAdmin: (projectId: string) => `project:${projectId}:jira-admin`,
  agentJira: (agentId: string) => `agent:${agentId}:jira`,
};
