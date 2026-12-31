// What went wrong with a form, for everybody: a screen reader reads it out, and
// the browser brings the keyboard to it as the page opens. No code is sent for it
export function FormError({ of }: { of?: { error?: string } }) {
  if (!of?.error) return null;
  return (
    <p className="error" role="alert" tabIndex={-1} autoFocus>
      {of.error}
    </p>
  );
}
