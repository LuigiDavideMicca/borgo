import { defineLlms } from "borgo-framework";

export const llms = defineLlms({ origin: "https://packages.example.com", title: "packages", sections: [{ title: "Pages", links: [{ title: "Home", url: "/" }] }] });
