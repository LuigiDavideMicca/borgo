import { defineHosts } from "borgo-framework";

// a name no site answers under goes to the default site
export const hosts = defineHosts({ canonical: { status: 308 } });
