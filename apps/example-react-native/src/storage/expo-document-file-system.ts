import { Directory, File, Paths } from 'expo-file-system';

import type { DocumentFileSystem } from './document-storage';

/** Files directly in the app Document directory (Android `filesDir`, iOS `Documents`). */
export function createExpoDocumentFileSystem(root: Directory = Paths.document): DocumentFileSystem {
  const file = (name: string): File => new File(root, name);
  return {
    exists: (name) => file(name).exists,
    readText: (name) => file(name).text(),
    readTextSync: (name) => file(name).textSync(),
    writeText: (name, text) => file(name).write(text),
    writeTextSync: (name, text) => file(name).writeSync(text),
    replace: (from, to) => file(from).move(file(to), { overwrite: true }),
    replaceSync: (from, to) => file(from).moveSync(file(to), { overwrite: true }),
    remove: (name) => file(name).delete(),
  };
}
