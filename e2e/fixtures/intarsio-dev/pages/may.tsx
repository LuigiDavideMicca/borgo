import { usePermissions } from "borgo-framework/permissions";

export const hydrate = false;

async function May() {
  const { can } = usePermissions();
  const [yes, no] = [await can("page.read"), await can("page.write")];
  return (
    <ol>
      {[yes, no].map((one) => (
        <li>{String(one)}</li>
      ))}
    </ol>
  );
}

export default function Page() {
  return (
    <main>
      <May />
    </main>
  );
}
