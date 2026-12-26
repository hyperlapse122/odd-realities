import type { DocumentFileSystem } from '../../src/storage/document-storage';

type Operation = 'read' | 'write' | 'replace' | 'remove';

/**
 * In-memory Document directory. `replace` deletes the target before moving, like the Expo
 * native move with `overwrite`, and an injected replace failure fires between those steps.
 * An injected write failure leaves half the text behind. With `yieldOnAsync`, each async call
 * waits a macrotask first, as native file calls do, so concurrent callers interleave.
 */
export class FakeDocumentFileSystem implements DocumentFileSystem {
  readonly files = new Map<string, string>();
  yieldOnAsync = false;

  private async settle(): Promise<void> {
    if (this.yieldOnAsync) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  private readonly failures: { operation: Operation; name: string }[] = [];

  failOnce(operation: Operation, name: string): void {
    this.failures.push({ operation, name });
  }

  private failIfInjected(operation: Operation, name: string): void {
    const index = this.failures.findIndex((entry) => entry.operation === operation && entry.name === name);
    if (index === -1) return;
    this.failures.splice(index, 1);
    throw new Error(`injected ${operation} failure on ${name}`);
  }

  exists(name: string): boolean {
    return this.files.has(name);
  }

  readTextSync(name: string): string {
    this.failIfInjected('read', name);
    const text = this.files.get(name);
    if (text === undefined) throw new Error(`no such file ${name}`);
    return text;
  }

  async readText(name: string): Promise<string> {
    await this.settle();
    return this.readTextSync(name);
  }

  writeTextSync(name: string, text: string): void {
    try {
      this.failIfInjected('write', name);
    } catch (error) {
      this.files.set(name, text.slice(0, Math.floor(text.length / 2)));
      throw error;
    }
    this.files.set(name, text);
  }

  async writeText(name: string, text: string): Promise<void> {
    await this.settle();
    this.writeTextSync(name, text);
  }

  replaceSync(from: string, to: string): void {
    const text = this.files.get(from);
    if (text === undefined) throw new Error(`no such file ${from}`);
    this.files.delete(to);
    this.failIfInjected('replace', to);
    this.files.delete(from);
    this.files.set(to, text);
  }

  async replace(from: string, to: string): Promise<void> {
    await this.settle();
    this.replaceSync(from, to);
  }

  remove(name: string): void {
    this.failIfInjected('remove', name);
    this.files.delete(name);
  }
}
