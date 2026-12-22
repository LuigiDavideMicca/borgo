// t() as a chunk of its own, for the runtime to load in an app with i18n.ts:
// this name alone, or the bundler would keep every export of messages.ts
export { createTranslator } from "./messages";
