import { onServerError } from "borgo-framework";

// what only the server has: the test looks for these words in what a browser is sent
export const HIDDEN = "words-of-the-server";
const seen: string[] = [];
export const ran = (what?: string) => (what && seen.push(what), seen);

onServerError((error, { request }) => console.error("REPORTED", request && new URL(request.url).pathname, (error as { query?: string }).query));
