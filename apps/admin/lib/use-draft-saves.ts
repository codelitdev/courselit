"use client";

import { useEffect, useRef, useState } from "react";
import {
  createDraftSaves,
  DRAFT_SAVED,
  type DraftSaves,
  type DraftSavesState,
} from "./draft-saves";

type Send = Parameters<typeof createDraftSaves>[0]["send"];

/** `createDraftSaves` for a component; also retries when the connection is back. */
export function useDraftSaves(
  send: Send,
): { saves: DraftSaves } & DraftSavesState {
  const sendRef = useRef(send);
  sendRef.current = send;
  const [state, setState] = useState<DraftSavesState>(DRAFT_SAVED);
  const [saves] = useState(() =>
    createDraftSaves({
      send: (...args) => sendRef.current(...args),
      onState: setState,
    }),
  );
  useEffect(() => {
    const retry = () => void saves.flush();
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [saves]);
  return { saves, ...state };
}
