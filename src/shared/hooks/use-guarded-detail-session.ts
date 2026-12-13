import { useCallback, useEffect, useRef } from "react";

import { getCommandErrorMessage } from "../commands/command-error";
import { useI18n } from "../i18n/i18n";

export function useGuardedDetailSession() {
  const { t } = useI18n();
  const detailSessionEpochRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    const epochRef = detailSessionEpochRef;
    return () => {
      isMountedRef.current = false;
      epochRef.current += 1;
    };
  }, []);

  const invalidateSession = useCallback((): number => {
    detailSessionEpochRef.current += 1;
    return detailSessionEpochRef.current;
  }, []);

  const isCurrentSession = useCallback((requestEpoch: number): boolean => {
    return (
      isMountedRef.current && detailSessionEpochRef.current === requestEpoch
    );
  }, []);

  const runGuardedPendingAction = useCallback(
    async (
      setPending: (pending: boolean) => void,
      setErrorMessage: (message: string | null) => void,
      action: (requestEpoch: number) => Promise<void>,
    ): Promise<void> => {
      const requestEpoch = detailSessionEpochRef.current;
      setPending(true);
      setErrorMessage(null);
      try {
        await action(requestEpoch);
      } catch (error: unknown) {
        if (
          isMountedRef.current &&
          detailSessionEpochRef.current === requestEpoch
        ) {
          setErrorMessage(getCommandErrorMessage(error, t));
        }
      } finally {
        if (isMountedRef.current) {
          setPending(false);
        }
      }
    },
    [t],
  );

  return {
    detailSessionEpochRef,
    isMountedRef,
    invalidateSession,
    isCurrentSession,
    runGuardedPendingAction,
  };
}
