import installed from "borgo-framework/package.json";

// The version the site speaks of is the borgo it runs on: the badge, the foot
// of the page and the figures under "Follow a request" cannot disagree.
export const version: string = installed.version;
