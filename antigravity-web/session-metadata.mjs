import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

/** Web display metadata keyed by the native session identity. */
export class SessionMetadata {
  #pending = Promise.resolve();
  #values;

  constructor(file) {
    this.file = file;
  }

  async #load() {
    if (this.#values) return this.#values;
    const saved = await readFile(this.file, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '{}';
      throw error;
    });
    return this.#values = new Map(Object.entries(JSON.parse(saved)));
  }

  async all() {
    await this.#pending;
    return this.#load();
  }

  replace(id, value) {
    const update = this.#pending.then(async () => {
      const values = new Map(await this.#load());
      if (value === undefined) values.delete(id);
      else values.set(id, value);
      const temp = this.file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, JSON.stringify(Object.fromEntries(values)), { flag: 'wx', mode: 0o600 });
        await rename(temp, this.file);
      } finally {
        await unlink(temp).catch(() => {});
      }
      this.#values = values;
      return value;
    });
    this.#pending = update.catch(() => {});
    return update;
  }

  update(id, patch) {
    const update = this.#pending.then(async () => {
      const values = new Map(await this.#load());
      const value = { ...values.get(id), ...patch };
      values.set(id, value);
      const temp = this.file + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, JSON.stringify(Object.fromEntries(values)), { flag: 'wx', mode: 0o600 });
        await rename(temp, this.file);
      } finally {
        await unlink(temp).catch(() => {});
      }
      this.#values = values;
      return value;
    });
    this.#pending = update.catch(() => {});
    return update;
  }
}
