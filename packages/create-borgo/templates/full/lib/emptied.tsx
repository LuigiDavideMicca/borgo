import { useEffect, useRef } from "react";
import { useHydrated } from "borgo-framework";

// Inside of a form: empties the fields whose text was accepted, and those alone.
// `sent` is what the action took and gives back. A field in which somebody went
// on writing meanwhile is left as it is, and the keyboard stays where it was.
// A field with a defaultValue goes back to that. Not covered: a <select>, a
// checkbox or a radio, and a field with `value` and `onChange`, whose text is in
// your state - set that yourself
//
// Without javascript an accepted post is answered with a redirect, and the form
// comes back empty by itself: the hidden field says to the action which it is
export function Emptied({ sent }: { sent?: Record<string, string> }) {
  const mark = useRef<HTMLInputElement>(null);
  const hydrated = useHydrated();
  useEffect(() => {
    for (const [name, text] of Object.entries(sent ?? {})) {
      const field = mark.current?.form?.elements.namedItem(name);
      if (!(field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement && field.type !== "hidden"))) continue;
      if (field.value === text.replaceAll("\r\n", "\n")) field.value = field.defaultValue;
    }
  }, [sent]);
  return hydrated ? <input type="hidden" name="in-place" value="yes" ref={mark} /> : null;
}
