import { useCan } from "@hakeee/module-host/web";
import { createContext, useContext } from "react";

/** The action from `PlatformAppProps.vaultFor`, for the pages inside. */
export const VaultForContext = createContext<string | undefined>(undefined);

/** Whether to offer this person their vault at all: see `PlatformAppProps.vaultFor`. */
export function useVaultShown(): boolean {
  const action = useContext(VaultForContext);
  const can = useCan(action ?? "");
  return action === undefined || can;
}
