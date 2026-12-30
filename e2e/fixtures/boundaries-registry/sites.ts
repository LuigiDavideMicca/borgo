import { defineSites } from "borgo-framework";

export const sites = defineSites({ default: "main", sites: { main: { origin: "https://main.example.com", data: { brand: "Main" } } } });
