import { defineLlms } from "borgo-framework";

export const llms = defineLlms({
  title: ({ tenant }) => tenant.data.plan + " " + tenant.id,
  sections: ({ tenant }) => [{ title: "Docs", links: [{ title: `${tenant.id} photos`, url: "/photos" }] }],
});
