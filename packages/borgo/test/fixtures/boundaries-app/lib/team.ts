// reached by server components only: this text is in no file a browser is sent
export const SERVER_ONLY = "SERVER-ONLY-MARKER-7f3a";
export const team = [
  { id: 1, name: "Ada", role: "engineer" },
  { id: 2, name: "Grace", role: "admiral" },
];
export const describe = (n: number) => `${n} people (${SERVER_ONLY.length})`;
