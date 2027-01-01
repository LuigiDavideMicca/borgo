import { Island } from "borgo-framework";
import { Board } from "../components/Board";
import { Cleanup } from "../components/Cleanup";

export const hydrate = false;

export default function Still() {
  return (
    <main>
      <h1>still</h1>
      <Island name="Picker" props={{ words: ["one", "two", "three"] }} />
      <Board title="board" cards={["a", "b", "c"]}>
        <em>from the server</em>
      </Board>
      <Cleanup />
    </main>
  );
}
