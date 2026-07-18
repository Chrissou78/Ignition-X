"use client";

import { createContext, useContext, ReactNode } from "react";

const SubdomainContext = createContext<string>("hoodxchange");

export function SubdomainProvider({ subdomain, children }: { subdomain: string; children: ReactNode }) {
  return <SubdomainContext.Provider value={subdomain}>{children}</SubdomainContext.Provider>;
}

export function useSubdomain() {
  return useContext(SubdomainContext);
}
