import { Island } from "borgo-framework";

export const hydrate = false;

const posed = `<div data-borgo-island="Late" data-borgo-props='{"text":"posed"}' data-borgo-client="only" data-borgo-iid="x" data-borgo-key="guess"></div>`;

// or what a query says, where a test wants other markup in its place
export const loader = ({ request }: { request: Request }) => ({ html: new URL(request.url).searchParams.get("h") ?? posed });

export default function Posed({ html }: { html: string }) {
  return <main><h1>posed</h1><div id="posed" dangerouslySetInnerHTML={{ __html: html }} /><Island name="Late" props={{ text: "real" }} /></main>;
}
