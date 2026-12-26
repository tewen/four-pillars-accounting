// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { get } from './api';

export interface Me {
  user: { id: string; email: string; name: string };
  canCreateUsers: boolean;
  orgs: { id: string; name: string; role: string }[];
  org: { id: string; name: string; reporting_currency: string } | null;
  role: string | null;
  permissions: string[];
  entities: { id: string; name: string; legal_name: string; functional_currency: string; fiscal_year_start_month: number }[];
  entityLimited: boolean; // sees only some of the organization's entities
}

interface SessionValue {
  me: Me;
  entityId: string;
  entity: Me['entities'][number];
  setEntityId: (id: string) => void;
  can: (p: string) => boolean;
  refresh: () => void;
}

const Ctx = createContext<SessionValue | null>(null);

export function useMe() {
  return useQuery({ queryKey: ['me'], queryFn: () => get<Me>('/api/auth/me'), retry: false });
}

const entityKey = (me: Me) => `fp.entity.${me.org?.id}`;

export function SessionProvider({ me, children }: { me: Me; children: ReactNode }) {
  const qc = useQueryClient();
  const [entityId, setEntityIdState] = useState(() => {
    const saved = localStorage.getItem(entityKey(me));
    return me.entities.find((e) => e.id === saved)?.id ?? me.entities[0]?.id ?? '';
  });
  useEffect(() => {
    if (!me.entities.find((e) => e.id === entityId) && me.entities[0]) setEntityIdState(me.entities[0].id);
  }, [me.entities, entityId]);
  const setEntityId = (id: string) => {
    localStorage.setItem(entityKey(me), id);
    setEntityIdState(id);
    qc.invalidateQueries();
  };
  const entity = me.entities.find((e) => e.id === entityId) ?? me.entities[0];
  const value: SessionValue = {
    me, entityId: entity?.id ?? '', entity, setEntityId,
    can: (p) => me.permissions.includes(p),
    refresh: () => qc.invalidateQueries({ queryKey: ['me'] }),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSession outside provider');
  return v;
}

/** prefix for entity-scoped API routes */
export function useEntityApi() {
  const { entityId } = useSession();
  return `/api/entities/${entityId}`;
}
