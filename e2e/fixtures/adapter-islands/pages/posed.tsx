import { Island } from "borgo-framework";

export const hydrate = false;

const posed = `<div data-borgo-island="Late" data-borgo-props='{"text":"posed"}' data-borgo-client="only" data-borgo-iid="x" data-borgo-key="guess"></div>`;

export default function Posed() {
  return <main><h1>posed</h1><div id="posed" dangerouslySetInnerHTML={{ __html: posed }} /><Island name="Late" props={{ text: "real" }} /></main>;
}
