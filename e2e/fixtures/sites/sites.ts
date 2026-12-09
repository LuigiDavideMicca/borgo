import { defineSites } from "borgo-framework";

// the family's site and one per framework, as smart-state serves them: one
// process, each site under its own name and origin, each counted under its
// own analytics id
export type SiteData = { brand: string; name: string; pkg: string; color: string };

const counter = (id: string, host: string) => ({
  src: "/_u/script.js",
  attributes: { "data-website-id": id, "data-host-url": `https://${host}/_u`, "data-domains": host },
});

export const sites = defineSites({
  default: "family",
  sites: {
    family: {
      origin: "https://smart-state.test",
      hosts: ["smart-state.test", "www.smart-state.test"],
      data: { brand: "smart-state", name: "smart-state", pkg: "@smart-state/core", color: "#0b7a75" },
      analytics: counter("6751d532-family", "smart-state.test"),
    },
    react: {
      origin: "https://react-smart-state.test",
      data: { brand: "react-smart-state", name: "React", pkg: "@smart-state/react", color: "#149eca" },
      analytics: counter("e7231413-react", "react-smart-state.test"),
    },
    vue: {
      origin: "https://vue-smart-state.test",
      data: { brand: "vue-smart-state", name: "Vue", pkg: "@smart-state/vue", color: "#42b883" },
      analytics: counter("bb7acf30-vue", "vue-smart-state.test"),
    },
  },
});
