import { Island } from "borgo-framework";
import Toggle from "../components/Toggle";

export const hydrate = false;

export default function Page() {
  return <main><h1>toggle</h1><Toggle first={<Island name="Late" props={{ text: "first" }} />} second={<Island name="Solid" props={{ label: { text: "second" }, start: 4 }} />} /></main>;
}
