import { createContext, useContext } from "react";

export const MessageStreamActiveContext = createContext<boolean>(true);

export function useMessageStreamActive(): boolean {
  return useContext(MessageStreamActiveContext);
}
