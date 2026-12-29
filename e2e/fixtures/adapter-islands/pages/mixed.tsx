import { Island } from "borgo-framework";

export const hydrate = false;
export const revalidate = 60;

export default function Mixed() {
  return <main><h1>mixed</h1><Island name="React" props={{ label: "inside" }} /><Island name="Late" props={{ text: "beside" }} /></main>;
}
