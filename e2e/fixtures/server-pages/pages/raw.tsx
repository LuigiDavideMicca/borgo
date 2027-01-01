import { live } from "borgo-framework/keep";

export const hydrate = false;
export const revalidate = 3600;

// HTML of the author's own, not whole, in a part that comes late
const Raw = live("raw", { fallback: <p>wait</p> }, async () => {
  await Bun.sleep(700);
  return <div id="raw" dangerouslySetInnerHTML={{ __html: "</template><b id=\"inside\">1 &lt; 2 \u00e9</b><!-- <script>" }} />;
});
const Tidy = live("tidy", { fallback: <p>wait too</p> }, async () => {
  await Bun.sleep(800);
  return <p id="tidy">a {"<b>"} c</p>;
});

export default () => <main><Raw /><p id="after">after</p><Tidy /></main>;
