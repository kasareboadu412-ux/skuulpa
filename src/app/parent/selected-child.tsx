"use client";

import { createContext, useContext } from "react";

/**
 * The child the parent picked in the portal header. Every parent page reads
 * this so switching child in the header switches what each page shows.
 */
export const SelectedChildContext = createContext<{
  selectedStudentId: string;
  setSelectedStudentId: (id: string) => void;
}>({ selectedStudentId: "", setSelectedStudentId: () => {} });

export function useSelectedChild() {
  return useContext(SelectedChildContext);
}
