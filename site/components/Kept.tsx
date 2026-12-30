import { live } from "borgo-framework/keep";

const clock = (at: number) => new Date(at).toISOString().slice(11, 19);
const COLOURS = { light: "the light colours", dark: "the dark colours", system: "your system's colours" } as const;

// The corner of "New in 2.0" that is drawn for each visitor, on a page that is
// kept for everybody. What it is given comes out of the kept copy: the moment
// the copy was made.
export const Corner = live("corner", { fallback: <p>This part is on its way.</p> }, ({ made }: { made: number }, { theme }) => {
  const now = Date.now();
  const age = Math.max(0, Math.round((now - made) / 1000));
  return (
    <div className="corner">
      <p className="tagline">Drawn for you</p>
      <p className="big">
        <time dateTime={new Date(now).toISOString()}>{clock(now)}</time>
      </p>
      <p>
        The copy around this corner was {age === 0 ? "made just now" : `${age} ${age === 1 ? "second" : "seconds"} old`} when you came. You read in {COLOURS[theme as keyof typeof COLOURS] ?? COLOURS.system}: only this corner knows.
      </p>
    </div>
  );
});

/** the part everybody is sent */
export const Everybody = ({ made }: { made: number }) => (
  <div className="everybody">
    <p className="tagline">Kept, the same for everybody</p>
    <p className="big">
      <time dateTime={new Date(made).toISOString()}>{clock(made)}</time>
    </p>
    <p>The time, in UTC, when the server last drew this page. It is drawn again once the copy is thirty seconds old and somebody asks.</p>
  </div>
);
