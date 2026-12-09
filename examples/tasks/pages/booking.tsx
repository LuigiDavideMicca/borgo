import { defineCsp } from "borgo-framework";
import { pageHead } from "@/lib/head";

export const head = pageHead("Booking · borgo tasks", "/booking");

// a booking widget of another origin, framed on this page alone: its
// documents allow the frame, and every other page of the app still refuses
// it. e2e/csp.e2e.ts asks the browser which; a site names its provider here,
// https://app.cal.com
export const csp = defineCsp({ "frame-src": ["https://booking.example"] });

export default function Booking() {
  return (
    <main>
      <h1>Book a call</h1>
      <iframe title="booking" src="https://booking.example/widget" width="400" height="120" />
      <a href="/" className="home">
        Back home
      </a>
    </main>
  );
}
