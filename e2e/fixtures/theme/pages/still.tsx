import { ThemeToggle } from "borgo-framework";

// no javascript of its own, and one copy for everybody per look
export const hydrate = false;
export const revalidate = 300;

export default function Still() {
  return (
    <main>
      <h1>Still</h1>
      <ThemeToggle />
      <a href="/">Home</a>
    </main>
  );
}
