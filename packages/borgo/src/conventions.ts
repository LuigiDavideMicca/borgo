// The folders of an app that borgo gives a meaning to, in one list: what
// the build reads by name (pages, islands, public...), what it writes
// (.borgo, dist), and where an app's own source and data live by convention
// (lib, components, content, api, db). Read by the check of a miscased
// folder and by the rule of a package's root, which is never one of these
// nor inside one: a package's "own files" would be the app's.

// the ones whose spelling the build checks: Pages/ works on windows and is
// not found on linux
export const CASED_FOLDERS = ["pages", "islands", "public", "images", "messages", "client"] as const;

export const APP_FOLDERS = [...CASED_FOLDERS, "lib", "components", "content", "api", "db", "dist", ".borgo"] as const;
