// The browser bundle of the comparison pages with the libraries' pages in it (server.ts builds this one where the
// folder is installed): the libraries' components and pages are added first, then the page runs as always.
// (`ran` is read so that the page's module is part of the bundle: the package says its modules have no side
// effects, and an import nothing is read of is left out)
import "./radix.ts";
import { ran } from "../browser.ts";
if (!ran) throw new Error("the page did not run");
