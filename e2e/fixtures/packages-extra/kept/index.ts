// A package of the fixture's own: one page, inside the app's layout, that
// asks the page cache to keep it.
import { definePackage } from "borgo-framework";

export default function kept() {
  return definePackage({ name: "kept", version: "0.1.0", borgo: "*", root: new URL(".", import.meta.url), pages: { dir: new URL("./pages", import.meta.url), mount: "/kept" } });
}
