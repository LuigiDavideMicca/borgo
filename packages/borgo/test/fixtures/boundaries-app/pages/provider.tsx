// a provider in a client component, and client components among its server children that read it; a gate that
// does not draw what it is given, once as written and once with <OnlyIfDrawn>
import { OnlyIfDrawn } from "borgo-framework/only-if-drawn";
import { Gate } from "../components/Gate";
import { Themed, ThemeProvider } from "../components/Theme";
import { describe, team } from "../lib/team";

export const hydrate = false;

export default function WithProvider() {
  return (
    <ThemeProvider>
      <main>
        <h1>team</h1>
        <p>
          {describe(team.length)} <Themed />
        </p>
        <Themed />
        <Gate>
          <p>SENT-HIDDEN-MARKER-2b7e</p>
        </Gate>
        <Gate>
          <OnlyIfDrawn>
            <p>NOT-SENT-MARKER-c41d</p>
          </OnlyIfDrawn>
        </Gate>
      </main>
    </ThemeProvider>
  );
}
