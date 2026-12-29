import { Island } from "borgo-framework";

export const hydrate = false;

export default function Broken() {
  return <main><h1>broken</h1><Island name="Broken" /><Island name="Fails" /><Island name="Late" props={{ text: "fine" }} /></main>;
}
