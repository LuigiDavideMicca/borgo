"use client";

import { useState } from "react";
import { api } from "borgo-framework";

// "use client": the code of this file goes to the browser, because a click
// has to be answered there. Everything around it in pages/index.tsx is drawn
// on the server and sent as HTML alone
export function CallGo() {
  const [message, setMessage] = useState("");

  return (
    <button type="button" className="card" onClick={async () => setMessage((await api("GET /api/hello")).message)}>
      <h2>Call the Go API</h2>
      <p>
        {message || (
          <>
            Ask <code>GET /api/hello</code> from the browser, typed.
          </>
        )}
      </p>
    </button>
  );
}
