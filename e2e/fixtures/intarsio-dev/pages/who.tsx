export const hydrate = false;
export const action = async () => ({ posted: true });

// a page that is drawn otherwise by react-dom, every time: no component of an app does this
function Who() {
  return <p className="who">{new Error().stack?.includes("react-dom") ? "react-dom" : "Intarsio"}</p>;
}

export default function Page({ actionData }: { actionData?: { posted: boolean } }) {
  return (
    <main>
      <h1>{actionData?.posted ? "posted" : "asked"}</h1>
      <Who />
    </main>
  );
}
