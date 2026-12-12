import { useCallback, useEffect, useState } from "react";

import { getCommandErrorMessage } from "../../../shared/commands/command-error";
import {
  detectTuiHookRegistration,
  enableCodexHooksFeature,
  installTuiHook,
  uninstallTuiHook,
  type TuiHookAgentKind,
  type TuiHookRegistrationStatus,
} from "../../../shared/commands/tui-hook-commands";
import { useI18n } from "../../../shared/i18n/i18n";
import { toast } from "../../../shared/toast";

export function useStudioAgentTuiHooks() {
  const { t } = useI18n();
  const [tuiHookStatus, setTuiHookStatus] =
    useState<TuiHookRegistrationStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    void detectTuiHookRegistration()
      .then((status) => {
        if (cancelled) return;
        setTuiHookStatus(status);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const installHook = useCallback(
    async (agent: TuiHookAgentKind) => {
      try {
        const next = await installTuiHook({ agent });
        setTuiHookStatus(next);
      } catch (error: unknown) {
        toast.error(getCommandErrorMessage(error, t));
      }
    },
    [t],
  );

  const uninstallHook = useCallback(
    async (agent: TuiHookAgentKind) => {
      try {
        const next = await uninstallTuiHook({ agent });
        setTuiHookStatus(next);
      } catch (error: unknown) {
        toast.error(getCommandErrorMessage(error, t));
      }
    },
    [t],
  );

  const enableCodexHooks = useCallback(async () => {
    try {
      const next = await enableCodexHooksFeature();
      setTuiHookStatus(next);
    } catch (error: unknown) {
      toast.error(getCommandErrorMessage(error, t));
    }
  }, [t]);

  const recheckHooks = useCallback(async () => {
    try {
      const next = await detectTuiHookRegistration();
      setTuiHookStatus(next);
    } catch (error: unknown) {
      toast.error(getCommandErrorMessage(error, t));
    }
  }, [t]);

  return {
    tuiHookStatus,
    installHook,
    uninstallHook,
    enableCodexHooks,
    recheckHooks,
  };
}
