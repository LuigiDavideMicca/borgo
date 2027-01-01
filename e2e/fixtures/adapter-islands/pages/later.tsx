import { Island } from "borgo-framework";
import Toggle from "../components/Toggle";

export const hydrate = false;

export default function Later() {
  const word = (text: string) => <Island name="Word" props={{ text }} />;
  return <main><h1>later</h1><Toggle first={null} second={<>{word("alpha")}{word("beta")}<Island name="Late" props={{ text: "gamma" }} /></>} /><Toggle first={null} second={word("delta")} /></main>;
}
