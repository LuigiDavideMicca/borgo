import { Island } from "borgo-framework";

export const hydrate = false;

export default function Quiet() {
  return (
    <main>
      <h1>Quiet</h1>
      <Island name="Toggle" />
      <a href="/still">Still</a>
    </main>
  );
}
