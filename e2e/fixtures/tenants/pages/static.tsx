import { Island, useTenant } from "borgo-framework";

// never hydrated as a whole: a server component where BORGO_ENGINE=2 says so
export const hydrate = false;
export const revalidate = 300;

export default function Static() {
  const { data } = useTenant();
  return (
    <main>
      <h1>{data.name} static</h1>
      <Island name="Badge" />
    </main>
  );
}
