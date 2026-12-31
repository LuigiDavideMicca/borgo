// "borgo-framework/runtime", what the generated client entries import. A list
// of names and nothing else, each from the module that holds it: the entry of a
// page of islands and the entry of the hydrated pages then ship only their own.
export { mountIslands, type AskIslands, type IslandsReact, type MountIslandsOptions } from "./islands-runtime";
export { islandsReact, type IslandsReactOptions } from "./islands-react";
export type { IslandRow } from "./island-table";
export { adoptLanguage, pageLanguage, pageSite, propsPathEnabled, setPageLanguage } from "./page-state";
export { devUpdatePlan } from "./dev-client";
export {
  actionOutcome,
  asProps,
  mount,
  originSaid,
  pageOrigin,
  tooLargeDetail,
  type ActionOutcome,
  type ClientPageModule,
  type ClientRoute,
  type MountOptions,
} from "./mount";
export { redirectUrl } from "./tab";
