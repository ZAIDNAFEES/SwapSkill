import React, { createContext, useContext } from "react";
import { useAppForeground } from "../hooks/useAppForeground";

const TabVisibilityContext = createContext<boolean>(true);

export const TabVisibilityProvider: React.FC<{
  isActive: boolean;
  children: React.ReactNode;
}> = ({ isActive, children }) => (
  <TabVisibilityContext.Provider value={isActive}>
    {children}
  </TabVisibilityContext.Provider>
);

export function useTabActive(explicitIsActive?: boolean): boolean {
  const ctxActive = useContext(TabVisibilityContext);
  const appForeground = useAppForeground();
  const baseActive = explicitIsActive !== undefined ? explicitIsActive : ctxActive;
  return Boolean(baseActive && appForeground);
}
