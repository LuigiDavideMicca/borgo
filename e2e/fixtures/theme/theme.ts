import { defineTheme } from "borgo-framework";

export const theme = defineTheme({
  default: "hour",
  themes: { hour: { dark: [20, 5] } },
  axes: { density: ["comfortable", "compact"], contrast: ["system", "more"] },
});
