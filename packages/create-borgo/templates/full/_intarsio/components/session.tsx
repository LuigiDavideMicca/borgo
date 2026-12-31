import { CsrfField } from "borgo-framework";
import { live } from "borgo-framework/keep";

// who is looking, in the header of every page. "live" is for the pages that
// are kept and sent to everybody, as pages/news.tsx is: this corner is left
// out of the copy, and drawn for each visitor while the copy is on its way.
// On any other page it is a component like the rest
export const Session = live(
  "session",
  { fallback: <span className="session">…</span> },
  async (_: object, { api, session }) => {
    if (!session) {
      return (
        <a href="/login" className="session">
          login
        </a>
      );
    }
    const me = await api("GET /api/me");
    return (
      <form method="post" action="/account" className="session">
        <CsrfField />
        ciao <strong>{me.username}</strong> · <button type="submit">logout</button>
      </form>
    );
  },
);
