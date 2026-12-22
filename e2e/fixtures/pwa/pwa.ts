import { definePwa, href } from "borgo-framework";

export const pwa = definePwa({
  name: "Notes on a desk",
  shortName: "Notes",
  description: "Notes, installed",
  lang: "en",
  icons: ["/icon-192.png", "/icon-512.png", "/logo.svg"],
  maskable: "/icon-512.png",
  themeColor: { light: "#7fb9d6", dark: "#0f1430" },
  background: "#f6efe1",
  shortcuts: [{ name: "New note", url: href("/notes/[id]", { id: "new" }), icon: "/icon-192.png" }],
  share: "/share",
  desk: { titleBar: true, protocols: { "web+notes": "/open" } },
  phone: { orientation: "portrait", statusBar: "black-translucent", splash: "/logo.svg" },
});
