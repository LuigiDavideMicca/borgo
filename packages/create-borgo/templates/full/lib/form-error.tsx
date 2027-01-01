import { useEffect, useRef } from "react";

// What went wrong with a form, for everybody: a screen reader reads it out, and
// the keyboard is brought to it. Each answer of the action does it again, also
// one that says the same words
export function FormError({ of }: { of?: { error?: string } }) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => line.current?.focus(), [of]);
  if (!of?.error) return null;
  return (
    <p className="error" role="alert" tabIndex={-1} ref={line}>
      {of.error}
    </p>
  );
}
