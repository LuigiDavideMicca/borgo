// How a render process shows the front that it holds this boot's key, before
// the front sends it the key itself: the front says a word nobody has heard
// (reload.go proven), and only who holds the key can answer it. The words in
// front keep the answer from being one to any other question.
export const PROVE_PATH = "/__borgo/prove";
export const PROVE_HEADER = "X-Borgo-Prove";

export const reloadProof = (key: string, boot: string, nonce: string): string =>
  new Bun.CryptoHasher("sha256", key).update(`borgo render process\n${boot}\n${nonce}`).digest("hex");

export function proofAnswer(req: Request, path: string, key: string, boot: number): Response | null {
  const nonce = path === PROVE_PATH && key ? req.headers.get(PROVE_HEADER) : null;
  return nonce && /^[0-9a-f]{32}$/.test(nonce) ? new Response(reloadProof(key, String(boot), nonce)) : null;
}
