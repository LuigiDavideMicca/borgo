import { Island } from "borgo-framework";

export const hydrate = false;

export default function Shared() {
  return <main><h1>shared</h1><Island name="Shares" /><Island name="Too" /></main>;
}
