import { useState } from "react";
import { ApiError } from "borgo-framework";
import { echo, me } from "@/lib/calls";

export default function Home() {
  const [said, say] = useState("");
  return (
    <main>
      <button id="echo" onClick={async () => say((await echo({ title: "from the page" })).title)}>
        echo
      </button>
      <button id="me" onClick={() => me().then((user) => say(user.name), (error: unknown) => say(error instanceof ApiError ? `refused ${error.status}` : String(error)))}>
        me
      </button>
      <output>{said}</output>
    </main>
  );
}
