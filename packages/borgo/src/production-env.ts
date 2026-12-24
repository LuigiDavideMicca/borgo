// BORGO_DEV is `borgo dev`'s own switch: dev.ts sets it for the processes it
// starts and nothing else is meant to. Left behind - in a shell, a .env, a
// unit file - it reached the go binary `borgo start` spawns, and the front of
// a production server ran as dev's: the overlay's addresses passed on to the
// render service, the fast-refresh channel open, every realtime topic open
// with no CanSubscribe registered, a missing SESSION_SECRET a warning, the
// session cookie not Secure by default, no page cache, no asset origin.
//
// `borgo start` and `borgo export` serve production whatever it says, so they
// take it out of their environment before anything is started from it, and
// say so in a line nobody can miss. A value that is neither on nor off is
// left where it is: the refusal that names the typo still stands.
const ON = ["1", "t", "T", "true", "TRUE", "True"];

export function dropDevSwitch(env: Record<string, string | undefined>, command: string): string | null {
  // the secret of a dev session is no production server's either
  delete env.BORGO_DEV_SECRET;
  const value = env.BORGO_DEV;
  if (value === undefined || !ON.includes(value)) return null;
  delete env.BORGO_DEV;
  return `BORGO_DEV=${value} is set, and borgo ${command} serves production: it is ignored. It is borgo dev's own switch - take it out of the environment, the .env or the unit this server is started from`;
}
