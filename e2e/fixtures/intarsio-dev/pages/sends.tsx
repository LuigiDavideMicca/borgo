export const hydrate = false;

// asks by itself, and not through the loader's api: the second drawing has the answers this page had
async function Sends() {
  const site = `http://127.0.0.1:${process.env.PORT}`;
  const res = await fetch(`${site}/api/write`, { method: "POST", headers: { Origin: site } });
  return (
    <ul data-testid="sends">
      {[await res.json(), res.status].map((one) => (
        <li>{one}</li>
      ))}
    </ul>
  );
}

export default function Page() {
  return (
    <main>
      <Sends />
    </main>
  );
}
