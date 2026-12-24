import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

import type { AppFeatureOwners } from './features/app-features';
import { openAfterPreviousDisposal } from './app-session-lifecycle';
import type { ConnectionSelection, SessionTarget, UserTarget } from './connection/target';
import { connectionServices, createAppSession } from './runtime';
import type { CompanionSession } from '@hyperlapse122/odd-realities-react-native/session';

export type AppSession = CompanionSession<AppFeatureOwners>;

/**
 * Opens a session on the target and disposes it in one effect, so a StrictMode or Fast Refresh remount,
 * or a new target, gets a fresh session once the old one has disposed.
 */
function useAppSession(target: SessionTarget | null): AppSession | null {
  const [session, setSession] = useState<AppSession | null>(null);
  useEffect(() => {
    if (target === null) return undefined;
    return openAfterPreviousDisposal(() => createAppSession(target), setSession);
  }, [target]);
  return session;
}

function useConnectionSelection(): {
  readonly selection: ConnectionSelection | null;
  readonly saveError: string | null;
  readonly select: (target: UserTarget) => void;
} {
  const [selection, setSelection] = useState<ConnectionSelection | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void connectionServices.load().then((loaded) => {
      if (live) setSelection(loaded);
    });
    return () => {
      live = false;
    };
  }, []);
  // The switch reopens the session and unmounts the Connection screen, so a failed save is kept here.
  const select = useCallback((target: UserTarget) => {
    setSelection({ locked: false, target });
    setSaveError(null);
    connectionServices.save(target).catch((error: unknown) => {
      setSaveError(`Not saved, so the next launch will not reuse it: ${error instanceof Error ? error.message : String(error)}`);
    });
  }, []);
  return { selection, saveError, select };
}

type SessionContextValue = ReturnType<typeof useConnectionSelection> & {
  readonly session: AppSession | null;
};

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { readonly children: ReactNode }) {
  const connection = useConnectionSelection();
  const session = useAppSession(connection.selection?.target ?? null);
  return <SessionContext.Provider value={{ ...connection, session }}>{children}</SessionContext.Provider>;
}

export function useSessionContext() {
  const value = useContext(SessionContext);
  if (value === null) throw new Error('SessionProvider is required');
  return value;
}
