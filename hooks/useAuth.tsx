import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import * as api from '../lib/api';
import { User } from '../types';

type Auth = {
  user: User | null; loading: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (profile: Record<string, string>) => Promise<void>;
  signOut: () => Promise<void>; reload: () => Promise<void>;
};
const AuthContext = createContext<Auth | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => setUser(await api.get<User>('/api/me')), []);

  useEffect(() => {
    api.setSignedOutHandler(() => setUser(null));
    (async () => { try { if (await api.loadSession()) await reload(); } catch { /* the login screen shows */ } finally { setLoading(false); } })();
  }, [reload]);

  const value: Auth = {
    user, loading, reload,
    signIn: async (e, p) => setUser(await api.signIn(e, p)),
    signUp: async (p) => setUser(await api.signUp(p)),
    signOut: async () => { await api.signOut(); setUser(null); },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
export function useAuth() {
  const c = useContext(AuthContext);
  if (!c) throw new Error('useAuth must be used within an AuthProvider');
  return c;
}
