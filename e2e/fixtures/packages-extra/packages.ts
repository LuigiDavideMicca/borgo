// the app's packages, in the order they apply: two, of the app's own folder.
// notes is mounted under /team, behind the guard of pages/team/_layout.tsx;
// kept is mounted where no guard stands, so its page can be kept by the cache
import { definePackages } from "borgo-framework";
import kept from "./kept/index";
import notes from "./notes/index";

export default definePackages([notes({ mount: "/team/notes" }), kept()]);
