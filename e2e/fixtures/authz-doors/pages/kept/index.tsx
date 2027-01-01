// kept for everybody: one render, served to all for five minutes
export const revalidate = 300;

export async function loader() {
  return { stamp: `rendered ${Date.now()}-${Math.random().toString(36).slice(2)}` };
}

export default function Page({ stamp }: { stamp: string }) {
  return <h1 id="stamp">{stamp}</h1>;
}
