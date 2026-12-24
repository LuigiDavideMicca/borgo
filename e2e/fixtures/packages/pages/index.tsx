import { PackagesAdmin } from "borgo-framework";
import { admin } from "../.borgo/admin.gen";

export const head = { title: "packages" };

export default function Home() {
  return (
    <div>
      <h1 id="home">Home</h1>
      <div id="admin">
        <PackagesAdmin entries={admin} roles={["admin"]} />
      </div>
      <div id="admin-nobody">
        <PackagesAdmin entries={admin} />
      </div>
    </div>
  );
}
