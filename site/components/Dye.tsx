"use client";

// not on the screen as the page opens: React waits until this is near
export const hydrate = "visible";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

// The example of "All the live pieces are one tree", on /intarsio: a provider
// and two readers of it, far apart on the page, with text of the server
// between them that has no code here.
const WOODS = ["Walnut", "Cherry", "Olive"] as const;
type Wood = (typeof WOODS)[number];
const Choice = createContext<{ wood: Wood; choose: (wood: Wood) => void }>({ wood: "Walnut", choose: () => {} });

export function Dyed({ children }: { children: ReactNode }) {
  const [wood, choose] = useState<Wood>("Walnut");
  return <Choice.Provider value={{ wood, choose }}>{children}</Choice.Provider>;
}

export function Picker() {
  const { wood, choose } = useContext(Choice);
  // until React is here a click would do nothing: the buttons say so
  const [awake, setAwake] = useState(false);
  useEffect(() => setAwake(true), []);
  return (
    <div className="dye-pick" role="group" aria-label="The wood" data-live-piece="">
      {WOODS.map((one) => (
        <button key={one} type="button" className="btn" disabled={!awake} aria-pressed={one === wood} onClick={() => choose(one)}>
          {one}
        </button>
      ))}
    </div>
  );
}

export function Chosen() {
  const { wood } = useContext(Choice);
  return (
    <p className="dye-now" data-wood={wood} data-live-piece="" aria-live="polite">
      <span aria-hidden="true" /> {wood}
    </p>
  );
}
