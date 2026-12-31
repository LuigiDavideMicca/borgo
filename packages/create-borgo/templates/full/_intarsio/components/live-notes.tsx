"use client";

import { useEffect } from "react";
import { revalidate } from "borgo-framework";

// draws nothing: when a note is added or removed anywhere, api/notes.go
// publishes it, and this asks for the page again
export function LiveNotes() {
  useEffect(() => {
    const source = new EventSource("/api/events");
    const again = () => void revalidate();
    source.addEventListener("note-created", again);
    source.addEventListener("note-deleted", again);
    return () => source.close();
  }, []);
  return null;
}
