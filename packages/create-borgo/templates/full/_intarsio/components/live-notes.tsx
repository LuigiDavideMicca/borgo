"use client";

import { useEffect, useState } from "react";
import { revalidate } from "borgo-framework";

// has the visitor begun to write? Asking for the page again would throw it away
const writing = () =>
  [...document.querySelectorAll("input, textarea")].some((field) => {
    const { value, defaultValue } = field as HTMLInputElement;
    return value !== defaultValue;
  });

// when a note is added or removed anywhere, api/notes.go publishes it, and this
// asks for the page again; while somebody is writing, it says so and waits
export function LiveNotes() {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    const source = new EventSource("/api/events");
    const changed = () => (writing() ? setWaiting(true) : void revalidate());
    source.addEventListener("note-created", changed);
    source.addEventListener("note-deleted", changed);
    return () => source.close();
  }, []);
  return (
    <p role="status">
      {waiting && (
        <>
          The notes have changed.{" "}
          <button type="button" onClick={() => void revalidate()}>
            Show them
          </button>
        </>
      )}
    </p>
  );
}
