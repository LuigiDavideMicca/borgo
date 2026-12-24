import { admin } from "../.borgo/admin.gen";

export const head = { title: "packages" };

export default function Home() {
  return (
    <div>
      <h1 id="home">Home</h1>
      <ul id="admin">
        {admin.map((entry) => (
          <li key={entry.href} data-package={entry.package}>
            <a href={entry.href}>{entry.label}</a>
          </li>
        ))}
      </ul>
    </div>
  );
}
