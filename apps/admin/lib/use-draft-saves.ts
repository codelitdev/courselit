"use client";

import { useEffect, useRef, useState } from "react";
import { createDraftSaves, DRAFT_SAVED, type DraftSavesState } from "./draft-saves";

/** `createDraftSaves` for a component; also retries when the connection is back. */
export function useDraftSaves(send: (part: string, value: unknown) => Promise<void>) {
  const sendRef = useRef(send);
  sendRef.current = send;
  const [state, setState] = useState<DraftSavesState>(DRAFT_SAVED);
  const [saves] = useState(() =>
    createDraftSaves({
      send: (part, value) => sendRef.current(part, value),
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
