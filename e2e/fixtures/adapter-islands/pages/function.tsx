import { Island } from "borgo-framework";

export const hydrate = false;

export default function Fn() {
  return <main><Island name="Late" props={{ text: () => "x" } as never} /></main>;
}
