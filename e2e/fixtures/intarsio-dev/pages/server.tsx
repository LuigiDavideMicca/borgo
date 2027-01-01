import { Island } from "borgo-framework";
import { Clicks } from "@/components/Clicks";
import { Read } from "@/lib/kept";

export const hydrate = false;

export default function Server() {
  return (
    <main>
      <h1>server</h1>
      <Clicks label="clicks">
        <em>a server child</em>
      </Clicks>
      <Island name="Tick" props={{ start: 3 }} />
      <Read />
    </main>
  );
}
