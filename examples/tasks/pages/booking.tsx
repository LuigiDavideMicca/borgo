import { defineCsp } from "borgo-framework";

export const head = { title: "Booking · borgo tasks" };

// a booking widget served from another origin, framed on this page alone:
// its documents allow the frame, and every other page of the app still
// refuses it. e2e/csp.e2e.ts serves the widget on this address; a site
// would name its own provider here, https://app.cal.com
export const csp = defineCsp({ "frame-src": ["http://127.0.0.1:3932"] });

export default function Booking() {
  return (
    <main>
      <h1>Book a call</h1>
      <iframe title="booking" src="http://127.0.0.1:3932/widget" width="400" height="120" />
      <a href="/" className="home">
        Back home
      </a>
    </main>
  );
}
